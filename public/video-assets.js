import { getAssetPicker } from "./asset-picker.js";

const labels = { image: "图片", video: "视频", audio: "音频" };
const logicalKey = (item) => JSON.stringify(item.source);
const mediaType = (item) => item.contentType.split("/")[0];

// These fields consume the exact model's published limits, not temporary media URLs.
export function appendVideoAssetField({
  container,
  key,
  parameters,
  mode,
  onError,
  document: doc = document,
}) {
  const node = (tag, text, className) => {
    const element = doc.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  };
  const button = (text, action) => {
    const element = node("button", text, "btn btn-secondary btn-sm");
    element.type = "button";
    element.addEventListener("click", action);
    return element;
  };
  const limit = (name) =>
    Number.isInteger(parameters[name]) && parameters[name] >= 0
      ? Math.min(parameters[name], 16)
      : 0;
  const limits = {
    image: limit("maxImages"),
    video: limit("maxVideos"),
    audio: limit("maxAudios"),
  };
  const subjects = [],
    references = new Map();
  const root = node("fieldset", undefined, "video-asset-field");
  root.append(node("legend", key === "subjects" ? "主体参考图片" : "参考素材"));
  const body = node("div"),
    actions = node("div", undefined, "video-asset-actions"),
    status = node("p", "", "video-field-help");
  status.setAttribute("role", "status");
  root.append(body, actions, status);
  container.append(root);
  let pending = false,
    epoch = 0;
  const all = () =>
    key === "subjects"
      ? subjects.flatMap((subject) => [...subject.items.values()])
      : [...references.values()];
  const count = (type) =>
    all().filter((item) => mediaType(item) === type).length;
  const capacity = (type, items) =>
    Math.max(
      0,
      Math.min(
        limit("maxInputs") - all().length,
        limits[type] - count(type),
        key === "subjects" ? limit("maxSubjectImages") - items.size : 16,
      ),
    );
  async function choose(type, items) {
    const max = capacity(type, items);
    if (pending || max < 1) return;
    const version = epoch;
    pending = true;
    render();
    try {
      const selected = await getAssetPicker(doc).open({
        title: "选择参考" + labels[type],
        mediaTypes: [type],
        max,
        materials:
          key === "references" &&
          mode === "full" &&
          type === "image" &&
          parameters.materialImages === true,
      });
      if (!selected || version !== epoch || !root.isConnected) return;
      const added = selected.filter((item) => !items.has(logicalKey(item)));
      if (
        added.length > capacity(type, items) ||
        added.some((item) => mediaType(item) !== type)
      )
        throw new Error("所选素材超出当前模型限制，请调整选择。");
      for (const item of added) items.set(logicalKey(item), item);
    } catch (error) {
      if (version === epoch)
        onError(error.message || "选材失败，请重试。", "error");
    } finally {
      if (version === epoch) {
        pending = false;
        render();
      }
    }
  }
  function renderItems(items, list) {
    list.replaceChildren();
    for (const [id, item] of items) {
      const row = node("div", undefined, "video-asset-item");
      const remove = button("移除", () => {
        items.delete(id);
        render();
      });
      remove.disabled = pending;
      remove.setAttribute("aria-label", "移除 " + item.filename);
      const previous = button("上移", () => {
        const entries = [...items.entries()],
          index = entries.findIndex(([entry]) => entry === id);
        if (index < 1) return;
        [entries[index - 1], entries[index]] = [
          entries[index],
          entries[index - 1],
        ];
        items.clear();
        for (const entry of entries) items.set(...entry);
        render();
      });
      previous.disabled = pending || [...items.keys()][0] === id;
      previous.setAttribute("aria-label", "上移 " + item.filename);
      row.append(
        node("span", `${labels[mediaType(item)]} · ${item.filename}`),
        previous,
        remove,
      );
      list.append(row);
    }
  }
  function render() {
    actions.replaceChildren();
    if (key === "references") {
      renderItems(references, body);
      for (const type of Object.keys(labels)) {
        if (!limits[type]) continue;
        const add = button(
          "选择" + labels[type],
          () => void choose(type, references),
        );
        add.disabled = pending || capacity(type, references) < 1;
        actions.append(add);
      }
    } else {
      body.replaceChildren();
      for (const subject of subjects) {
        const row = node("div", undefined, "video-subject");
        const nameLabel = node("label", "主体名称");
        nameLabel.append(subject.name);
        const add = button(
          "选择主体图片",
          () => void choose("image", subject.items),
        );
        add.disabled = pending || capacity("image", subject.items) < 1;
        const remove = button("移除主体", () => {
          subjects.splice(subjects.indexOf(subject), 1);
          render();
        });
        remove.disabled = subject.name.disabled = pending;
        const mention = button("插入主体引用", () => {
          const name = subject.name.value.trim();
          if (!name) {
            onError("请先填写主体名称。", "warn");
            return;
          }
          const prompt = doc.getElementById("videoPrompt"),
            token = `[@${name}]`;
          if (!prompt.value.includes(token))
            prompt.value += (prompt.value ? " " : "") + token;
          prompt.focus();
        });
        mention.disabled = pending;
        const list = node("div");
        renderItems(subject.items, list);
        row.append(nameLabel, list, add, mention, remove);
        body.append(row);
      }
      const add = button("添加主体", () => {
        if (pending || subjects.length >= limit("maxSubjects")) return;
        const name = node("input");
        name.type = "text";
        name.maxLength = 128;
        name.setAttribute("aria-label", "主体名称");
        name.placeholder = "例如：主角";
        subjects.push({ name, items: new Map() });
        render();
        name.focus();
      });
      add.disabled =
        pending ||
        subjects.length >= limit("maxSubjects") ||
        capacity("image", new Map()) < 1;
      actions.append(add);
    }
    status.textContent = pending
      ? "正在选择素材…"
      : `已选 ${all().length}/${limit("maxInputs")} 项；图片≤${limits.image}，视频≤${limits.video}，音频≤${limits.audio}。`;
  }
  render();
  return {
    clear() {
      epoch++;
      pending = false;
      references.clear();
      subjects.length = 0;
      render();
    },
    read() {
      if (pending) throw new Error("请完成当前素材选择后再提交。");
      const selected = all();
      if (
        selected.length > limit("maxInputs") ||
        Object.keys(labels).some((type) => count(type) > limits[type])
      )
        throw new Error("参考素材超出当前模型容量。");
      if (key === "subjects") {
        if (!subjects.length) throw new Error("请至少添加一个主体并选择图片。");
        const names = subjects.map((subject) => subject.name.value.trim());
        if (
          names.some((name) => !name || Array.from(name).length > 128) ||
          new Set(names).size !== names.length
        )
          throw new Error("主体名称不能为空或重复，最长128个字符。");
        if (
          subjects.some(
            (subject) =>
              subject.items.size < 1 ||
              subject.items.size > limit("maxSubjectImages"),
          )
        )
          throw new Error("每个主体须选择图片，且不能超过当前模型上限。");
        return subjects.map((subject, index) => ({
          name: names[index],
          images: [...subject.items.values()].map(({ assetId }) => ({
            assetId,
          })),
        }));
      }
      if (!selected.length) throw new Error("请从资产库选择参考素材。");
      if (["video_ref", "video_edit"].includes(mode) && !count("video"))
        throw new Error("当前模式至少需要一份参考视频。");
      if (
        parameters.referenceAudioRequiresVisual &&
        count("audio") &&
        !count("image") &&
        !count("video")
      )
        throw new Error("参考音频需要同时选择图片或视频。");
      return selected.map((item) => ({
        ...(item.materialId
          ? { materialId: item.materialId }
          : { assetId: item.assetId }),
        mediaType: mediaType(item),
        role: "reference_" + mediaType(item),
      }));
    },
  };
}
