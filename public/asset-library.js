import { assetApi, sourceFor, putPersonalFile } from "./asset-api.js";
import { safeMediaUrl, streamAssetZip } from "./asset-downloads.js";
import { getAssetPicker } from "./asset-picker.js";

const titles = {
  history: "生成历史",
  library: "我的资产",
  seedance: "Seedance 认证素材库",
  recycle: "回收站",
};
const intros = {
  history: "回看每一次已完成的创作。保存独立副本、下载原件，或添加到新的画布。",
  library: "整理属于你的素材。上传文件，按文件夹归档，随时用于下一次创作。",
  seedance: "管理真人与 AIGC 认证素材，查看审核状态，供 Seedance 创作使用。",
  recycle:
    "生成历史与个人资产的回收记录保留 30 天，恢复后沿用原来的媒体与逻辑身份。",
};
export const bytesLabel = (size) =>
  size < 1024
    ? `${size} B`
    : size < 1048576
      ? `${(size / 1024).toFixed(1)} KB`
      : size < 1073741824
        ? `${(size / 1048576).toFixed(1)} MB`
        : `${(size / 1073741824).toFixed(2)} GB`;
const dateLabel = (date) =>
  date
    ? new Date(date).toLocaleString("zh-CN", { hour12: false })
    : "完成时间未知";
const keyFor = (item) =>
  item.historyId ||
  item.libraryItemId ||
  item.folderId ||
  item.batchId ||
  item.materialId ||
  item.groupId;
const nameFor = (item) => item.displayName || item.name || "未命名";
const typeFor = (item) =>
  item.mediaType || (item.contentType || "").split("/")[0];
const symbols = {
  folder: "▱",
  image: "▧",
  video: "▷",
  audio: "♫",
  file: "◇",
  history: "◷",
};

