import { assetApi, sourceFor } from "./asset-api.js";
import { safeMediaUrl } from "./asset-downloads.js";

const pickers = new WeakMap();
export function getAssetPicker(doc = document) {
  let picker = pickers.get(doc);
  if (!picker) {
    picker = createAssetPicker({ document: doc });
    pickers.set(doc, picker);
  }
  return picker;
}
const logicalKey = (item) =>
  item.materialId
    ? `material:${item.materialId}`
    : item.historyId
      ? `history:${item.historyId}`
      : `file:${item.libraryItemId}`;
const mediaType = (item) =>
  item.assetType || item.mediaType || (item.contentType || "").split("/")[0];
const nameFor = (item) => item.displayName || item.name || "未命名";
const sizeFor = (item) => item.original?.sizeBytes ?? item.size ?? 0;

export function createAssetPicker({
  document: doc = document,
  api = assetApi,
} = {}) {
  const el = (name) => doc.getElementById("assetPicker" + name);
  const state = {
    context: "",
    userId: null,
    open: false,
    source: "history",
    folderId: null,
    groupId: null,
    q: "",
    cursor: null,
    items: [],
    selected: new Map(),
    loading: false,
    confirming: false,
    epoch: 0,
  };
  let query = new AbortController(),
    operation = new AbortController(),
    resolveDialog,
    settings;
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
  function status(text = "") {
    el("Status").textContent = text;
  }
  function eligible(item) {
    return (
      item.kind !== "folder" &&
      (!item.materialId || item.state === "active") &&
      settings.mediaTypes.includes(mediaType(item)) &&
      mediaType(item) === el("Media").value &&
      (!settings.maxBytes || sizeFor(item) <= settings.maxBytes) &&
      (!settings.contentTypes ||
        settings.contentTypes.includes(
          item.contentType || item.original?.contentType,
        ))
    );
  }
  function actions() {
    el("Accept").disabled =
      state.loading || state.confirming || !state.selected.size;
    el("Accept").textContent = state.confirming
      ? "正在校验所选素材…"
      : `使用所选素材（${state.selected.size}/${settings.max}）`;
    el("More").hidden = !state.cursor;
    el("More").disabled = state.loading || state.confirming;
    el("History").disabled =
      el("Library").disabled =
      el("Materials").disabled =
        state.confirming;
    el("Media").disabled = state.loading || state.confirming;
    el("SearchInput").disabled = state.confirming;
    el("SearchButton").disabled = state.loading || state.confirming;
    for (const type of ["history", "library", "materials"])
      el(
        type === "history"
          ? "History"
          : type === "library"
            ? "Library"
            : "Materials",
      ).setAttribute("aria-selected", String(state.source === type));
    el("Search").hidden = state.source !== "library";
    el("Selected").replaceChildren();
    el("Selected").hidden = !state.selected.size;
    for (const [key, item] of state.selected) {
      const remove = button("移除 " + nameFor(item), () => {
        if (state.confirming) return;
        state.selected.delete(key);
        render();
      });
      remove.disabled = state.confirming;
      el("Selected").append(remove);
    }
  }
  function render() {
    el("Grid").replaceChildren();
    for (const item of state.items) {
      const row = node("div", undefined, "asset-picker-row");
      if (state.source === "materials" && !item.materialId) {
        const group = button("▱ " + item.name, () => {
          state.groupId = item.groupId;
          void load();
        });
        group.disabled =
          item.state !== "ready" ||
          !["verified", "not_applicable"].includes(item.authStatus);
        row.append(group, node("small", ` ${item.state} · ${item.authStatus}`));
      } else if (item.kind === "folder") {
        row.append(
          button("▱ " + item.name, () => {
            state.folderId = item.folderId;
            state.q = "";
            el("SearchInput").value = "";
            void load();
          }),
        );
      } else {
        const label = node("label", undefined, "asset-picker-choice"),
          check = node("input");
        check.type = "checkbox";
        check.checked = state.selected.has(logicalKey(item));
        check.disabled = !eligible(item) || state.loading || state.confirming;
        check.setAttribute("aria-label", "选择 " + nameFor(item));
        check.addEventListener("change", () => {
          if (state.confirming || !eligible(item)) {
            check.checked = state.selected.has(logicalKey(item));
            return;
          }
          if (check.checked && state.selected.size >= settings.max) {
            check.checked = false;
            status(`最多选择 ${settings.max} 项，请先取消部分选择。`);
            return;
          }
          if (check.checked) state.selected.set(logicalKey(item), item);
          else state.selected.delete(logicalKey(item));
          actions();
        });
        label.append(
          check,
          node("span", nameFor(item)),
          node(
            "small",
            item.materialId
              ? `认证图片 · ${item.state}${eligible(item) ? "" : " · 暂不可选，请在素材库更新状态"}`
              : `${mediaType(item) || "未知类型"} · ${sizeFor(item)} B${eligible(item) ? "" : " · 不符合本次选材要求"}`,
          ),
        );
        if (state.q && item.breadcrumbs)
          label.append(
            node(
              "small",
              item.breadcrumbs.map((c) => c.name).join(" / ") || "我的资产",
            ),
          );
        row.append(label);
      }
      el("Grid").append(row);
    }
    if (!state.items.length && !state.loading)
      el("Grid").append(
        node("p", "暂无可选素材，请切换来源或目录。", "muted small"),
      );
    actions();
  }
  function close(value = null) {
    if (!state.open) return;
    state.open = false;
    state.epoch++;
    query.abort();
    operation.abort();
    el("Dialog").close();
    el("Grid").replaceChildren();
    el("Selected").replaceChildren();
    el("Crumbs").replaceChildren();
    status();
    state.items = [];
    state.selected.clear();
    const done = resolveDialog;
    resolveDialog = null;
    done?.(value);
  }
  async function load(more = false) {
    if (!state.open || state.confirming) return;
    query.abort();
    query = new AbortController();
    const signal = query.signal,
      epoch = ++state.epoch;
    state.loading = true;
    if (!more) {
      state.cursor = null;
      state.items = [];
      el("Grid").replaceChildren();
    }
    actions();
    status("正在读取素材…");
    try {
      const input = {
        limit: 30,
        ...(more && state.cursor ? { cursor: state.cursor } : {}),
      };
      let page;
      if (state.source === "history")
        page = await api.history(
          { ...input, mediaType: el("Media").value || null },
          { signal },
        );
      else if (state.source === "materials")
        page = state.groupId
          ? await api.materials(state.groupId, input, { signal })
          : await api.groups(input, { signal });
      else
        page = await (state.q
          ? api.search({ ...input, q: state.q }, { signal })
          : api.nodes({ ...input, folderId: state.folderId }, { signal }));
      if (!state.open || epoch !== state.epoch || signal.aborted) return;
      state.items = more ? [...state.items, ...page.items] : page.items;
      state.cursor = page.nextCursor;
      const crumbs = el("Crumbs");
      crumbs.replaceChildren();
      if (state.source === "materials" && state.groupId)
        crumbs.append(
          button("← 全部认证素材组", () => {
            state.groupId = null;
            void load();
          }),
        );
      if (state.source === "library") {
        crumbs.append(
          button("我的资产", () => {
            state.folderId = null;
            state.q = "";
            el("SearchInput").value = "";
            void load();
          }),
        );
        if (state.q) crumbs.append(node("span", `搜索「${state.q}」`));
        else
          for (const crumb of page.breadcrumbs || [])
            crumbs.append(
              button(crumb.name, () => {
                state.folderId = crumb.folderId;
                void load();
              }),
            );
      }
      status("可跨目录选择，确认后将作为当前创作的输入。");
    } catch (error) {
      if (epoch === state.epoch && !signal.aborted)
        status(
          error.code === "UNAUTHORIZED"
            ? "登录已失效，请重新登录。"
            : error.message || "素材读取失败，请刷新重试。",
        );
    } finally {
      if (epoch === state.epoch && state.open) {
        state.loading = false;
        render();
      }
    }
  }
  async function confirm() {
    if (
      !state.open ||
      state.loading ||
      state.confirming ||
      !state.selected.size
    )
      return;
    state.confirming = true;
    render();
    const context = state.context,
      signal = operation.signal;
    try {
      const selected = [...state.selected.values()];
      // Resolve every logical source again: deleted or unavailable entries reject the whole selection.
      const result = await Promise.all(
        selected.map(async (item) => {
          if (item.materialId) {
            const [material, group] = await Promise.all([
              api.material(item.materialId, { signal }),
              api.group(item.groupId, { signal }),
            ]);
            if (
              material.state !== "active" ||
              material.groupId !== group.groupId ||
              group.state !== "ready" ||
              !["verified", "not_applicable"].includes(group.authStatus)
            )
              throw new Error("认证素材或素材组已失效，请刷新后重新选择。");
            return {
              materialId: material.materialId,
              source: { kind: "material", materialId: material.materialId },
              filename: nameFor(material),
              contentType: "image/*",
            };
          }
          const source = sourceFor(item),
            ticket = await api.resolve(source, { signal });
          const type = (ticket.contentType || "").split("/")[0];
          if (
            ticket.assetId !== item.assetId ||
            !settings.mediaTypes.includes(type) ||
            (settings.maxBytes && ticket.sizeBytes > settings.maxBytes) ||
            (settings.contentTypes &&
              !settings.contentTypes.includes(ticket.contentType))
          )
            throw new Error("所选素材已变化或不符合要求，请刷新后重新选择。");
          return {
            assetId: ticket.assetId,
            source,
            filename: nameFor(item),
            contentType: ticket.contentType,
            size: ticket.sizeBytes,
            previewUrl: safeMediaUrl(ticket.downloadUrl),
          };
        }),
      );
      if (!signal.aborted && state.open && context === state.context)
        close(result);
    } catch (error) {
      if (!signal.aborted && state.open)
        status(
          error.code === "DOWNLOAD_SOURCE_UNAVAILABLE"
            ? "部分素材已被删除或不可用，请刷新后调整选择。"
            : error.message || "无法使用所选素材。",
        );
    } finally {
      if (
        state.open &&
        context === state.context &&
        operation.signal === signal
      ) {
        state.confirming = false;
        render();
      }
    }
  }
  for (const [id, source] of [
    ["History", "history"],
    ["Library", "library"],
    ["Materials", "materials"],
  ])
    el(id).addEventListener("click", () => {
      if (state.confirming) return;
      state.source = source;
      state.folderId = null;
      state.groupId = null;
      state.q = "";
      el("SearchInput").value = "";
      void load();
    });
  el("Media").addEventListener("change", () => void load());
  el("Search").addEventListener("submit", (event) => {
    event.preventDefault();
    state.q = el("SearchInput").value.trim();
    void load();
  });
  el("More").addEventListener("click", () => void load(true));
  el("Refresh").addEventListener("click", () => {
    if (!state.confirming) void load();
  });
  el("Accept").addEventListener("click", () => void confirm());
  el("Close").addEventListener("click", () => close());
  el("Cancel").addEventListener("click", () => close());
  el("Dialog").addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  return {
    state,
    close,
    setContext(context) {
      const key = JSON.stringify([
        context.mode || "",
        context.userId || "",
        context.sessionId || "",
      ]);
      if (key === state.context) return;
      close();
      state.context = key;
      state.userId = context.userId || null;
      doc.dispatchEvent?.(new Event("mio:asset-context-change"));
    },
    open(input = {}) {
      close();
      if (!state.userId)
        return Promise.reject(new Error("请先登录后选择资产。"));
      settings = {
        title: "从资产库选择素材",
        mediaTypes: ["image"],
        max: 1,
        ...input,
      };
      if (
        !Number.isInteger(settings.max) ||
        settings.max < 1 ||
        settings.max > 100 ||
        !settings.mediaTypes.length ||
        settings.mediaTypes.some(
          (type) => !["image", "audio", "video"].includes(type),
        )
      )
        return Promise.reject(new Error("选材要求无效"));
      state.open = true;
      state.source = "history";
      state.folderId = null;
      state.groupId = null;
      state.q = "";
      state.selected.clear();
      state.loading = false;
      state.confirming = false;
      operation = new AbortController();
      el("Materials").hidden = !settings.materials;
      el("Title").textContent = settings.title;
      el("SearchInput").value = "";
      el("Media").replaceChildren(
        ...settings.mediaTypes.map((type) => {
          const option = node(
            "option",
            { image: "图片", video: "视频", audio: "音频" }[type],
          );
          option.value = type;
          return option;
        }),
      );
      el("Media").value = settings.mediaTypes[0];
      const result = new Promise((resolve) => {
        resolveDialog = resolve;
      });
      el("Dialog").showModal();
      void load();
      return result;
    },
  };
}