export function createAssetLibrary({
  document: doc = document,
  api = assetApi,
  onLogin = () => {},
  downloadFile = putPersonalFile,
  assetPicker = () => getAssetPicker(doc),
} = {}) {
  const el = (id) => doc.getElementById(id);
  const state = {
    userId: null,
    contextKey: "",
    active: false,
    tab: "history",
    folderId: null,
    locateItemId: null,
    locatedItemId: null,
    q: "",
    mediaType: "",
    items: [],
    breadcrumbs: [],
    selected: new Map(),
    cursor: null,
    epoch: 0,
    loading: false,
    busy: false,
    groupId: null,
    groupType: "",
    retry: null,
    operations: [],
    deletions: null,
    recycle: null,
  };
  let queryController = new AbortController(),
    taskController = new AbortController(),
    pickerController = null,
    dialogResolve = null,
    dialogVersion = 0,
    recyclePollTimer = null,
    recyclePollAttempts = 0,
    operationController = new AbortController();
  const node = (tag, text, className) => {
    const value = doc.createElement(tag);
    if (text !== undefined) value.textContent = text;
    if (className) value.className = className;
    return value;
  };
  const button = (text, action, className = "btn btn-secondary btn-xs") => {
    const value = node("button", text, className);
    value.type = "button";
    value.addEventListener("click", action);
    return value;
  };
  function notice(text = "", error = false) {
    el("assetStatus").textContent = text;
    el("assetStatus").hidden = !text;
    el("assetStatus").className = "asset-status" + (error ? " error" : "");
  }
  function errorText(error) {
    const messages = {
      RECYCLE_DISABLED: "彻底删除与清空尚未开放。",
      OPERATION_NOT_FOUND: "未找到当前账号的操作记录。",
      RECYCLE_CONFLICT: "回收批次状态已改变，请刷新后重试。",
      RECYCLE_RETRY_REQUIRED: "部分批次待核实，后台将稍后重试。",
      DELETION_DISABLED: "删除入口尚未开放，需先完成引用保护验收。",
      DELETION_UNAVAILABLE: "删除服务暂不可用，可使用原请求重试。",
      SUBTREE_LIMIT_EXCEEDED: "一次最多处理 1000 个文件和目录，请拆分选择。",
      REFERENCE_PROTECTION_REQUIRED:
        "部分文件的引用保护待核验，本次未删除任何内容。",
      RECYCLE_CONFLICT: "所选条目状态已变化，请刷新列表。",
      UNAUTHORIZED: "登录已失效，请重新登录。",
      REVISION_CONFLICT: "条目已被修改，请刷新列表后重试。",
      FOLDER_NAME_CONFLICT: "同级目录已存在同名文件夹。",
      FOLDER_CYCLE: "不能移动到自身或子目录。",
      DOWNLOAD_INTEGRITY_UNAVAILABLE:
        "部分旧文件尚未完成完整性核验，暂不能打包；仍可单独下载。",
      DOWNLOAD_EXPANSION_LIMIT: "所选内容超过 5000 个文件或目录，请分批下载。",
      RECYCLE_EXPIRED: "已超过 30 天，无法恢复。",
      SOURCE_NOT_FOUND: "来源已不可用，请刷新列表。",
      PROVIDER_UNAVAILABLE: "请先配置并启用 OneLink Key。",
      MATERIAL_BUSY: "素材组或素材仍有操作在处理，请先查询原操作或稍后刷新。",
      RESOURCE_IN_USE:
        "素材组仍有成员，或素材正在被生成任务引用；请先处理成员或查询并等待原任务结束。",
      MATERIAL_NOT_FOUND: "素材或组已被移除，请刷新列表。",
      NOT_FOUND: "当前后端尚未开放此功能。",
      PERSONAL_LIBRARY_UNAVAILABLE:
        "个人资产服务暂不可用，请确认已启用并完成迁移。",
    };
    return (
      messages[error.code] ||
      `${error.message || "请求失败"}${error.code ? `（${error.code}）` : ""}`
    );
  }
  function showError(error) {
    if (error.name !== "AbortError") notice(errorText(error), true);
  }
  const options = () => ({ signal: taskController.signal });
  function resetSelection() {
    state.selected.clear();
    updateActions();
  }
  function updateActions() {
    const values = [...state.selected.values()],
      media = values.filter((value) => value.kind !== "folder");
    const available = !!state.userId && !state.loading && !state.busy;
    el("assetBrowseCanvases").disabled = !state.userId;
    el("assetSelectedCount").textContent = values.length
      ? `已选 ${values.length} 项`
      : "选择当前页";
    el("assetSelectAll").checked =
      state.items.length > 0 &&
      state.items.every((item) => state.selected.has(keyFor(item)));
    el("assetSelectAll").disabled =
      !available || !state.items.length || state.tab === "seedance";
    for (const id of [
      "assetDownload",
      "assetSave",
      "assetMove",
      "assetCopy",
      "assetCanvas",
      "assetRestore",
      "assetPurge",
      "assetDelete",
      "assetCertify",
    ])
      el(id).disabled = !available || !values.length;
    el("assetCanvas").disabled ||=
      !media.length ||
      media.length !== values.length ||
      values.some(
        (item) => !["image", "video", "audio"].includes(typeFor(item)),
      );
    el("assetCertify").disabled ||= values.some(
      (item) => typeFor(item) !== "image",
    );
    el("assetSave").hidden = state.tab !== "history";
    el("assetMove").hidden = el("assetCopy").hidden = state.tab !== "library";
    el("assetDelete").hidden = !["history", "library"].includes(state.tab);
    el("assetDelete").disabled ||=
      state.deletions?.[state.tab === "history" ? "history" : "personal"] !==
      true;
    el("assetDelete").title =
      state.deletions?.[state.tab === "history" ? "history" : "personal"] !==
      true
        ? state.deletions == null
          ? "无法确认删除功能状态，请刷新后重试"
          : "当前环境尚未开放删除"
        : "移入回收站，30 天内可恢复";
    el("assetRestore").hidden = state.tab !== "recycle";
    el("assetPurge").hidden = el("assetEmpty").hidden = state.tab !== "recycle";
    el("assetPurge").disabled ||= state.recycle?.purge !== true;
    el("assetEmpty").disabled =
      !available || state.recycle?.empty !== true || !state.items.length;
    el("assetDownload").hidden =
      el("assetCanvas").hidden =
      el("assetCertify").hidden =
        !["history", "library"].includes(state.tab);
    el("assetNewFolder").disabled = el("assetUpload").disabled =
      !available || !!state.q;
    el("assetNewGroup").disabled = el("assetRealAuth").disabled = !available;
    el("assetImportGroup").disabled = !available;
    for (const action of el("assetGrid").querySelectorAll("button"))
      if (action.dataset.materialAvailable !== undefined)
        action.disabled =
          !available || action.dataset.materialAvailable !== "true";
    el("assetRetry").hidden = !state.retry;
  }
  function controls() {
    el("assetTitle").textContent = titles[state.tab];
    el("assetIntro").textContent = intros[state.tab];
    el("assetContent").setAttribute("aria-labelledby", `assetTab-${state.tab}`);
    for (const tab of Object.keys(titles)) {
      const selected = state.tab === tab;
      el(`assetTab-${tab}`).setAttribute("aria-selected", String(selected));
      el(`assetTab-${tab}`).tabIndex = selected ? 0 : -1;
    }
    el("assetHistoryFilters").hidden = state.tab !== "history";
    el("assetSearchForm").hidden = state.tab !== "library";
    el("assetLibraryButtons").hidden = state.tab !== "library";
    el("assetMaterialButtons").hidden = el("assetGroupFilters").hidden =
      state.tab !== "seedance";
    el("assetImportGroup").hidden = state.tab !== "seedance" || !state.groupId;
    el("assetSelection").hidden = state.tab === "seedance";
    el("assetPolicy").hidden = !["history", "library", "recycle"].includes(
      state.tab,
    );
    el("assetPolicy").textContent =
      state.tab === "recycle"
        ? state.recycle == null
          ? "无法确认回收站操作状态，请刷新后重试。"
          : state.recycle.empty === true
            ? "回收批次保留 30 天。彻底删除或清空后不可恢复；独立副本及作品引用继续保留。"
            : "当前环境尚未开放彻底删除与清空。"
        : state.deletions == null
          ? "无法确认删除功能状态，请刷新后重试。"
          : state.deletions?.[
                state.tab === "history" ? "history" : "personal"
              ] === true
            ? "删除后进入回收站，30 天内可恢复；已保存的独立副本与作品引用持续保留。"
            : "当前环境尚未开放删除。已保存的独立副本与作品引用继续保留。";
    updateActions();
    renderOperations();
  }
  async function load(more = false) {
    if (!state.active) return;
    queryController.abort();
    queryController = new AbortController();
    const signal = queryController.signal,
      epoch = ++state.epoch;
    state.loading = true;
    controls();
    if (!more) {
      state.items = [];
      state.cursor = null;
      resetSelection();
      el("assetGrid").replaceChildren();
    }
    el("assetEmpty").hidden = true;
    el("assetMore").hidden = true;
    if (!state.userId) {
      state.loading = false;
      el("assetEmptyTitle").textContent = "登录后打开你的资产库";
      el("assetEmptyText").textContent =
        "使用左侧账号登录，媒体会从当前账号的真实资产库读取。";
      el("assetLogin").hidden = false;
      el("assetEmpty").hidden = false;
      updateActions();
      return;
    }
    notice("正在读取…");
    try {
      const input = {
        limit: 30,
        ...(more && state.cursor ? { cursor: state.cursor } : {}),
      };
      const capabilities = api.capabilities
        ? api.capabilities({ signal }).catch(() => ({ deletions: null }))
        : Promise.resolve({ deletions: null });
      let page;
      if (state.tab === "history")
        page = await api.history(
          { ...input, mediaType: state.mediaType },
          { signal },
        );
      else if (
        state.tab === "library" &&
        state.locateItemId &&
        !more &&
        !state.q
      ) {
        page = await api.location(
          state.locateItemId,
          { limit: 30 },
          { signal },
        );
        if (epoch !== state.epoch || signal.aborted) return;
        state.folderId = page.folder?.folderId || null;
      } else if (state.tab === "library")
        page = await (state.q
          ? api.search({ ...input, q: state.q }, { signal })
          : api.nodes({ ...input, folderId: state.folderId }, { signal }));
      else if (state.tab === "recycle")
        page = await api.recycle(input, { signal });
      else
        page = await (state.groupId
          ? api.materials(state.groupId, input, { signal })
          : api.groups({ ...input, type: state.groupType }, { signal }));
      const capability = await capabilities;
      if (epoch !== state.epoch || signal.aborted) return;
      state.deletions = capability.deletions;
      state.recycle = capability.recycle || null;
      controls();
      state.items = more ? [...state.items, ...page.items] : page.items;
      state.cursor = page.nextCursor;
      state.breadcrumbs = page.breadcrumbs || [];
      if (!more) state.locatedItemId = page.locatedItemId || null;
      renderCrumbs();
      renderGrid(!more);
      notice();
    } catch (error) {
      if (epoch === state.epoch && !signal.aborted) {
        showError(error);
        el("assetEmptyTitle").textContent = "暂时无法读取资产";
        el("assetEmptyText").textContent =
          "检查当前环境与登录状态后，点击右上角刷新重试。";
        el("assetEmpty").hidden = !!state.items.length;
        el("assetLogin").hidden = error.status !== 401;
      }
    } finally {
      if (epoch === state.epoch) {
        state.loading = false;
        updateActions();
      }
    }
  }
  function renderCrumbs() {
    const bar = el("assetBreadcrumbs");
    bar.replaceChildren();
    if (state.tab === "library") {
      bar.append(button("我的资产", () => navigateFolder(null), "btn-link"));
      if (state.q) bar.append(node("span", `/ 全库搜索「${state.q}」`));
      else
        for (const crumb of state.breadcrumbs)
          bar.append(
            node("span", "/"),
            button(
              crumb.name,
              () => navigateFolder(crumb.folderId),
              "btn-link",
            ),
          );
    } else if (state.tab === "seedance" && state.groupId)
      bar.append(
        button(
          "← 全部素材组",
          () => {
            globalThis.location.hash = "#assets/seedance";
          },
          "btn-link",
        ),
      );
  }
  function renderGrid(focusLocated = false) {
    el("assetGrid").replaceChildren(...state.items.map(card));
    if (focusLocated && state.locatedItemId) {
      const located = [...el("assetGrid").children].find(
        (element) => element.dataset.libraryItemId === state.locatedItemId,
      );
      located?.scrollIntoView?.({ block: "nearest" });
      located?.focus?.({ preventScroll: true });
    }
    el("assetMore").hidden = !state.cursor;
    el("assetEmpty").hidden = !!state.items.length;
    el("assetLogin").hidden = true;
    el("assetEmptyTitle").textContent =
      state.tab === "history"
        ? "还没有已完成的创作"
        : state.tab === "library"
          ? state.q
            ? "没有匹配的文件"
            : "这个文件夹还是空的"
          : state.tab === "recycle"
            ? "回收站是空的"
            : state.groupId
              ? "还没有认证素材"
              : "还没有素材组";
    el("assetEmptyText").textContent =
      state.tab === "history"
        ? "成功生成的图片、视频与音频会自动出现在这里。"
        : state.tab === "library"
          ? state.q
            ? "试试其他文件名；搜索覆盖整个个人库。"
            : "上传本地文件，或从生成历史保存到这里。"
          : state.tab === "recycle"
            ? "只有已进入回收站的逻辑条目才会出现在这里。"
            : "创建 AIGC 分组，或使用真人扫码认证。";
  }
  function card(item) {
    const card = node("article", undefined, "asset-card"),
      name = nameFor(item),
      kind = item.kind === "folder" ? "folder" : typeFor(item);
    card.dataset.assetKey = keyFor(item);
    if (state.tab !== "seedance") {
      const label = node("label", undefined, "asset-card-check"),
        check = node("input");
      check.type = "checkbox";
      check.checked = state.selected.has(keyFor(item));
      check.setAttribute("aria-label", `选择 ${name}`);
      check.addEventListener("change", () => {
        if (check.checked && state.selected.size >= 100) {
          check.checked = false;
          notice("每次最多选择 100 项，请分批操作。", true);
          return;
        }
        if (check.checked) state.selected.set(keyFor(item), item);
        else state.selected.delete(keyFor(item));
        card.classList.toggle("is-selected", check.checked);
        updateActions();
      });
      label.append(check);
      card.append(label);
      card.classList.toggle("is-selected", check.checked);
    }
    const visual = button(
      symbols[kind] || (state.tab === "seedance" ? "▱" : "◇"),
      () => {
        if (state.tab === "seedance") {
          if (item.groupId && !item.materialId) {
            globalThis.location.hash = "#assets/seedance/" + item.groupId;
          }
        } else if (state.tab === "recycle") void restore([item]);
        else if (kind === "folder") navigateFolder(item.folderId);
        else void preview(item);
      },
      "asset-visual",
    );
    visual.setAttribute(
      "aria-label",
      `${state.tab === "recycle" ? "恢复" : kind === "folder" ? "打开文件夹" : "查看"} ${name}`,
    );
    if (item.thumbnail?.url) {
      const img = node("img");
      img.src = safeMediaUrl(item.thumbnail.url);
      img.alt = "";
      img.loading = "lazy";
      visual.replaceChildren(img);
    }
    card.append(visual);
    if (item.libraryItemId) {
      card.dataset.libraryItemId = item.libraryItemId;
      if (item.libraryItemId === state.locatedItemId) {
        card.classList.add("is-located");
        card.tabIndex = -1;
        card.setAttribute("aria-label", `已定位 ${nameFor(item)}`);
      }
    }
    const body = node("div", undefined, "asset-card-body"),
      title = node("span", name, "asset-card-title");
    title.title = name;
    body.append(title);
    const info = node("div", undefined, "asset-card-info");
    if (state.tab === "recycle")
      info.textContent = `${item.kind === "folder" ? "文件夹" : item.kind === "history" ? "生成历史" : "文件"} · ${item.memberCount} 项 · 剩余 ${item.remainingDays} 天\n删除于 ${dateLabel(item.deletedAt)}`;
    else if (state.tab === "seedance")
      info.textContent = item.materialId
        ? `${item.state} ${item.errorCode || ""}`
        : `${item.type === "real" ? "真人" : "AIGC"} · ${item.materialCount} 份素材 · ${item.state}`;
    else
      info.textContent =
        kind === "folder"
          ? "文件夹"
          : `${{ image: "图片", video: "视频", audio: "音频" }[kind] || "媒体"} · ${bytesLabel(item.original?.sizeBytes ?? item.size ?? 0)}\n${state.tab === "history" ? dateLabel(item.completedAt) + " · " + (item.source?.sourceName || "来源未知") + (item.source?.sourceDeleted ? "（来源已删除）" : "") : state.q ? (item.breadcrumbs || []).map((c) => c.name).join(" / ") || "我的资产" : dateLabel(item.updatedAt)}`;
    body.append(info);
    const actions = node("div", undefined, "asset-card-actions");
    if (
      ["history", "library"].includes(state.tab) &&
      state.deletions?.[state.tab === "history" ? "history" : "personal"] ===
        true
    )
      actions.append(button("移入回收站", () => void remove([item])));
    if (state.tab === "library") {
      actions.append(button("重命名", () => void rename(item)));
      if (state.q)
        actions.append(
          button("打开所在文件夹", () => {
            globalThis.location.hash =
              "#assets/library?item=" + encodeURIComponent(item.libraryItemId);
            state.q = "";
            el("assetSearch").value = "";
            state.locateItemId = item.libraryItemId;
            state.folderId = null;
            void load();
          }),
        );
    }
    if (["history", "library"].includes(state.tab))
      actions.append(
        button(
          kind === "folder" ? "下载 ZIP" : "下载",
          () => void download([item]),
        ),
      );
    if (state.tab === "recycle") {
      const purge = button("彻底删除", () => void finalizeRecycle([item]));
      purge.disabled = state.busy || state.recycle?.purge !== true;
      actions.append(purge);
      const b = button("恢复", () => void restore([item]));
      b.disabled = item.remainingDays <= 0;
      actions.append(b);
    }
    if (state.tab === "seedance") {
      actions.append(
        item.materialId
          ? button(
              "更新审核状态",
              () =>
                void mutate(
                  () => api.refreshMaterial(item.materialId, options()),
                  "已更新审核状态",
                ),
            )
          : button("同步素材", () => void syncGroup(item.groupId)),
      );
      if (!item.materialId) {
        const rename = button("修改组名", () => void renameMaterialGroup(item));
        rename.dataset.materialAvailable = String(item.state === "ready");
        rename.disabled = state.busy || item.state !== "ready";
        actions.append(rename);
      }
      const remove = button(
        item.materialId ? "删除认证素材" : "删除素材组",
        () => void deleteMaterialEntry(item),
      );
      remove.disabled =
        state.busy ||
        ["creating", "registering", "deleting"].includes(item.state);
      remove.dataset.materialAvailable = String(
        !["creating", "registering", "deleting"].includes(item.state),
      );
      actions.append(remove);
    }
    body.append(actions);
    card.append(body);
    return card;
  }
  function navigateFolder(folderId) {
    state.locateItemId = null;
    state.locatedItemId = null;
    state.folderId = folderId;
    state.q = "";
    el("assetSearch").value = "";
    globalThis.location.hash = `#assets/library${folderId ? "/" + folderId : ""}`;
    void load();
  }
  function closeDialog(value = null) {
    dialogVersion++;
    pickerController?.abort();
    const resolve = dialogResolve;
    dialogResolve = null;
    el("assetDialog").close();
    el("assetDialogBody").replaceChildren();
    resolve?.(value);
  }
  function dialog(title, build, accept = "确定") {
    closeDialog();
    el("assetDialogTitle").textContent = title;
    el("assetDialogBody").replaceChildren();
    el("assetDialogAccept").textContent = accept;
    el("assetDialogAccept").hidden = !accept;
    el("assetDialogAccept").disabled = false;
    build(el("assetDialogBody"));
    el("assetDialog").showModal();
    return new Promise((resolve) => {
      dialogResolve = resolve;
    });
  }
  async function askName(title, initial = "") {
    let input;
    const accepted = await dialog(title, (body) => {
      const label = node("label", "名称", "field");
      input = node("input");
      input.type = "text";
      input.value = initial;
      input.required = true;
      input.maxLength = 255;
      label.append(input);
      body.append(label);
    });
    return accepted ? input.value.trim() : null;
  }
  async function pickFolder(title) {
    let folderId = null;
    const accepted = await dialog(
      title,
      (body) => {
        const path = node("div", undefined, "asset-crumbs"),
          list = node("div", undefined, "asset-picker"),
          more = button(
            "更多文件夹",
            () => void read(folderId, more.dataset.cursor),
          );
        more.hidden = true;
        body.append(path, list, more);
        let generation = 0;
        async function read(target, cursor) {
          pickerController?.abort();
          pickerController = new AbortController();
          const signal = pickerController.signal,
            current = ++generation;
          el("assetDialogAccept").disabled = true;
          try {
            const page = await api.nodes(
              { folderId: target, limit: 100, cursor },
              { signal },
            );
            if (current !== generation || signal.aborted) return;
            folderId = target;
            path.replaceChildren(
              button("根目录", () => void read(null), "btn-link"),
            );
            for (const crumb of page.breadcrumbs)
              path.append(
                node("span", "/"),
                button(crumb.name, () => void read(crumb.folderId), "btn-link"),
              );
            if (!cursor) list.replaceChildren();
            for (const entry of page.items.filter(
              (item) => item.kind === "folder",
            ))
              list.append(
                button(
                  "▱ " + entry.name,
                  () => void read(entry.folderId),
                  "btn btn-secondary",
                ),
              );
            if (!list.children.length)
              list.append(node("p", "当前目录没有子文件夹。", "muted small"));
            more.dataset.cursor = page.nextCursor || "";
            more.hidden = !page.nextCursor;
            el("assetDialogAccept").disabled = false;
          } catch (error) {
            if (!signal.aborted)
              list.replaceChildren(node("p", errorText(error), "error-text"));
          }
        }
        void read(null);
      },
      "选择此目录",
    );
    el("assetDialogAccept").disabled = false;
    return accepted ? { folderId } : null;
  }
  async function mutate(action, success, { retryable = true } = {}) {
    if (state.busy || !state.userId) return;
    if (taskController.signal.aborted) taskController = new AbortController();
    state.busy = true;
    const context = state.contextKey;
    state.retry = null;
    updateActions();
    notice("正在处理…");
    try {
      const result = await action();
      if (context !== state.contextKey) return;
      await load();
      notice(typeof success === "function" ? success(result) : success);
      return result;
    } catch (error) {
      if (context !== state.contextKey) return;
      if (retryable && (!error.status || error.status >= 500))
        state.retry = () => mutate(action, success, { retryable });
      showError(error);
    } finally {
      if (context === state.contextKey) {
        state.busy = false;
        updateActions();
      }
    }
  }
  async function rename(item) {
    const name = await askName("重命名", nameFor(item));
    if (name)
      await mutate(() => api.rename(item, name, options()), "名称已更新");
  }
  async function renameMaterialGroup(item) {
    if (state.busy) return;
    const context = state.contextKey;
    const name = await askName("修改素材组名称", nameFor(item));
    if (!name || name === item.name || context !== state.contextKey) return;
    if (
      Array.from(name).length > 100 ||
      /[\u0000-\u001f\u007f-\u009f]/u.test(name)
    ) {
      notice("素材组名称最多100个字符，不能包含控制字符。", true);
      return;
    }
    await mutate(
      () =>
        api.renameMaterialGroup(
          item.groupId,
          { revision: item.revision, name },
          options(),
        ),
      "素材组名称已更新",
      { retryable: false },
    );
  }
  async function deleteMaterialEntry(item) {
    if (state.busy) return;
    const context = state.contextKey,
      group = !item.materialId;
    let scope, confirmation;
    const accepted = await dialog(
      group ? "删除认证素材组" : "删除认证素材",
      (body) => {
        body.append(node("p", nameFor(item)));
        const label = node("label", "删除范围", "field");
        scope = node("select");
        scope.setAttribute("aria-label", "删除范围");
        for (const [value, text] of [
          ["local", "仅从本地素材库移除"],
          ["upstream", "同时从供应商删除"],
        ]) {
          const option = node("option", text);
          option.value = value;
          scope.append(option);
        }
        scope.value = "local";
        label.append(scope);
        const warning = node("p", "", "muted small");
        const confirmationLabel = node("label", undefined, "asset-selection");
        confirmation = node("input");
        confirmation.type = "checkbox";
        confirmation.setAttribute(
          "aria-label",
          "确认永久删除供应商素材组及全部成员",
        );
        confirmationLabel.append(
          confirmation,
          node("span", "我确认永久删除供应商素材组及全部成员。"),
        );
        const update = () => {
          confirmation.checked = false;
          const cascade = group && scope.value === "upstream";
          confirmationLabel.hidden = !cascade;
          warning.textContent =
            scope.value === "local"
              ? group
                ? "仅移除本地空组；组内仍有素材时不能移除，请先处理成员。供应商资源保留。"
                : "仅移除本地记录，供应商资源保留。"
              : group
                ? "此操作不可恢复：供应商会删除该组及执行时的全部成员，包括未同步、已本地移除和确认后新增的成员。"
                : "此操作不可恢复，将永久删除这份供应商素材。已有生成结果不受影响。";
          el("assetDialogAccept").disabled = cascade;
        };
        scope.addEventListener("change", update);
        confirmation.addEventListener("change", () => {
          el("assetDialogAccept").disabled =
            group && scope.value === "upstream" && !confirmation.checked;
        });
        body.append(
          label,
          warning,
          confirmationLabel,
          node(
            "p",
            "认证对象不进入资产回收站。COS原件、生成历史和个人资产保留；撤销真人授权须另到第三方平台办理。",
            "muted small",
          ),
        );
        update();
      },
      "确认删除",
    );
    if (
      !accepted ||
      context !== state.contextKey ||
      (group && scope.value === "upstream" && !confirmation.checked)
    )
      return;
    const input = {
      requestId: crypto.randomUUID(),
      revision: item.revision,
      scope: scope.value,
      ...(group && scope.value === "upstream" ? { confirmCascade: true } : {}),
    };
    await mutate(
      async () => {
        const result = await (group
          ? api.deleteMaterialGroup(item.groupId, input, options())
          : api.deleteMaterial(item.materialId, input, options()));
        if (context === state.contextKey && result.operation)
          rememberOperation(result.operation);
        return result;
      },
      (result) =>
        result.operation && result.operation.state !== "succeeded"
          ? `删除${result.operation.state === "failed" ? "失败" : result.operation.state === "unknown" ? "结果待核对" : "处理中"}${result.operation.errorCode ? "：" + result.operation.errorCode : ""}。操作记录已保留，请查询原操作。`
          : "认证素材已移除，原件与已有作品保留。",
      { retryable: input.scope === "upstream" },
    );
  }
  async function save() {
    const sources = [...state.selected.values()].map(sourceFor),
      target = await pickFolder("保存到我的资产");
    if (!target) return;
    const input = { requestId: crypto.randomUUID(), ...target, sources };
    await mutate(
      () => api.save(input, options()),
      (result) => `已保存 ${result.items.length} 份独立副本。`,
    );
  }
  async function transfer(kind) {
    const items = [...state.selected.values()].map((item) =>
      item.kind === "folder"
        ? { kind: "folder", folderId: item.folderId, revision: item.revision }
        : {
            kind: "file",
            libraryItemId: item.libraryItemId,
            revision: item.revision,
          },
    );
    const target = await pickFolder(kind === "move" ? "移动到" : "复制到");
    if (!target) return;
    const input = {
      requestId: crypto.randomUUID(),
      targetFolderId: target.folderId,
      items,
    };
    await mutate(
      () => api.transfer(kind, input, options()),
      kind === "move" ? "已移动到目标目录" : "已创建独立副本",
    );
  }
  async function remove(items) {
    const tab = state.tab,
      context = state.contextKey;
    const scope = tab === "history" ? "history" : "personal";
    if (
      !items.length ||
      !["history", "library"].includes(tab) ||
      state.deletions?.[scope] !== true
    )
      return;
    const input = {
      requestId: crypto.randomUUID(),
      items: items.map((item) =>
        tab === "history"
          ? { historyId: item.historyId, revision: item.revision }
          : item.kind === "folder"
            ? {
                kind: "folder",
                folderId: item.folderId,
                revision: item.revision,
              }
            : {
                kind: "file",
                libraryItemId: item.libraryItemId,
                revision: item.revision,
              },
      ),
    };
    const accepted = await dialog(
      "移入回收站",
      (body) => {
        body.append(
          node("p", `将所选 ${items.length} 项移入回收站，30 天内可恢复。`),
        );
        if (items.some((item) => item.kind === "folder"))
          body.append(
            node(
              "p",
              "文件夹将连同当前活动子项一起回收；更早单独删除的子项仍保留在原回收批次。",
            ),
          );
        body.append(node("p", "已保存的独立副本及画布、作品中的引用会保留。"));
        const list = node("ul");
        for (const item of items) list.append(node("li", nameFor(item)));
        body.append(list);
      },
      "确认移入回收站",
    );
    if (!accepted || context !== state.contextKey || tab !== state.tab) return;
    await mutate(
      () => api.remove(scope, input, options()),
      (result) =>
        `已移入回收站：${result.items.length} 个批次，共 ${result.items.reduce((sum, item) => sum + item.memberCount, 0)} 项。可前往回收站恢复。`,
    );
  }
  async function restore(items) {
    const input = {
      requestId: crypto.randomUUID(),
      batchIds: items.map((item) => item.batchId),
    };
    await mutate(
      () => api.restore(input, options()),
      (result) =>
        result.items
          .map((item) =>
            item.kind === "history"
              ? "历史已恢复，保留原完成时间"
              : `${item.actualName} 已恢复${item.fallbackToRoot ? "至根目录" : ""}${item.renamed ? "（已自动处理重名）" : ""}`,
          )
          .join("；"),
    );
  }
  async function preview(item) {
    try {
      const ticket = await api.resolve(sourceFor(item), options()),
        url = safeMediaUrl(ticket.downloadUrl);
      await dialog(
        nameFor(item),
        (body) => {
          const kind = typeFor(item);
          const media = node(
            kind === "image" ? "img" : kind === "video" ? "video" : "audio",
          );
          media.src = url;
          media.controls = true;
          media.preload = "metadata";
          media.alt = nameFor(item);
          const wrap = node("div", undefined, "asset-preview");
          wrap.append(
            media,
            node(
              "p",
              `${bytesLabel(ticket.sizeBytes)} · ${ticket.contentType}`,
              "muted small",
            ),
            button("重新签发预览地址", () => void preview(item)),
          );
          body.append(wrap);
        },
        null,
      );
    } catch (error) {
      showError(error);
    }
  }
  async function download(items) {
    if (state.busy) return;
    const sources = items.map(sourceFor);
    if (sources.length === 1 && sources[0].kind !== "personal_folder") {
      try {
        const ticket = await api.resolve(sources[0], options()),
          link = node("a");
        link.href = safeMediaUrl(ticket.downloadUrl);
        link.download = ticket.filename;
        link.rel = "noopener";
        doc.body.append(link);
        link.click();
        link.remove();
        notice("已获取原件下载地址。链接过期后可再次点击下载。");
      } catch (error) {
        showError(error);
      }
      return;
    }
    if (typeof globalThis.showSaveFilePicker !== "function") {
      notice(
        "批量 ZIP 下载需要支持本地文件流的桌面 Chrome / Edge。当前浏览器可逐项下载原件。",
        true,
      );
      return;
    }
    // File picker must be called during the click gesture, before the first network await.
    let handle;
    try {
      handle = await globalThis.showSaveFilePicker({
        suggestedName: "Mio-资产.zip",
        types: [
          {
            description: "ZIP 资产包",
            accept: { "application/zip": [".zip"] },
          },
        ],
      });
    } catch (error) {
      if (error.name !== "AbortError") showError(error);
      return;
    }
    await mutate(
      async () => {
        const manifest = await api.manifest(sources, options()),
          writable = await handle.createWritable();
        el("assetCancelTask").hidden = false;
        await streamAssetZip({
          manifest,
          writable,
          resolve: api.resolve,
          signal: taskController.signal,
          onProgress: (p) => {
            el("assetProgress").hidden = !!p.done;
            el("assetProgress").max = Math.max(1, p.totalBytes);
            el("assetProgress").value = p.transferred;
            notice(
              `正在下载 ${p.complete}/${p.fileCount} · ${bytesLabel(p.transferred)} / ${bytesLabel(p.totalBytes)}${p.path ? " · " + p.path : ""}`,
            );
          },
        });
      },
      "ZIP 已完整保存，所有文件大小与 SHA-256 校验通过。",
      { retryable: false },
    );
    el("assetProgress").hidden = true;
    el("assetCancelTask").hidden = true;
  }
  async function upload(files) {
    if (!files.length || state.busy) return;
    if (files.length > 50) {
      notice("每批最多上传 50 个文件。", true);
      return;
    }
    const uploadContext = state.contextKey,
      folderId = state.folderId,
      rows = files.map((file) => {
        const row = node("div", undefined, "asset-upload-row"),
          text = node("span", file.name),
          status = node("span", "等待上传"),
          controller = new AbortController();
        let finished = false;
        const action = button("取消", () => {
          if (finished) {
            row.remove();
            el("assetUploads").hidden = !el("assetUploads").children.length;
          } else {
            action.disabled = true;
            status.textContent = "正在取消…";
            controller.abort();
          }
        });
        row.append(text, status, action);
        el("assetUploads").append(row);
        return {
          status,
          controller,
          finish(removable) {
            finished = true;
            action.hidden = !removable;
            action.disabled = false;
            action.textContent = "移除";
          },
        };
      });
    el("assetUploads").hidden = false;
    el("assetCancelTask").hidden = false;
    const input = {
      requestId: crypto.randomUUID(),
      folderId,
      files: files.map((file) => ({
        filename: file.name,
        contentType: file.type || "application/octet-stream",
        size: file.size,
      })),
    };
    await mutate(
      async () => {
        const signal = taskController.signal,
          context = state.contextKey;
        let tickets;
        try {
          try {
            tickets = await api.uploads(input, { signal });
          } catch (error) {
            if (signal.aborted || (error.status && error.status < 500))
              throw error;
            for (const row of rows)
              row.status.textContent = "初始化回执不确定，正在核对同一请求…";
            tickets = await api.uploads(input, { signal });
          }
        } catch (error) {
          if (context === state.contextKey)
            for (const row of rows) {
              row.status.textContent =
                signal.aborted || !error.status || error.status >= 500
                  ? "初始化回执未知，请刷新核对已完成文件；未完成会话将按服务端规则过期。"
                  : errorText(error);
              row.finish(true);
            }
          throw error;
        }
        if (context !== state.contextKey) return 0;
        let completed = 0;
        for (const ticket of tickets.items) {
          const row = rows[ticket.index],
            { status, controller } = row;
          if (ticket.error) {
            status.textContent = ticket.error.code;
            row.finish(true);
            continue;
          }
          const stop = () => controller.abort();
          signal.addEventListener("abort", stop, { once: true });
          if (signal.aborted) stop();
          const itemSignal = controller.signal;
          let putDone = false;
          try {
            itemSignal.throwIfAborted();
            status.textContent = "直传原件中…";
            await downloadFile(ticket, files[ticket.index], itemSignal);
            putDone = true;
            itemSignal.throwIfAborted();
            status.textContent = "校验并保存…";
            const finish = () =>
              api.complete(ticket.uploadId, { signal: itemSignal });
            let result;
            try {
              result = await finish();
            } catch (error) {
              if (itemSignal.aborted || (error.status && error.status < 500))
                throw error;
              status.textContent = "确认回执不确定，正在核对同一会话…";
              result = await finish();
            }
            if (context !== state.contextKey) return completed;
            status.textContent =
              result.state === "completed" ? "已保存" : result.state;
            completed++;
            row.finish(false);
          } catch (error) {
            if (context !== state.contextKey) return completed;
            status.textContent =
              itemSignal.aborted || error.name === "AbortError"
                ? "已停止，正在核对会话…"
                : errorText(error);
            if (!putDone || itemSignal.aborted || error.name === "AbortError") {
              try {
                const cancelled = await api.cancelUpload(ticket.uploadId);
                if (context !== state.contextKey) return completed;
                status.textContent =
                  cancelled.state === "completed"
                    ? "已完成并保留"
                    : cancelled.state === "cancelled"
                      ? itemSignal.aborted
                        ? "已取消"
                        : "上传失败，会话已取消"
                      : `上传终态：${cancelled.state}`;
                if (cancelled.state === "completed") completed++;
              } catch {
                if (context !== state.contextKey) return completed;
                status.textContent = "取消回执未知，请刷新核对已完成文件";
              }
            } else if (!error.status || error.status >= 500) {
              status.append(
                button("重试完成确认", async () => {
                  const result = await mutate(
                    () => api.complete(ticket.uploadId, options()),
                    "文件已确认保存",
                  );
                  if (
                    context === state.contextKey &&
                    result?.state === "completed"
                  ) {
                    status.textContent = "已保存";
                    row.finish(false);
                  }
                }),
              );
            }
            row.finish(true);
          } finally {
            signal.removeEventListener("abort", stop);
          }
        }
        return completed;
      },
      (count) => `已完成 ${count}/${files.length} 个文件。逐项状态见上传列表。`,
      { retryable: false },
    );
    if (uploadContext === state.contextKey) {
      el("assetCancelTask").hidden = true;
      el("assetFileInput").value = "";
    }
  }
  async function importCanvas() {
    const sources = [...state.selected.values()].map(sourceFor),
      projectName = await askName("添加到新画布 · 项目名称", "素材导入");
    if (!projectName) return;
    const input = { requestId: crypto.randomUUID(), projectName, sources };
    const result = await mutate(
      () => api.importCanvas(input, options()),
      (value) =>
        `已创建新项目与画布，导入 ${value.inputToNode.length} 个媒体节点。`,
    );
    if (result) {
      const link = button(
        "查看已保存的画布",
        () => void openCanvas(result.canvasId),
      );
      el("assetStatus").append(node("span", " "), link);
    }
  }
  async function createCanvasProject(project = null) {
    const name = await askName(
      project ? "新建画布 · 名称" : "新建画布项目 · 名称",
    );
    if (!name) return;
    const input = project
      ? {
          requestId: crypto.randomUUID(),
          projectId: project.projectId,
          title: name,
        }
      : { requestId: crypto.randomUUID(), name };
    const result = await mutate(
      () =>
        project
          ? api.createCanvas(input, options())
          : api.createCanvasProject(input, options()),
      project
        ? "画布已创建，可在我的画布中重新打开。"
        : "项目和首张画布已创建，可在我的画布中重新打开。",
    );
    if (result) {
      const canvasId = project ? result.id : result.firstCanvasId;
      el("assetStatus").append(
        node("span", " "),
        button("打开画布", () => void openCanvas(canvasId)),
      );
    }
  }
  function browseCanvases() {
    if (!state.userId) return;
    void dialog(
      "我的画布",
      (body) => {
        pickerController = new AbortController();
        const signal = pickerController.signal;
        const path = node("p", "选择项目", "muted small"),
          list = node("div", undefined, "asset-picker"),
          feedback = node("p", "", "muted small"),
          create = button("新建项目", () => void createCanvasProject(project)),
          back = button("返回项目", () => void read(null)),
          more = button("加载更多", () => void read(project, cursor));
        let project = null,
          cursor = null,
          generation = 0;
        back.hidden = more.hidden = true;
        body.append(path, create, back, list, feedback, more);
        async function read(target, next = null) {
          const current = ++generation;
          const append = !!next;
          project = target;
          create.textContent = target ? "新建画布" : "新建项目";
          cursor = null;
          back.hidden = !target;
          path.textContent = target ? `项目：${target.name}` : "选择项目";
          if (!append) list.replaceChildren();
          more.hidden = true;
          feedback.textContent = "加载中…";
          try {
            const page = target
              ? await api.projectCanvases(
                  { projectId: target.projectId, cursor: next, limit: 50 },
                  { signal },
                )
              : await api.canvasProjects(
                  { cursor: next, limit: 50 },
                  { signal },
                );
            if (signal.aborted || current !== generation) return;
            for (const item of page.items) {
              list.append(
                button(target ? item.title : item.name, () => {
                  if (target) void openCanvas(item.id);
                  else void read(item);
                }),
              );
            }
            cursor = page.nextCursor;
            more.textContent = "加载更多";
            more.hidden = !cursor;
            feedback.textContent = list.children.length
              ? ""
              : target
                ? "这个项目还没有画布。"
                : "还没有画布项目。";
          } catch (error) {
            if (signal.aborted || current !== generation) return;
            feedback.textContent = errorText(error);
            cursor = next;
            more.textContent = "重试";
            more.hidden = false;
          }
        }
        void read(null);
      },
      null,
    );
  }
  function editCanvasNode(canvasId, canvas, record) {
    let revision = canvas.revision,
      document = canvas.document,
      pending = null,
      busy = false,
      conflict = false;
    void dialog(
      "编辑节点名称",
      (body) => {
        const label = node("label", "节点名称", "field"),
          input = node("input"),
          status = node("p", "", "muted small"),
          save = button("保存节点", () => void submit()),
          refresh = button("读取最新版本", () => void reload()),
          back = button("返回画布", () => void openCanvas(canvasId));
        const epoch = state.epoch,
          version = dialogVersion;
        const active = () => epoch === state.epoch && version === dialogVersion;
        input.value = record.props.label || "";
        input.maxLength = 255;
        label.append(input);
        body.append(label, save, refresh, back, status);
        function controls() {
          input.disabled = busy;
          save.disabled = busy || conflict;
          refresh.hidden = !conflict;
          refresh.disabled = back.disabled = busy;
        }
        async function submit() {
          const name = input.value.trim();
          if (!name || busy || conflict) {
            if (!name) status.textContent = "请输入节点名称。";
            return;
          }
          if (!pending || pending.name !== name) {
            const next = structuredClone(document);
            const target = next.records.find(
              (item) =>
                item.id === record.id &&
                item.type === "free-canvas-node" &&
                item.props.nodeType === record.props.nodeType,
            );
            if (!target) {
              conflict = true;
              controls();
              status.textContent = "节点已变化，请读取最新版本。";
              return;
            }
            target.props.label = name;
            pending = {
              name,
              input: {
                requestId: crypto.randomUUID(),
                baseRevision: revision,
                document: next,
              },
            };
          }
          busy = true;
          controls();
          status.textContent = "正在保存…";
          try {
            const saved = await api.saveCanvas(
              canvasId,
              pending.input,
              options(),
            );
            if (!active()) return;
            revision = saved.revision;
            document = pending.input.document;
            pending = null;
            status.textContent = "节点名称已保存。";
          } catch (error) {
            if (!active()) return;
            if (error.code === "REVISION_CONFLICT") {
              conflict = true;
              pending = null;
              status.textContent =
                "画布已在其他位置修改。草稿已保留，请读取最新版本。";
            } else status.textContent = `${errorText(error)}；可保留名称重试。`;
          } finally {
            if (active()) {
              busy = false;
              controls();
            }
          }
        }
        async function reload() {
          if (busy) return;
          busy = true;
          controls();
          try {
            const latest = await api.canvas(canvasId, options());
            if (!active()) return;
            const target = latest.document.records.find(
              (item) =>
                item.id === record.id &&
                item.type === "free-canvas-node" &&
                item.props.nodeType === record.props.nodeType,
            );
            if (!target || latest.archivedAt) {
              status.textContent =
                "节点已删除、类型已改变或画布已归档，不能保存草稿。";
              return;
            }
            status.textContent = `最新节点名称：${target.props.label || "未命名"}。草稿仍在输入框中，请复制后重新打开画布再编辑。`;
          } catch (error) {
            if (active()) status.textContent = errorText(error);
          } finally {
            if (active()) {
              busy = false;
              controls();
            }
          }
        }
        controls();
      },
      null,
    );
  }
  async function openCanvas(canvasId) {
    try {
      const epoch = state.epoch,
        version = dialogVersion;
      const canvas = await api.canvas(canvasId, options());
      const records = (canvas.document?.records || canvas.records || []).filter(
        (record) => record.type === "free-canvas-node",
      );
      const results = [];
      for (let i = 0; i < records.length; i += 10) {
        const group = await Promise.allSettled(
          records
            .slice(i, i + 10)
            .map((record) => api.canvasResults(canvasId, record.id, options())),
        );
        results.push(
          ...group.map((item) =>
            item.status === "fulfilled"
              ? item.value.currentResult
              : { unavailable: true },
          ),
        );
      }
      const assetIds = [
        ...new Set(results.map((result) => result?.assetId).filter(Boolean)),
      ];
      const media = new Map();
      for (let i = 0; i < assetIds.length; i += 100) {
        const page = await api.canvasResolve(
          canvasId,
          assetIds.slice(i, i + 100),
          options(),
        );
        for (const item of page.items) media.set(item.assetId, item);
      }
      if (epoch !== state.epoch || version !== dialogVersion) return;
      await dialog(
        canvas.title || canvas.name || "已保存的画布",
        (body) => {
          if (!canvas.archivedAt) {
            const label = node("label", "画布名称", "field"),
              input = node("input"),
              status = node("p", "", "muted small"),
              saveButton = button("保存名称", () => void saveTitle()),
              refreshButton = button(
                "读取最新版本",
                () => void refreshVersion(),
              );
            input.value = canvas.title;
            input.maxLength = 255;
            let revision = canvas.revision,
              pending = null,
              conflict = false,
              busy = false;
            const viewVersion = dialogVersion;
            const active = () =>
              epoch === state.epoch && viewVersion === dialogVersion;
            const controls = () => {
              input.disabled = busy;
              saveButton.disabled = busy || conflict;
              refreshButton.hidden = !conflict;
              refreshButton.disabled = busy;
            };
            async function saveTitle() {
              const title = input.value.trim();
              if (!title || busy || conflict) {
                if (!title) status.textContent = "请输入画布名称。";
                return;
              }
              if (!pending || pending.title !== title)
                pending = {
                  requestId: crypto.randomUUID(),
                  baseRevision: revision,
                  title,
                };
              busy = true;
              controls();
              status.textContent = "正在保存…";
              try {
                const saved = await api.saveCanvas(
                  canvasId,
                  pending,
                  options(),
                );
                if (!active()) return;
                revision = saved.revision;
                pending = null;
                el("assetDialogTitle").textContent = saved.title;
                input.value = saved.title;
                status.textContent = "名称已保存。";
              } catch (error) {
                if (!active()) return;
                if (error.code === "REVISION_CONFLICT") {
                  conflict = true;
                  pending = null;
                  status.textContent =
                    "画布已在其他位置修改。草稿已保留，请读取最新版本后再决定是否保存。";
                } else
                  status.textContent = `${errorText(error)}；可保留名称重试。`;
              } finally {
                if (active()) {
                  busy = false;
                  controls();
                }
              }
            }
            async function refreshVersion() {
              if (busy) return;
              busy = true;
              controls();
              try {
                const latest = await api.canvas(canvasId, options());
                if (!active()) return;
                revision = latest.revision;
                conflict = false;
                status.textContent = `最新名称：${latest.title}。你的草稿仍保留，确认后可再次保存。`;
              } catch (error) {
                if (active()) status.textContent = errorText(error);
              } finally {
                if (active()) {
                  busy = false;
                  controls();
                }
              }
            }
            label.append(input);
            body.append(label, saveButton, refreshButton, status);
            controls();
          }
          body.append(
            node(
              "p",
              `已保存 ${records.length} 个节点。媒体通过画布持有关系重新获取。`,
              "muted small",
            ),
          );
          const grid = node("div", undefined, "asset-grid");
          for (const [index, record] of records.entries()) {
            const card = node("article", undefined, "asset-card"),
              visual = node(
                "div",
                symbols[record.props.nodeType] || "◇",
                "asset-visual",
              );
            const result = results[index],
              item = media.get(result?.assetId);
            if (result?.unavailable) visual.textContent = "节点结果暂不可用";
            else if (result?.text) visual.textContent = result.text;
            else if (
              item?.available &&
              item.downloadUrl &&
              ["image", "video", "audio"].includes(record.props.nodeType)
            ) {
              try {
                const preview = node(
                  record.props.nodeType === "image"
                    ? "img"
                    : record.props.nodeType,
                );
                preview.src = safeMediaUrl(item.downloadUrl);
                if (record.props.nodeType !== "image") preview.controls = true;
                else preview.alt = record.props.label || "画布媒体";
                visual.replaceChildren(preview);
              } catch {
                visual.textContent = "媒体地址不可用";
              }
            } else if (result?.assetId) visual.textContent = "媒体暂不可用";
            card.append(
              visual,
              node("div", record.props.label || "媒体节点", "asset-card-body"),
            );
            if (!canvas.archivedAt && canvas.document) {
              card.append(
                button("编辑节点名称", () =>
                  editCanvasNode(canvasId, canvas, record),
                ),
              );
            }
            grid.append(card);
          }
          body.append(grid);
        },
        null,
      );
    } catch (error) {
      showError(error);
    }
  }
  const operationKey = () =>
    "mio.asset-operations:" + (state.storageKey || state.contextKey);
  function rememberOperation(value, kind = "operation") {
    const id = value.operationId || value.sessionId;
    if (!id) return;
    state.operations = [
      {
        id,
        kind,
        state: value.state,
        errorCode: value.errorCode || null,
        ...(kind === "recycle-empty"
          ? {
              totalCount: value.totalCount,
              processedCount: value.processedCount,
              failedCount: value.failedCount,
            }
          : {}),
        groupId: value.groupId || null,
        launchUrl: kind === "auth" && value.launchUrl ? value.launchUrl : null,
      },
      ...state.operations.filter((item) => item.id !== id),
    ].slice(0, 30);
    // Store only local stable IDs and public states. No media URLs or supplier credentials.
    try {
      globalThis.sessionStorage?.setItem(
        operationKey(),
        JSON.stringify(state.operations.map(({ launchUrl, ...item }) => item)),
      );
    } catch {
      /* Storage-disabled browsers retain the in-memory operation. */
    }
    renderOperations();
  }
  function renderOperations() {
    const area = el("assetOperations");
    area.replaceChildren();
    area.hidden = !state.userId || !state.operations.length;
    const states = {
      creating: "正在创建",
      pending: "等待认证",
      verifying: "正在核验",
      processing: "审核中",
      succeeded: "已完成",
      completed: "已完成",
      failed: "失败",
      unknown: "结果待核对",
      expired: "已过期",
      deleting: "处理中",
    };
    for (const operation of state.operations) {
      const row = node("div", undefined, "asset-operation");
      row.append(
        node(
          "span",
          `${operation.kind === "recycle-empty" ? "清空回收站" : operation.kind === "auth" ? "真人认证" : "素材操作"} · ${states[operation.state] || operation.state}${operation.errorCode ? " · " + operation.errorCode : ""}`,
        ),
      );
      if (operation.kind === "recycle-empty") {
        row.append(
          node(
            "span",
            `已处理 ${operation.processedCount || 0} / ${operation.totalCount || 0} 个批次${operation.failedCount ? `，${operation.failedCount} 项待核实，后台稍后重试` : ""}`,
          ),
        );
        const progress = node("progress");
        progress.max = operation.totalCount || 1;
        progress.value = operation.processedCount || 0;
        progress.setAttribute("aria-label", "回收站清空进度");
        row.append(progress);
      }
      row.append(button("查询原操作", () => void queryOperation(operation)));
      if (operation.groupId)
        row.append(
          button("打开素材组", () => {
            globalThis.location.hash = "#assets/seedance/" + operation.groupId;
          }),
        );
      area.append(row);
    }
  }
  async function queryOperation(operation) {
    const result = await mutate(
      () =>
        operation.kind === "recycle-empty"
          ? api.recycleOperation(operation.id, options())
          : operation.kind === "auth"
            ? api.refreshAuth(operation.id, options())
            : api.operation(operation.id, options()),
      "已重新读取原操作状态",
      { retryable: false },
    );
    if (result) {
      rememberOperation(result, operation.kind);
      if (operation.kind === "recycle-empty") {
        recyclePollAttempts = 0;
        scheduleRecyclePoll();
      }
      if (operation.kind === "auth" && result.launchUrl) await showAuth(result);
    }
  }
  function scheduleRecyclePoll() {
    clearTimeout(recyclePollTimer);
    if (
      !state.active ||
      !state.userId ||
      recyclePollAttempts >= 30 ||
      !state.operations.some(
        (item) => item.kind === "recycle-empty" && item.state !== "succeeded",
      )
    )
      return;
    recyclePollTimer = setTimeout(async () => {
      const context = state.contextKey,
        signal = operationController.signal;
      recyclePollAttempts++;
      let changed = false;
      for (const item of [...state.operations]) {
        if (item.kind !== "recycle-empty" || item.state === "succeeded")
          continue;
        try {
          const result = await api.recycleOperation(item.id, { signal });
          if (signal.aborted || context !== state.contextKey) return;
          changed ||= result.processedCount !== item.processedCount;
          rememberOperation(result, "recycle-empty");
        } catch (error) {
          if (signal.aborted || context !== state.contextKey) return;
          // An unavailable status read cannot decide whether an accepted operation completed.
          if (error.status === 401) return;
        }
      }
      if (changed && state.tab === "recycle" && !state.busy) await load();
      if (context === state.contextKey) scheduleRecyclePoll();
    }, 2000);
    recyclePollTimer?.unref?.();
  }
  async function finalizeRecycle(items, empty = false) {
    if (
      state.tab !== "recycle" ||
      state.busy ||
      state.recycle?.[empty ? "empty" : "purge"] !== true ||
      (!empty && !items.length)
    )
      return;
    const context = state.contextKey;
    const input = {
      requestId: crypto.randomUUID(),
      ...(!empty ? { batchIds: items.map((item) => item.batchId) } : {}),
    };
    const accepted = await dialog(
      empty ? "清空回收站" : "彻底删除",
      (body) => {
        body.append(
          node(
            "p",
            empty
              ? "将清空受理时回收站的全部开放批次，包含尚未加载的页面。之后新删除的条目不会加入本次清空。"
              : `将彻底删除所选 ${items.length} 个批次，文件夹包含本批全部冻结成员。`,
          ),
        );
        body.append(
          node("p", "此操作不可恢复。已保存的独立副本和作品引用继续保留。"),
        );
        if (!empty) {
          const list = node("ul");
          for (const item of items) list.append(node("li", nameFor(item)));
          body.append(list);
        }
      },
      empty ? "确认清空" : "确认彻底删除",
    );
    if (!accepted || context !== state.contextKey || state.tab !== "recycle")
      return;
    await mutate(
      async () => {
        const result = await (empty
          ? api.emptyRecycle(input, options())
          : api.purge(input, options()));
        if (context !== state.contextKey) return result;
        // Persist acceptance inside the retryable closure, including lost-response retries.
        if (empty) {
          rememberOperation(result, "recycle-empty");
          recyclePollAttempts = 0;
          scheduleRecyclePoll();
        }
        return result;
      },
      (result) =>
        empty
          ? `清空已受理，共 ${result.totalCount} 个批次。可在操作记录查询进度。`
          : `已彻底删除 ${result.items.length} 个批次。`,
    );
  }
  async function syncGroup(groupId, cursor) {
    const result = await mutate(
      () => api.syncGroup(groupId, cursor, options()),
      "已同步一页素材",
      { retryable: false },
    );
    if (result?.nextCursor) {
      notice(`已同步 ${result.syncedCount} 份素材，还有后续页。`);
      el("assetStatus").append(
        button(
          "继续同步下一页",
          () => void syncGroup(groupId, result.nextCursor),
        ),
      );
    }
  }
  async function materialOperation(result) {
    const operation = result?.operation;
    if (!operation) return result;
    rememberOperation(operation);
    if (operation.state === "failed")
      throw new Error(`认证操作失败：${operation.errorCode || "未知错误"}`);
    if (operation.state !== "succeeded") {
      notice(
        `${operation.state === "unknown" ? "结果待核对" : "处理中"}，操作记录已保留，请查询原操作。`,
      );
    }
    return result;
  }
  async function certify() {
    const sources = [...state.selected.values()];
    let selected;
    const accepted = await dialog(
      "导入认证素材组",
      (body) => {
        const list = node("div", undefined, "asset-picker");
        body.append(
          node("p", "仅支持图片；提交后由认证素材库审核。", "muted small"),
          list,
        );
        el("assetDialogAccept").disabled = true;
        pickerController = new AbortController();
        const signal = pickerController.signal;
        const more = button("更多素材组", () => void read(more.dataset.cursor));
        more.hidden = true;
        body.append(more);
        async function read(cursor) {
          try {
            const page = await api.groups({ limit: 100, cursor }, { signal });
            if (signal.aborted) return;
            for (const group of page.items.filter(
              (group) =>
                group.state === "ready" &&
                (group.type === "aigc" || group.authStatus === "verified"),
            )) {
              list.append(
                button(
                  group.name,
                  () => {
                    selected = group;
                    for (const b of list.children)
                      b.classList.remove("btn-primary");
                    el("assetDialogAccept").disabled = false;
                    notice();
                  },
                  "btn btn-secondary",
                ),
              );
            }
            more.dataset.cursor = page.nextCursor || "";
            more.hidden = !page.nextCursor;
            if (!list.children.length)
              list.append(
                node(
                  "p",
                  "请先到 Seedance 认证素材库创建或认证分组。",
                  "muted",
                ),
              );
          } catch (error) {
            if (!signal.aborted)
              list.append(node("p", errorText(error), "error-text"));
          }
        }
        void read();
      },
      "提交认证",
    );
    el("assetDialogAccept").disabled = false;
    if (!accepted || !selected) return;
    // Each supplier write has a stable request ID; unknown results never cause a new request.
    const inputs = sources.map((item) => ({
      requestId: crypto.randomUUID(),
      assetId: item.assetId,
      name: [...nameFor(item)].slice(0, 100).join(""),
    }));
    await mutate(
      async () => {
        for (const input of inputs) {
          const result = await api.registerMaterial(
            selected.groupId,
            input,
            options(),
          );
          await materialOperation(result);
          if (result.operation?.state !== "succeeded") return "pending";
        }
        return "completed";
      },
      (value) =>
        value === "pending"
          ? "已保留原认证操作，请到素材组查询状态；后续图片尚未提交。"
          : "已登记全部图片，请到认证素材组更新审核状态。",
    );
  }
  async function importIntoGroup() {
    const groupId = state.groupId,
      context = state.contextKey;
    if (!groupId || state.busy || !state.userId) return;
    try {
      const group = await api.group(groupId, options());
      if (context !== state.contextKey || state.groupId !== groupId) return;
      if (
        group.state !== "ready" ||
        (group.type === "real" && group.authStatus !== "verified")
      ) {
        notice("素材组尚未就绪，请先查询原操作或完成真人认证。", true);
        return;
      }
      const selected = await assetPicker().open({
        title: "选择要导入认证素材组的图片",
        mediaTypes: ["image"],
        max: 100,
        maxBytes: 20 * 1024 * 1024,
        contentTypes: ["image/jpeg", "image/png", "image/webp"],
      });
      if (
        !selected?.length ||
        context !== state.contextKey ||
        state.groupId !== groupId ||
        !state.active
      )
        return;
      const inputs = selected.map((item) => ({
        requestId: crypto.randomUUID(),
        assetId: item.assetId,
        name: [...(item.filename || "未命名")].slice(0, 100).join(""),
      }));
      await mutate(
        async () => {
          for (const input of inputs) {
            const result = await api.registerMaterial(
              groupId,
              input,
              options(),
            );
            await materialOperation(result);
            if (result.operation?.state !== "succeeded") return "pending";
          }
          return "completed";
        },
        (value) =>
          value === "pending"
            ? "已保留原认证操作，请查询状态；后续图片尚未提交。"
            : "已登记图片，请更新审核状态。",
        { retryable: false },
      );
    } catch (error) {
      if (context === state.contextKey && state.groupId === groupId)
        showError(error);
    }
  }
  async function realAuth() {
    const input = {
      requestId: crypto.randomUUID(),
      source: "materials",
      returnTarget: "materials",
    };
    const result = await mutate(async () => {
      try {
        return await api.createAuth(input, options());
      } catch (error) {
        if (error.code === "NOT_FOUND")
          throw new Error(
            "真人认证尚未配置可公开访问的 HTTPS 回调地址，请联系管理员配置后再试。",
          );
        throw error;
      }
    }, "真人认证会话已创建，请打开认证页面扫码。", { retryable: false });
    if (!result) return;
    rememberOperation(result, "auth");
    await showAuth(result);
  }
  async function showAuth(result) {
    const sessionId = result.sessionId || result.authSessionId;
    if (!sessionId) {
      notice("后端认证响应缺少会话身份，请检查服务版本。", true);
      return;
    }
    await dialog(
      "真人扫码认证",
      (body) => {
        body.append(node("p", "在认证页面完成手机扫码后，点击查询结果。"));
        if (result.launchUrl) {
          const link = node("a", "打开手机扫码认证页", "btn btn-primary");
          const url = new URL(result.launchUrl, globalThis.location.origin);
          if (
            url.origin !== globalThis.location.origin &&
            url.protocol !== "https:"
          )
            throw new Error("认证地址无效");
          link.href = url.href;
          link.target = "_blank";
          link.rel = "noopener";
          body.append(link);
        } else
          body.append(
            node(
              "p",
              "当前会话暂未提供可用认证入口，请查询原会话状态。",
              "muted",
            ),
          );
        body.append(
          button("查询认证结果", async () => {
            try {
              const value = await api.refreshAuth(sessionId, options());
              rememberOperation(value, "auth");
              notice(`认证状态：${value.state}`);
              if (value.groupId) {
                closeDialog();
                state.groupId = value.groupId;
                await load();
              }
            } catch (error) {
              showError(error);
            }
          }),
        );
      },
      null,
    );
  }
  for (const tab of Object.keys(titles))
    el(`assetTab-${tab}`).addEventListener("click", () => {
      globalThis.location.hash = `#assets/${tab}`;
    });
  el("assetTabList").addEventListener("keydown", (event) => {
    const tabs = Object.keys(titles),
      index = tabs.indexOf(state.tab);
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? tabs.length - 1
            : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) %
              tabs.length;
      el(`assetTab-${tabs[next]}`).click();
      el(`assetTab-${tabs[next]}`).focus();
    }
  });
  el("assetRefresh").addEventListener("click", () => void load());
  el("assetMore").addEventListener("click", () => void load(true));
  el("assetLogin").addEventListener("click", onLogin);
  el("assetSearchForm").addEventListener("submit", (event) => {
    event.preventDefault();
    state.locateItemId = null;
    state.locatedItemId = null;
    state.q = el("assetSearch").value.trim();
    void load();
  });
  el("assetMediaType").addEventListener("change", () => {
    state.mediaType = el("assetMediaType").value;
    void load();
  });
  el("assetGroupType").addEventListener("change", () => {
    state.groupType = el("assetGroupType").value;
    state.groupId = null;
    void load();
  });
  el("assetSelectAll").addEventListener("change", () => {
    state.selected.clear();
    if (el("assetSelectAll").checked)
      for (const item of state.items.slice(0, 100))
        state.selected.set(keyFor(item), item);
    renderGrid();
    updateActions();
  });
  el("assetNewFolder").addEventListener("click", async () => {
    const name = await askName("新建文件夹");
    if (!name) return;
    const input = {
      requestId: crypto.randomUUID(),
      parentId: state.folderId,
      name,
    };
    await mutate(() => api.createFolder(input, options()), "文件夹已创建");
  });
  el("assetUpload").addEventListener("click", () =>
    el("assetFileInput").click(),
  );
  el("assetFileInput").addEventListener(
    "change",
    () => void upload(Array.from(el("assetFileInput").files)),
  );
  el("assetSave").addEventListener("click", () => void save());
  el("assetMove").addEventListener("click", () => void transfer("move"));
  el("assetCopy").addEventListener("click", () => void transfer("copy"));
  el("assetDownload").addEventListener(
    "click",
    () => void download([...state.selected.values()]),
  );
  el("assetRestore").addEventListener(
    "click",
    () => void restore([...state.selected.values()]),
  );
  el("assetPurge").addEventListener(
    "click",
    () => void finalizeRecycle([...state.selected.values()]),
  );
  el("assetEmpty").addEventListener(
    "click",
    () => void finalizeRecycle([], true),
  );
  el("assetCanvas").addEventListener("click", () => void importCanvas());
  el("assetBrowseCanvases").addEventListener("click", browseCanvases);
  el("assetCertify").addEventListener("click", () => void certify());
  el("assetImportGroup").addEventListener(
    "click",
    () => void importIntoGroup(),
  );
  el("assetRetry").addEventListener("click", () => {
    const retry = state.retry;
    state.retry = null;
    void retry?.();
  });
  el("assetCancelTask").addEventListener("click", () => {
    taskController.abort();
    notice("正在停止当前传输…");
  });
  el("assetNewGroup").addEventListener("click", async () => {
    const name = await askName("新建 AIGC 素材组");
    if (!name) return;
    const input = { requestId: crypto.randomUUID(), type: "aigc", name };
    const result = await mutate(
      () => api.createGroup(input, options()),
      "素材组创建请求已处理",
    );
    if (result) await materialOperation(result).catch(showError);
  });
  el("assetDelete").addEventListener(
    "click",
    () => void remove([...state.selected.values()]),
  );
  el("assetRealAuth").addEventListener("click", () => void realAuth());
  el("assetDialogClose").addEventListener("click", () => closeDialog());
  el("assetDialogCancel").addEventListener("click", () => closeDialog());
  el("assetDialogAccept").addEventListener("click", () => closeDialog(true));
  el("assetDialog").addEventListener("cancel", (event) => {
    event.preventDefault();
    closeDialog();
  });
  return {
    state,
    load,
    upload,
    download,
    setContext(context) {
      const storageKey = `${context.mode || ""}:${context.userId || ""}`;
      const key = `${storageKey}:${context.sessionId || ""}`;
      if (key === state.contextKey) return;
      state.contextKey = key;
      state.storageKey = storageKey;
      state.userId = context.userId || null;
      queryController.abort();
      taskController.abort();
      taskController = new AbortController();
      pickerController?.abort();
      closeDialog();
      state.epoch++;
      state.items = [];
      state.q = "";
      state.locatedItemId = null;
      el("assetSearch").value = "";
      state.busy = false;
      state.retry = null;
      state.operations = [];
      state.deletions = null;
      state.recycle = null;
      clearTimeout(recyclePollTimer);
      operationController.abort();
      operationController = new AbortController();
      recyclePollAttempts = 0;
      try {
        const stored = JSON.parse(
          globalThis.sessionStorage?.getItem(operationKey()) || "[]",
        );
        if (Array.isArray(stored))
          state.operations = stored
            .filter(
              (item) =>
                item &&
                typeof item.id === "string" &&
                ["auth", "operation", "recycle-empty"].includes(item.kind) &&
                typeof item.state === "string",
            )
            .slice(0, 30);
      } catch {
        /* Retain normal browsing without storage. */
      }
      resetSelection();
      renderOperations();
      scheduleRecyclePoll();
      el("assetUploads").replaceChildren();
      el("assetUploads").hidden = true;
      el("assetProgress").hidden = el("assetCancelTask").hidden = true;
      if (state.active) void load();
    },
    activate(active, tab = "history", routeId = null, locateItemId = null) {
      const folderId = tab === "library" ? routeId : null,
        groupId = tab === "seedance" ? routeId : null;
      const changed =
        state.tab !== tab ||
        state.locateItemId !== locateItemId ||
        (!locateItemId && state.folderId !== folderId) ||
        state.groupId !== groupId;
      state.active = active;
      if (!active) {
        clearTimeout(recyclePollTimer);
        operationController.abort();
        operationController = new AbortController();
      } else {
        recyclePollAttempts = 0;
        scheduleRecyclePoll();
      }
      if (active) {
        state.tab = Object.hasOwn(titles, tab) ? tab : "history";
        if (changed) {
          state.folderId = folderId;
          state.locateItemId = locateItemId;
          state.locatedItemId = null;
          state.q = "";
          el("assetSearch").value = "";
          state.groupId = groupId;
        }
        controls();
        if (changed || !state.items.length) void load();
      } else {
        queryController.abort();
        state.epoch++;
        state.loading = false;
      }
    },
  };
}
