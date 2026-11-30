import { getAssetPicker } from "./asset-picker.js";
import {
  dramaApi as defaultDramaApi,
  dramaResultSource,
  MAX_ASSET_UPLOAD_BYTES,
  putAssetBytes,
  sourceKindLabel,
} from "./drama-api.js";
import { assetApi } from "./asset-api.js";
import { safeMediaUrl } from "./asset-downloads.js";

const SUBJECT_TYPES = { character: "角色", scene: "场景", prop: "道具" };
const EPISODE_STATUS = {
  draft: "草稿",
  scripted: "已编剧",
  extracted: "已提取",
  storyboarded: "已分镜",
  editing: "剪辑中",
  edited: "已完成",
};
const CONTENT_FIELDS = [
  ["heading", "镜头标题", "text"],
  ["description", "画面描述", "textarea"],
  ["dialogue", "对白", "textarea"],
  ["camera", "机位 / 运镜", "text"],
  ["shotSize", "景别", "text"],
  ["prompt", "生成提示", "textarea"],
];
const SOURCE_KINDS = ["generation_history", "personal_library"];

function isUnknown(error) {
  return !error || !error.status || error.status >= 500;
}

function errorMessage(error) {
  if (!error) return "操作失败，请重试。";
  if (error.code === "UNAUTHORIZED") return "登录已失效，请重新登录。";
  if (error.code === "PROJECT_ARCHIVED") return "项目已归档，只读保留。";
  if (error.code === "REVISION_CONFLICT")
    return "内容已在别处更新。草稿仍保留，请刷新最新内容后再提交。";
  if (error.code === "REQUEST_CONFLICT")
    return "请求身份与已保存结果冲突，请刷新核对后再试。";
  if (error.code === "MEDIA_SOURCE_INVALID")
    return "所选素材来源无效，请重新选择。";
  if (error.code === "DOWNLOAD_SOURCE_UNAVAILABLE")
    return "素材已被删除或不可用，请刷新后重新选择。";
  if (error.code === "EPISODE_NUMBER_CONFLICT") return "分集编号已存在，请换一个编号。";
  if (error.code === "SUBJECT_NAME_CONFLICT") return "同类型主体名称已存在。";
  if (error.code === "ASSET_NOT_READY") return "素材尚未就绪，请稍后刷新。";
  return error.message || "操作失败，请重试。";
}

function validSource(source) {
  if (!source || typeof source !== "object" || Array.isArray(source)) return false;
  if (!SOURCE_KINDS.includes(source.kind)) return false;
  if (source.kind === "generation_history")
    return typeof source.historyId === "string" && source.historyId.length > 0;
  return typeof source.libraryItemId === "string" && source.libraryItemId.length > 0;
}

export function createDramaWorkspace({
  root = null,
  document: documentOption = null,
  api = defaultDramaApi,
  picker = null,
  assets = assetApi,
  context = null,
  getContext = null,
  newRequestId = () => globalThis.crypto.randomUUID(),
  uploadBytes = putAssetBytes,
  chooseFile = null,
} = {}) {
  let doc = documentOption || root?.ownerDocument || globalThis.document || null;
  let mountedRoot = null;
  let queryController = new AbortController();
  let ui = null;

  const state = {
    mounted: false,
    active: false,
    context: { mode: "", userId: null, sessionId: null },
    contextKey: "",
    userId: null,
    loading: false,
    busy: false,
    busyLabel: "",
    error: "",
    notice: "",
    conflict: "",
    projects: [],
    projectId: null,
    project: null,
    overview: null,
    episodes: [],
    episodeId: null,
    storyboard: null,
    subjects: [],
    assets: new Map(),
    pending: new Map(),
    requestIds: new Map(),
    epoch: 0,
    dialog: null,
    upload: null,
  };

  const h = (tag, props = {}, ...children) => {
    const node = doc.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === undefined || value === null) continue;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key === "dataset") Object.assign(node.dataset, value);
      else if (key === "onclick") node.addEventListener("click", value);
      else if (key === "onsubmit") node.addEventListener("submit", value);
      else if (key === "onchange") node.addEventListener("change", value);
      else if (key === "aria") {
        for (const [name, text] of Object.entries(value))
          node.setAttribute(name, String(text));
      } else node[key] = value;
    }
    for (const child of children.flat(Infinity)) if (child) node.append(child);
    return node;
  };
  const button = (text, action, className = "") =>
    h("button", { type: "button", class: `drama-button ${className}`.trim(), text, onclick: action });
  const muted = (text) => h("p", { class: "muted small", text });

  function contextOf(input) {
    return {
      mode: input?.mode || "",
      userId: input?.userId || null,
      sessionId: input?.sessionId || null,
    };
  }
  function keyOf(context) {
    return `${context.mode}:${context.userId || ""}:${context.sessionId || ""}`;
  }
  function pickerFor() {
    const instance = picker || getAssetPicker(doc);
    return instance;
  }
  function requestIdFor(key) {
    let id = state.requestIds.get(key);
    if (!id) {
      id = newRequestId();
      state.requestIds.set(key, id);
    }
    return id;
  }
  function settle(key) {
    state.requestIds.delete(key);
  }
  function beginRun() {
    queryController.abort();
    queryController = new AbortController();
    return { run: ++state.epoch, signal: queryController.signal };
  }
  function live(run) {
    return run.run === state.epoch && !run.signal.aborted;
  }
  function clearProject() {
    state.project = null;
    state.overview = null;
    state.episodes = [];
    state.episodeId = null;
    state.storyboard = null;
    state.subjects = [];
    state.assets.clear();
  }
  function resetAll() {
    abortUpload();
    queryController.abort();
    queryController = new AbortController();
    state.epoch++;
    closeDialog(null);
    state.projects = [];
    state.projectId = null;
    clearProject();
    state.pending.clear();
    state.requestIds.clear();
    state.loading = false;
    state.busy = false;
    state.busyLabel = "";
    state.error = "";
    state.notice = "";
    state.conflict = "";
  }
  function setContext(input = {}) {
    const next = contextOf(input);
    const key = keyOf(next);
    if (key === state.contextKey) {
      state.context = next;
      return false;
    }
    resetAll();
    state.context = next;
    state.contextKey = key;
    state.userId = next.userId;
    try {
      pickerFor().setContext?.({
        userId: next.userId,
        sessionId: next.sessionId,
        mode: next.mode,
      });
    } catch {
      /* The injected picker may not expose a context hook in tests. */
    }
    if (state.mounted) render();
    if (state.active && state.userId && state.mounted) void loadProjects();
    return true;
  }
  function guardContext(context) {
    return context === state.contextKey;
  }

  function setNotice(text) {
    state.notice = text;
    state.error = "";
    state.conflict = "";
  }
  function setError(text) {
    state.error = text;
    state.notice = "";
    state.conflict = "";
  }

  async function write({ key, label, call, done }) {
    if (!state.active || !state.userId || state.busy) return { ok: false, message: "" };
    const context = state.contextKey;
    const requestId = requestIdFor(key);
    state.busy = true;
    state.busyLabel = label;
    state.error = "";
    state.notice = "";
    state.conflict = "";
    render();
    try {
      const result = await call(requestId);
      if (!guardContext(context)) return { ok: false, message: "" };
      settle(key);
      state.pending.delete(key);
      state.busy = false;
      state.busyLabel = "";
      await done?.(result);
      if (guardContext(context)) render();
      return { ok: true, result };
    } catch (error) {
      if (!guardContext(context)) return { ok: false, message: "" };
      state.busy = false;
      state.busyLabel = "";
      if (isUnknown(error)) {
        state.pending.set(key, {
          label,
          retry: () => {
            state.pending.delete(key);
            return write({ key, label, call, done });
          },
        });
        setError(`${label}结果未知：${error.message || "网络中断"}。已保留原请求身份，可手动重试核对。`);
      } else {
        settle(key);
        state.pending.delete(key);
        setError(errorMessage(error));
        if (error.code === "REVISION_CONFLICT")
          state.conflict = "内容已在别处更新。当前草稿仍保留，请刷新最新内容后重新提交。";
      }
      render();
      return { ok: false, message: errorMessage(error), error };
    }
  }

  function beginDialog({ title, content = null, actions = [], onClose = null }) {
    closeDialog(null);
    const dialog = h("dialog", { class: "drama-dialog", aria: { "aria-modal": "true" } });
    const close = () => {
      if (onClose) onClose();
      else closeDialog(null);
    };
    const head = h(
      "div",
      { class: "drama-dialog-head" },
      h("h3", { text: title }),
      button("关闭", close, "quiet"),
    );
    const body = h("div", { class: "drama-dialog-body" });
    if (content) body.append(content);
    const footer = h("div", { class: "drama-dialog-actions" });
    for (const action of actions) footer.append(action);
    dialog.append(head, body, footer);
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      close();
    });
    (doc.body || mountedRoot).append(dialog);
    dialog.showModal();
    state.dialog = { dialog };
    return { dialog, body, footer };
  }

  function closeDialog(value = null) {
    const entry = state.dialog;
    if (!entry) return;
    state.dialog = null;
    entry.resolve?.(value);
    if (entry.dialog.open) entry.dialog.close();
    entry.dialog.remove();
  }

  function confirmAction({ title, message, acceptLabel = "确认" }) {
    return new Promise((resolve) => {
      const { footer } = beginDialog({
        title,
        content: h("p", { class: "drama-confirm-text", text: message }),
      });
      const finish = (value) => {
        state.dialog = null;
        resolve(value);
      };
      footer.append(
        button("取消", () => {
          closeDialog(false);
        }),
        button(acceptLabel, () => {
          closeDialog(true);
        }, "danger"),
      );
      const entry = state.dialog;
      if (entry) entry.resolve = finish;
    });
  }

  function formField(field) {
    let input;
    if (field.type === "textarea")
      input = h("textarea", { rows: field.rows || 3, placeholder: field.placeholder || "" });
    else if (field.type === "select") {
      input = h("select");
      for (const [value, text] of field.options) {
        const option = h("option", { text });
        option.value = value;
        input.append(option);
      }
      input.value = field.defaultValue || field.options[0][0];
    } else
      input = h("input", {
        type: field.type || "text",
        placeholder: field.placeholder || "",
        maxLength: field.maxLength,
      });
    if (field.defaultValue !== undefined && field.type !== "select") input.value = field.defaultValue;
    const label = h("label", { class: "drama-field" }, h("span", { text: field.label }), input);
    return { label, input };
  }

  function openForm({ title, fields, submitLabel = "保存", onSubmit }) {
    const form = h("form", { class: "drama-form" });
    const controls = new Map();
    for (const field of fields) {
      const { label, input } = formField(field);
      controls.set(field.name, input);
      form.append(label);
    }
    const message = h("p", { class: "drama-form-message", role: "alert" });
    form.append(message);
    const cancel = button("取消", () => closeDialog(null), "quiet");
    const submit = h("button", { type: "submit", class: "drama-button primary", text: submitLabel });
    let pendingSubmit = false;
    const values = () => {
      const output = {};
      for (const field of fields)
        output[field.name] = String(controls.get(field.name).value || "").trim();
      return output;
    };
    const run = async () => {
      if (pendingSubmit) return;
      const input = values();
      const missing = fields.find((field) => field.required && !input[field.name]);
      if (missing) {
        message.textContent = `请填写${missing.label}`;
        return;
      }
      pendingSubmit = true;
      submit.disabled = true;
      cancel.disabled = true;
      message.textContent = "";
      try {
        const outcome = await onSubmit(input);
        if (outcome?.ok === false) message.textContent = outcome.message || "操作失败，请重试。";
        else closeDialog(true);
      } finally {
        pendingSubmit = false;
        if (state.dialog?.dialog === dialog) {
          submit.disabled = false;
          cancel.disabled = false;
        }
      }
    };
    submit.addEventListener("click", (event) => {
      event.preventDefault();
      void run();
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void run();
    });
    const { dialog } = beginDialog({ title, content: form, actions: [cancel, submit] });
    return { dialog, run };
  }

  function mediaNode(assetId, mediaType, large = false) {
    const info = state.assets.get(assetId);
    if (!info?.available || !info.downloadUrl)
      return h("div", {
        class: "drama-media missing",
        text: state.assets.size ? "预览暂不可用" : "正在签发预览…",
      });
    if (mediaType === "video")
      return h("video", {
        class: `drama-media${large ? " large" : ""}`,
        src: info.downloadUrl,
        controls: true,
        preload: "metadata",
      });
    return h("img", {
      class: `drama-media${large ? " large" : ""}`,
      src: info.downloadUrl,
      alt: info.filename || "漫剧素材",
      loading: "lazy",
    });
  }

  function openPreview(assetId, mediaType, title) {
    const info = state.assets.get(assetId);
    const name = info?.filename || title || "漫剧素材";
    const { body, footer } = beginDialog({
      title: `预览 · ${name}`,
      content: mediaNode(assetId, mediaType, true),
    });
    body.append(
      muted(
        info?.available
          ? `${Math.round((info.size || 0) / 1024)} KB · ${info.contentType || "未知类型"} · 预览地址短期有效`
          : "该素材暂时不可用。",
      ),
    );
    footer.append(
      button("重新签发预览", () => void refreshAssetsOnly(), "quiet"),
      button("下载原件", () => void downloadAsset(assetId, mediaType), "quiet"),
      button("保存到我的资产", () => void saveAsset(assetId, mediaType), "primary"),
    );
  }

  async function downloadAsset(assetId, mediaType) {
    if (!state.projectId) return;
    const context = state.contextKey;
    try {
      const ticket = await assets.resolve(dramaResultSource(state.projectId, assetId));
      if (!guardContext(context)) return;
      const url = safeMediaUrl(ticket.downloadUrl);
      const extension = (ticket.contentType || "").includes("video")
        ? ".mp4"
        : mediaType === "image"
          ? ".jpg"
          : "";
      const link = doc.createElement("a");
      link.href = url;
      link.download = ticket.filename || `drama-${assetId.slice(0, 8)}${extension}`;
      link.rel = "noopener";
      (doc.body || mountedRoot).append(link);
      link.click();
      link.remove();
      setNotice("已获取原件下载地址；链接过期后可再次下载。");
      render();
    } catch (error) {
      if (!guardContext(context)) return;
      setError(errorMessage(error));
      render();
    }
  }

  async function saveAsset(assetId) {
    if (!state.projectId) return;
    const outcome = await write({
      key: `save:${state.projectId}:${assetId}`,
      label: "保存到我的资产",
      call: (requestId) =>
        assets.save({
          requestId,
          sources: [dramaResultSource(state.projectId, assetId)],
        }),
      done: (result) => {
        setNotice(`已保存 ${result?.items?.length || 1} 份独立副本到我的资产。`);
      },
    });
    if (!outcome.ok && outcome.message) {
      if (isUnknown(outcome.error)) closeDialog(null);
      setError(outcome.message);
    }
    render();
  }

  function abortUpload() {
    const op = state.upload;
    if (!op) return;
    op.cancelled = true;
    op.controller.abort();
    state.upload = null;
  }
  function activeUpload(op, context) {
    return state.upload === op && !op.cancelled && guardContext(context);
  }
  function uploadName(file, mediaType) {
    const fallback = mediaType === "image" ? "image" : "video";
    let name =
      typeof file?.name === "string" ? file.name.split(/[\\/]/).pop() : "";
    name = name.replace(/[\u0000-\u001f\u007f]/g, "").trim();
    if (!name) name = fallback;
    const encoder = new TextEncoder();
    if (encoder.encode(name).length > 200) {
      let clipped = "";
      for (const character of name) {
        if (encoder.encode(clipped + character).length > 200) break;
        clipped += character;
      }
      name = clipped || fallback;
    }
    return name;
  }
  function normalizedFileType(file) {
    return String(file?.type || "")
      .split(";")[0]
      .trim()
      .toLowerCase();
  }
  function localFileProblem(file, mediaType) {
    if (!file || typeof file !== "object") return "请选择文件。";
    if (!Number.isSafeInteger(file.size) || file.size < 1)
      return "请选择非空文件。";
    if (file.size > MAX_ASSET_UPLOAD_BYTES) return "文件不能超过 1 GiB。";
    const contentType = normalizedFileType(file);
    if (
      !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(contentType) ||
      !contentType.startsWith(`${mediaType}/`)
    )
      return mediaType === "image" ? "请选择图片文件。" : "请选择视频文件。";
    return null;
  }
  function uploadErrorText(error) {
    if (!error) return "请重试。";
    if (error.status === 401) return "登录已失效，请重新登录。";
    if (!error.status) return "网络中断，请检查网络后重试。";
    if (error.code === "UPLOAD_TARGET_DENIED")
      return "上传地址无效，请重新选择文件。";
    if (error.status === 413 || error.code === "BODY_TOO_LARGE") return "文件过大。";
    if (error.status === 403) return "上传授权已过期，请重新选择文件。";
    if (
      error.code === "ASSET_UPLOAD_NOT_FOUND" ||
      error.code === "ASSET_EXPIRED"
    )
      return "上传会话已失效，请重新选择文件。";
    if (error.code === "ASSET_SIZE_MISMATCH")
      return "文件大小校验未通过，请重新选择文件。";
    if (error.code === "ASSET_UPLOAD_SCOPE_REQUIRED")
      return "该文件不能用于此上传。";
    if (error.code === "MEDIA_TYPE_MISMATCH")
      return "文件类型与候选位置不匹配。";
    if (error.code === "REQUEST_CONFLICT")
      return "候选登记请求冲突，请刷新后核对。";
    if (error.code === "ASSET_NOT_READY")
      return "文件尚未就绪，请刷新后重试。";
    if (error.status >= 500) return "服务暂时不可用，请稍后重试。";
    return "请检查文件后重试。";
  }
  function chooseLocalFile({ accept, target, mediaType }) {
    if (typeof chooseFile === "function")
      return chooseFile({ accept, target, mediaType });
    return new Promise((resolve) => {
      const input = doc.createElement("input");
      input.type = "file";
      input.accept = accept;
      input.hidden = true;
      let finished = false;
      const finish = (value) => {
        if (finished) return;
        finished = true;
        input.remove();
        resolve(value);
      };
      input.addEventListener("change", () => finish(input.files?.[0] || null));
      input.addEventListener("cancel", () => finish(null));
      (doc.body || mountedRoot).append(input);
      input.click();
    });
  }
  function setUploadStage(op, stage, message) {
    op.stage = stage;
    const labels = {
      init: "正在准备上传…",
      bytes: "正在上传文件…",
      confirm: "正在确认文件…",
      candidate: "正在添加候选…",
    };
    if (op.status) op.status.textContent = message || labels[stage] || "";
    if (op.retryButton) {
      op.retryButton.hidden = !["confirm-unknown", "candidate-unknown"].includes(
        stage,
      );
      op.retryButton.textContent =
        stage === "candidate-unknown" ? "重试登记" : "重试确认";
    }
    if (op.cancelButton)
      op.cancelButton.textContent = ["error", "init-unknown"].includes(stage)
        ? "关闭"
        : stage.endsWith("unknown")
          ? "关闭"
          : "取消上传";
  }
  function openUploadDialog(op) {
    const name = h("p", {
      class: "drama-upload-name",
      text: op.file.name || "本地文件",
    });
    const status = h("p", {
      class: "drama-upload-status",
      role: "status",
      aria: { "aria-live": "polite" },
    });
    const cancel = button("取消上传", () => cancelUpload(op), "quiet");
    const retry = button("重试", () => void retryUpload(op), "primary");
    retry.hidden = true;
    const { footer } = beginDialog({
      title: "上传本地文件",
      onClose: () => cancelUpload(op),
      content: h(
        "div",
        { class: "drama-upload" },
        name,
        status,
        muted("上传完成后会添加为当前候选，不会自动保存到我的资产或生成历史。"),
      ),
    });
    footer.append(cancel, retry);
    op.status = status;
    op.cancelButton = cancel;
    op.retryButton = retry;
    setUploadStage(op, "init");
  }
  function cancelUpload(op) {
    if (state.upload !== op) return;
    const stage = op.stage;
    state.upload = null;
    op.cancelled = true;
    op.controller.abort();
    closeDialog(null);
    if (
      ["confirm", "candidate", "confirm-unknown", "candidate-unknown"].includes(
        stage,
      )
    )
      setNotice("已取消；若原操作已经提交，请刷新后核对结果。");
    else setNotice(["error", "init-unknown"].includes(stage) ? "已关闭本次上传。" : "已取消上传。");
    render();
  }
  function handleUploadError(op, error, context) {
    if (!activeUpload(op, context) || error?.name === "AbortError") return;
    const unknown = isUnknown(error);
    if (op.stage === "init" && unknown) {
      setUploadStage(
        op,
        "init-unknown",
        "上传初始化结果未知，本次没有继续上传。请关闭后重新选择文件并核对。",
      );
      return;
    }
    if (op.stage === "confirm" && unknown) {
      setUploadStage(
        op,
        "confirm-unknown",
        "文件确认结果未知，已保留原操作。可重试确认，或关闭后刷新核对。",
      );
      return;
    }
    if (op.stage === "candidate" && unknown) {
      setUploadStage(
        op,
        "candidate-unknown",
        "候选登记结果未知，已保留原操作。可重试登记，或关闭后刷新核对。",
      );
      return;
    }
    const prefix =
      op.stage === "init"
        ? "上传未能开始。"
        : op.stage === "bytes"
          ? "文件上传未完成。"
          : op.stage === "confirm"
            ? "文件确认失败。"
            : "候选登记失败。";
    setUploadStage(op, "error", prefix + uploadErrorText(error));
  }
  async function confirmUpload(op, context) {
    setUploadStage(op, "confirm");
    try {
      const completed = await api.completeUpload(op.assetId, {
        signal: op.controller.signal,
      });
      if (!activeUpload(op, context)) return;
      if (completed?.assetId) op.assetId = completed.assetId;
      await registerCandidate(op, context);
    } catch (error) {
      if (activeUpload(op, context)) handleUploadError(op, error, context);
    }
  }
  async function registerCandidate(op, context) {
    setUploadStage(op, "candidate");
    if (!op.candidateRequestId) op.candidateRequestId = newRequestId();
    const source = { kind: "direct_upload", assetId: op.assetId };
    try {
      if (op.target.kind === "subject")
        await api.addSubjectCandidate(op.target.subject.subjectId, {
          requestId: op.candidateRequestId,
          source,
        });
      else
        await api.addShotCandidate(op.target.shot.shotId, {
          requestId: op.candidateRequestId,
          source,
          mediaType: op.mediaType,
        });
      if (!activeUpload(op, context)) return;
      state.upload = null;
      closeDialog(true);
      setNotice("已上传并添加为当前候选。");
      render();
      await reloadCurrent();
    } catch (error) {
      if (activeUpload(op, context)) handleUploadError(op, error, context);
    }
  }
  async function runUpload(op, context) {
    try {
      setUploadStage(op, "init");
      const init = await api.upload(
        {
          filename: uploadName(op.file, op.mediaType),
          contentType: op.contentType,
          size: op.file.size,
        },
        { signal: op.controller.signal },
      );
      if (!activeUpload(op, context)) return;
      if (!init?.assetId || typeof init.uploadUrl !== "string")
        throw new Error("上传回执不完整");
      op.assetId = init.assetId;
      setUploadStage(op, "bytes");
      await uploadBytes({
        uploadUrl: init.uploadUrl,
        uploadHeaders: init.uploadHeaders || {},
        file: op.file,
        signal: op.controller.signal,
        ownPort: globalThis.location?.port ?? null,
      });
      if (!activeUpload(op, context)) return;
      await confirmUpload(op, context);
    } catch (error) {
      if (activeUpload(op, context)) handleUploadError(op, error, context);
    }
  }
  async function retryUpload(op) {
    if (state.upload !== op || op.retrying) return;
    const context = op.context;
    op.retrying = true;
    if (op.retryButton) op.retryButton.disabled = true;
    try {
      if (op.stage === "confirm-unknown") await confirmUpload(op, context);
      else if (op.stage === "candidate-unknown") await registerCandidate(op, context);
    } finally {
      op.retrying = false;
      if (state.upload === op && op.retryButton) op.retryButton.disabled = false;
    }
  }
  async function startLocalUpload(target, mediaType) {
    if (!state.active || !state.userId) return;
    if (state.busy || state.upload) {
      setNotice("请先完成当前操作。");
      render();
      return;
    }
    const context = state.contextKey;
    let file;
    try {
      file = await chooseLocalFile({
        accept: mediaType === "image" ? "image/*" : "video/*",
        target,
        mediaType,
      });
    } catch {
      if (guardContext(context)) {
        setError("无法选择本地文件，请重试。");
        render();
      }
      return;
    }
    if (!file || !guardContext(context) || state.upload) return;
    const problem = localFileProblem(file, mediaType);
    if (problem) {
      setError(problem);
      render();
      return;
    }
    const op = {
      target,
      mediaType,
      file,
      contentType: normalizedFileType(file),
      controller: new AbortController(),
      stage: "init",
      assetId: null,
      candidateRequestId: null,
      cancelled: false,
      context,
      status: null,
      cancelButton: null,
      retryButton: null,
    };
    state.upload = op;
    openUploadDialog(op);
    await runUpload(op, context);
  }

  async function chooseMedia({ title, mediaType }) {
    if (!state.active) return null;
    if (state.busy) {
      setNotice("当前操作完成后才能选择素材。");
      render();
      return null;
    }
    const context = state.contextKey;
    let selected;
    try {
      selected = await pickerFor().open({
        title,
        mediaTypes: [mediaType],
        max: 1,
      });
    } catch (error) {
      if (guardContext(context)) {
        setError(errorMessage(error));
        render();
      }
      return null;
    }
    if (!selected?.length || !guardContext(context)) return null;
    const item = selected[0];
    if (!item?.assetId || !validSource(item.source)) {
      setError("本流程只接受生成历史或我的资产中的素材，请重新选择。");
      render();
      return null;
    }
    return item;
  }

  async function addSubjectCandidate(subject) {
    const item = await chooseMedia({
      title: `选择「${subject.name}」候选图`,
      mediaType: "image",
    });
    if (!item) return;
    const outcome = await write({
      key: `subject-candidate:${subject.subjectId}:${JSON.stringify(item.source)}`,
      label: "添加主体候选",
      call: (requestId) =>
        api.addSubjectCandidate(subject.subjectId, {
          requestId,
          source: item.source,
        }),
      done: async () => {
        setNotice(`已添加「${subject.name}」候选图，来源为${sourceKindLabel(item.source)}。`);
        await reloadCurrent();
      },
    });
    if (!outcome.ok && outcome.message) setError(outcome.message);
    render();
  }

  function addShotCandidate(shot, mediaType) {
    return (async () => {
      const item = await chooseMedia({
        title: `选择镜头 ${shot.ordinal + 1} 的${mediaType === "image" ? "图片" : "视频"}候选`,
        mediaType,
      });
      if (!item) return;
      const outcome = await write({
        key: `shot-candidate:${shot.shotId}:${mediaType}:${JSON.stringify(item.source)}`,
        label: "添加镜头候选",
        call: (requestId) =>
          api.addShotCandidate(shot.shotId, {
            requestId,
            source: item.source,
            mediaType,
          }),
        done: async () => {
          setNotice(`已添加镜头 ${shot.ordinal + 1} 的${mediaType === "image" ? "图片" : "视频"}候选。`);
          await reloadCurrent();
        },
      });
      if (!outcome.ok && outcome.message) setError(outcome.message);
      render();
    })();
  }

  function setSubjectPrimary(subject, candidate) {
    return (async () => {
      const outcome = await write({
        key: `subject-primary:${subject.subjectId}:${candidate.candidateId}:${subject.revision}`,
        label: "设置主体定稿",
        call: () =>
          api.setSubjectPrimary(subject.subjectId, {
            candidateId: candidate.candidateId,
            baseRevision: subject.revision,
          }),
        done: async () => {
          setNotice(`已将「${subject.name}」设为当前定稿。`);
          await reloadCurrent();
        },
      });
      if (!outcome.ok && outcome.message) setError(outcome.message);
      render();
    })();
  }

  function clearSubjectPrimary(subject) {
    return (async () => {
      const outcome = await write({
        key: `subject-primary-clear:${subject.subjectId}:${subject.revision}`,
        label: "清除主体定稿",
        call: () =>
          api.cancelSubjectPrimary(subject.subjectId, {
            baseRevision: subject.revision,
          }),
        done: async () => {
          setNotice(`已清除「${subject.name}」的定稿位，候选与资产原件保留。`);
          await reloadCurrent();
        },
      });
      if (!outcome.ok && outcome.message) setError(outcome.message);
      render();
    })();
  }

  function removeSubjectCandidate(subject, candidate) {
    return (async () => {
      const accepted = await confirmAction({
        title: "移除主体候选",
        message: `从「${subject.name}」移除这张候选图？只释放漫剧引用，生成历史与我的资产副本保留。`,
        acceptLabel: "移除候选",
      });
      if (!accepted) return;
      const outcome = await write({
        key: `subject-candidate-remove:${subject.subjectId}:${candidate.candidateId}`,
        label: "移除主体候选",
        call: (requestId) =>
          api.deleteSubjectCandidate(subject.subjectId, candidate.candidateId, { requestId }),
        done: async () => {
          setNotice("已从漫剧移除该候选；资产原件保留。");
          await reloadCurrent();
        },
      });
      if (!outcome.ok && outcome.message) setError(outcome.message);
      render();
    })();
  }

  function setShotFinal(shot, candidate) {
    return (async () => {
      const outcome = await write({
        key: `shot-final:${shot.shotId}:${candidate.candidateId}:${shot.revision}`,
        label: "设置镜头定稿",
        call: () =>
          api.setShotFinal(shot.shotId, {
            candidateId: candidate.candidateId,
            baseRevision: shot.revision,
          }),
        done: async () => {
          setNotice(`镜头 ${shot.ordinal + 1} 已使用所选${candidate.mediaType === "video" ? "视频" : "图片"}定稿。`);
          await reloadCurrent();
        },
      });
      if (!outcome.ok && outcome.message) setError(outcome.message);
      render();
    })();
  }

  function clearShotFinal(shot, mediaType) {
    return (async () => {
      const outcome = await write({
        key: `shot-final-clear:${shot.shotId}:${mediaType}:${shot.revision}`,
        label: "清除镜头定稿",
        call: () =>
          api.cancelShotFinal(shot.shotId, {
            baseRevision: shot.revision,
            mediaType,
          }),
        done: async () => {
          setNotice(`已清除镜头 ${shot.ordinal + 1} 的${mediaType === "image" ? "图片" : "视频"}定稿位。`);
          await reloadCurrent();
        },
      });
      if (!outcome.ok && outcome.message) setError(outcome.message);
      render();
    })();
  }

  function removeShotCandidate(shot, candidate) {
    return (async () => {
      const accepted = await confirmAction({
        title: "移除镜头候选",
        message: `从镜头 ${shot.ordinal + 1} 移除该${candidate.mediaType === "video" ? "视频" : "图片"}候选？资产原件保留。`,
        acceptLabel: "移除候选",
      });
      if (!accepted) return;
      const outcome = await write({
        key: `shot-candidate-remove:${shot.shotId}:${candidate.candidateId}`,
        label: "移除镜头候选",
        call: (requestId) =>
          api.deleteShotCandidate(shot.shotId, candidate.candidateId, { requestId }),
        done: async () => {
          setNotice("已从镜头移除该候选；资产原件保留。");
          await reloadCurrent();
        },
      });
      if (!outcome.ok && outcome.message) setError(outcome.message);
      render();
    })();
  }

  function deleteShot(shot) {
    return (async () => {
      const accepted = await confirmAction({
        title: "删除镜头",
        message: `删除镜头 ${shot.ordinal + 1}？只移除漫剧镜头与其候选引用，素材原件和生成历史保留。`,
        acceptLabel: "删除镜头",
      });
      if (!accepted) return;
      const outcome = await write({
        key: `shot-delete:${shot.shotId}`,
        label: "删除镜头",
        call: (requestId) => api.deleteShot(shot.shotId, { requestId }),
        done: async () => {
          setNotice("镜头已删除，素材原件保留。");
          await reloadCurrent();
        },
      });
      if (!outcome.ok && outcome.message) setError(outcome.message);
      render();
    })();
  }

  function archiveProject() {
    return (async () => {
      if (!state.project) return;
      const project = state.project;
      const accepted = await confirmAction({
        title: "归档漫剧项目",
        message: `归档「${project.name}」？项目退出活动列表并停止新写入，项目内有效媒体引用与已存数据保留。`,
        acceptLabel: "归档项目",
      });
      if (!accepted) return;
      const outcome = await write({
        key: `project-archive:${project.projectId}`,
        label: "归档项目",
        call: (requestId) => api.archiveProject(project.projectId, { requestId }),
        done: async () => {
          setNotice(`已归档「${project.name}」；引用与数据保留。`);
          state.projectId = null;
          clearProject();
          await loadProjects();
        },
      });
      if (!outcome.ok && outcome.message) setError(outcome.message);
      render();
    })();
  }

  function createProjectForm() {
    openForm({
      title: "新建漫剧项目",
      fields: [{ name: "name", label: "项目名称", required: true, maxLength: 150 }],
      submitLabel: "创建项目",
      onSubmit: async ({ name }) => {
        const outcome = await write({
          key: `project-create:${name}`,
          label: "创建项目",
          call: (requestId) => api.createProject({ requestId, name }),
          done: async (project) => {
            setNotice(`已创建项目「${project.name}」。`);
            state.projectId = project.projectId;
            await loadProjects();
          },
        });
        return outcome.ok ? { ok: true } : { ok: false, message: outcome.message };
      },
    });
  }

  function createEpisodeForm() {
    if (!state.projectId) return;
    openForm({
      title: "新建分集",
      fields: [
        { name: "title", label: "分集标题", placeholder: "可留空" },
        { name: "number", label: "分集编号", type: "number", placeholder: "留空自动顺延" },
        { name: "summary", label: "分集梗概", type: "textarea" },
      ],
      submitLabel: "创建分集",
      onSubmit: async ({ title, number, summary }) => {
        const numeric = number ? Number(number) : undefined;
        if (number && (!Number.isSafeInteger(numeric) || numeric < 1))
          return { ok: false, message: "分集编号必须是正整数。" };
        const key = `episode-create:${title}:${number}:${summary}`;
        const outcome = await write({
          key,
          label: "创建分集",
          call: (requestId) =>
            api.createEpisode(state.projectId, {
              requestId,
              ...(title ? { title } : {}),
              ...(number ? { number: numeric } : {}),
              ...(summary ? { summary } : {}),
            }),
          done: async (episode) => {
            setNotice(`已创建第 ${episode.number} 集。`);
            state.episodeId = episode.episodeId;
            await reloadCurrent();
          },
        });
        return outcome.ok ? { ok: true } : { ok: false, message: outcome.message };
      },
    });
  }

  function createSubjectForm() {
    if (!state.projectId) return;
    openForm({
      title: "新建主体",
      fields: [
        {
          name: "type",
          label: "主体类型",
          type: "select",
          options: Object.entries(SUBJECT_TYPES),
        },
        { name: "name", label: "主体名称", required: true, maxLength: 150 },
        { name: "description", label: "描述", type: "textarea" },
      ],
      submitLabel: "创建主体",
      onSubmit: async ({ type, name, description }) => {
        const outcome = await write({
          key: `subject-create:${state.projectId}:${state.episodeId || ""}:${type}:${name}:${description}`,
          label: "创建主体",
          call: (requestId) =>
            api.createSubject(state.projectId, {
              requestId,
              type,
              name,
              ...(description ? { description } : {}),
              ...(state.episodeId ? { episodeIds: [state.episodeId] } : {}),
            }),
          done: async () => {
            setNotice(`已创建${SUBJECT_TYPES[type]}「${name}」。`);
            await reloadCurrent();
          },
        });
        return outcome.ok ? { ok: true } : { ok: false, message: outcome.message };
      },
    });
  }

  function shotFields(shot = null) {
    return CONTENT_FIELDS.map(([name, label, type]) => ({
      name,
      label,
      type,
      defaultValue: shot?.content?.[name] ?? "",
      placeholder: name === "heading" ? "至少填写一项镜头内容" : "",
    }));
  }

  function createShotForm() {
    if (!state.episodeId) return;
    openForm({
      title: "新建镜头",
      fields: shotFields(),
      submitLabel: "创建镜头",
      onSubmit: async (values) => {
        const content = {};
        for (const [name] of CONTENT_FIELDS)
          if (values[name]) content[name] = values[name];
        if (!Object.keys(content).length)
          return { ok: false, message: "请至少填写一项镜头内容。" };
        const outcome = await write({
          key: `shot-create:${state.episodeId}:${JSON.stringify(content)}`,
          label: "创建镜头",
          call: (requestId) =>
            api.createShot(state.episodeId, { requestId, content }),
          done: async () => {
            setNotice("已创建镜头。");
            await reloadCurrent();
          },
        });
        return outcome.ok ? { ok: true } : { ok: false, message: outcome.message };
      },
    });
  }

  function editShotForm(shot) {
    openForm({
      title: `编辑镜头 ${shot.ordinal + 1}`,
      fields: shotFields(shot),
      submitLabel: "保存镜头",
      onSubmit: async (values) => {
        const latest =
          state.storyboard?.items?.find((item) => item.shotId === shot.shotId) || null;
        if (!latest)
          return { ok: false, message: "镜头已在别处删除，请关闭表单并刷新。" };
        const content = {};
        for (const [name] of CONTENT_FIELDS)
          if (values[name]) content[name] = values[name];
        if (!Object.keys(content).length)
          return { ok: false, message: "请至少填写一项镜头内容。" };
        const outcome = await write({
          key: `shot-edit:${latest.shotId}:${latest.revision}`,
          label: "保存镜头",
          call: () =>
            api.patchShot(latest.shotId, {
              baseRevision: latest.revision,
              content,
            }),
          done: async () => {
            setNotice("镜头内容已保存。");
            await reloadCurrent();
          },
        });
        return outcome.ok ? { ok: true } : { ok: false, message: outcome.message };
      },
    });
  }

  function renderProjects() {
    if (!ui) return;
    const list = h("div", { class: "drama-project-list" });
    if (!state.projects.length && !state.loading)
      list.append(muted(state.userId ? "还没有漫剧项目。" : "登录后查看漫剧项目。"));
    for (const project of state.projects) {
      const selected = project.projectId === state.projectId;
      const item = h("button", {
        type: "button",
        class: `drama-project${selected ? " selected" : ""}`,
        onclick: () => {
          if (state.projectId !== project.projectId) void selectProject(project.projectId);
        },
      });
      item.append(
        h("strong", { text: project.name }),
        h("span", {
          class: "drama-project-meta",
          text: [project.aspectRatio, project.creationMode === "narration" ? "旁白" : project.creationMode === "dialogue" ? "对白" : null]
            .filter(Boolean)
            .join(" · ") || "漫剧项目",
        }),
      );
      list.append(item);
    }
    ui.projects.replaceChildren(
      h(
        "div",
        { class: "drama-panel-head" },
        h("div", {}, h("h3", { text: "我的漫剧" }), muted(`${state.projects.length} 个活动项目`)),
        button("新建项目", createProjectForm, "primary"),
      ),
      list,
    );
  }

  function episodeBar() {
    const bar = h("div", { class: "drama-episodes" });
    for (const episode of state.episodes) {
      const active = episode.episodeId === state.episodeId;
      const tab = h("button", {
        type: "button",
        class: `drama-episode${active ? " selected" : ""}`,
        aria: { "aria-selected": String(active) },
        onclick: () => {
          if (state.episodeId !== episode.episodeId) void selectEpisode(episode.episodeId);
        },
      });
      tab.append(
        h("strong", { text: `第 ${episode.number} 集` }),
        h("span", { text: episode.title || "未命名" }),
        h("small", { text: EPISODE_STATUS[episode.status] || episode.status }),
      );
      bar.append(tab);
    }
    bar.append(button("+ 新建分集", createEpisodeForm, "quiet"));
    return bar;
  }

  function subjectCard(subject) {
    const summary = state.overview?.assets?.subjects?.find(
      (item) => item.subjectId === subject.subjectId,
    );
    const candidates = summary?.candidates ?? [];
    const primaryCandidateId = subject.primaryCandidateId || summary?.primary?.candidateId || null;
    const card = h("article", { class: "drama-card drama-subject" });
    const head = h(
      "div",
      { class: "drama-card-head" },
      h(
        "div",
        {},
        h("strong", { text: subject.name }),
        h("span", { class: "drama-chip", text: SUBJECT_TYPES[subject.type] || subject.type }),
      ),
      h(
        "div",
        { class: "drama-card-actions" },
        button("添加候选图", () => void addSubjectCandidate(subject), "quiet"),
        button(
          "上传图片",
          () => void startLocalUpload({ kind: "subject", subject }, "image"),
          "quiet",
        ),
      ),
    );
    card.append(head);
    if (subject.description) card.append(muted(subject.description));
    const primary = primaryCandidateId
      ? candidates.find((candidate) => candidate.candidateId === primaryCandidateId)
      : null;
    if (primary) {
      const primaryBox = h("div", { class: "drama-primary" });
      primaryBox.append(
        mediaNode(primary.assetId, "image"),
        h(
          "div",
          { class: "drama-primary-meta" },
          h("span", { class: "drama-chip final", text: "当前定稿" }),
          muted(sourceKindLabel(primary.source)),
          button("清除定稿", () => void clearSubjectPrimary(subject), "quiet small"),
        ),
      );
      card.append(primaryBox);
    } else card.append(muted("尚未定稿。"));

    const gallery = h("div", { class: "drama-gallery" });
    for (const candidate of candidates) {
      const final = candidate.candidateId === primaryCandidateId;
      const tile = h("div", { class: `drama-tile${final ? " final" : ""}` });
      tile.append(
        mediaNode(candidate.assetId, "image"),
        h(
          "div",
          { class: "drama-tile-meta" },
          h("span", { text: final ? "定稿" : sourceKindLabel(candidate.source) }),
          h(
            "div",
            { class: "drama-tile-actions" },
            final ? null : button("设为定稿", () => void setSubjectPrimary(subject, candidate), "small"),
            button("预览", () => openPreview(candidate.assetId, "image", subject.name), "quiet small"),
            button("移除", () => void removeSubjectCandidate(subject, candidate), "danger small"),
          ),
        ),
      );
      gallery.append(tile);
    }
    if (candidates.length) card.append(gallery);
    return card;
  }

  function shotContent(shot) {
    const content = shot.content || {};
    return [
      content.heading,
      content.description,
      content.dialogue ? `对白：${content.dialogue}` : null,
      content.camera ? `机位：${content.camera}` : null,
      content.shotSize,
    ]
      .filter(Boolean)
      .join(" · ");
  }

  function candidateSection(shot, mediaType) {
    const candidates = (shot.candidates || []).filter(
      (candidate) => candidate.mediaType === mediaType,
    );
    const finalId =
      mediaType === "image" ? shot.primaryImageCandidateId : shot.primaryVideoCandidateId;
    const section = h("div", { class: "drama-candidates" });
    section.append(
      h(
        "div",
        { class: "drama-candidates-head" },
        h("strong", { text: mediaType === "image" ? "图片候选" : "视频候选" }),
        h(
          "div",
          { class: "drama-card-actions" },
          button(
            `+ 添加${mediaType === "image" ? "图片" : "视频"}`,
            () => void addShotCandidate(shot, mediaType),
            "quiet small",
          ),
          button(
            `上传${mediaType === "image" ? "图片" : "视频"}`,
            () => void startLocalUpload({ kind: "shot", shot }, mediaType),
            "quiet small",
          ),
        ),
      ),
    );
    if (!candidates.length) section.append(muted("暂无候选。"));
    const row = h("div", { class: "drama-gallery" });
    for (const candidate of candidates) {
      const final = candidate.candidateId === finalId;
      const tile = h("div", { class: `drama-tile${final ? " final" : ""}` });
      tile.append(
        mediaNode(candidate.assetId, mediaType),
        h(
          "div",
          { class: "drama-tile-meta" },
          h("span", { text: final ? "定稿" : sourceKindLabel(candidate.source) }),
          h(
            "div",
            { class: "drama-tile-actions" },
            final
              ? button(
                  "清除定稿",
                  () => void clearShotFinal(shot, mediaType),
                  "quiet small",
                )
              : button("设为定稿", () => void setShotFinal(shot, candidate), "small"),
            button(
              "预览",
              () => openPreview(candidate.assetId, mediaType, `镜头 ${shot.ordinal + 1}`),
              "quiet small",
            ),
            button(
              "移除",
              () => void removeShotCandidate(shot, candidate),
              "danger small",
            ),
          ),
        ),
      );
      row.append(tile);
    }
    if (candidates.length) section.append(row);
    return section;
  }

  function shotCard(shot) {
    const card = h("article", { class: "drama-card drama-shot" });
    card.append(
      h(
        "div",
        { class: "drama-card-head" },
        h(
          "div",
          {},
          h("span", { class: "drama-chip", text: `镜头 ${shot.ordinal + 1}` }),
          h("strong", { text: shot.content?.heading || "未命名镜头" }),
        ),
        h(
          "div",
          { class: "drama-card-actions" },
          button("编辑", () => editShotForm(shot), "quiet small"),
          button("删除", () => void deleteShot(shot), "danger small"),
        ),
      ),
    );
    const summary = shotContent(shot);
    if (summary) card.append(h("p", { class: "drama-shot-text", text: summary }));
    card.append(
      h("div", { class: "drama-shot-media" }, candidateSection(shot, "image"), candidateSection(shot, "video")),
    );
    return card;
  }

  function renderMain() {
    if (!ui) return;
    if (!state.userId) {
      ui.main.replaceChildren(
        h(
          "section",
          { class: "drama-empty" },
          h("h3", { text: "登录后使用漫剧资产工作台" }),
          muted("手工项目、分集、主体和镜头；媒体候选复用统一资产库。"),
        ),
      );
      return;
    }
    if (state.loading) {
      ui.main.replaceChildren(
        h("section", { class: "drama-empty" }, h("h3", { text: "正在读取漫剧项目…" })),
      );
      return;
    }
    if (!state.project) {
      ui.main.replaceChildren(
        h(
          "section",
          { class: "drama-empty" },
          h("h3", { text: state.projects.length ? "选择一个漫剧项目" : "创建第一个漫剧项目" }),
          muted("本批次只支持手工录入，不包含 AI 生成或封面。"),
          button("新建项目", createProjectForm, "primary"),
        ),
      );
      return;
    }
    const project = state.project;
    const head = h(
      "header",
      { class: "drama-project-head" },
      h(
        "div",
        {},
        h("span", { class: "drama-eyebrow", text: "漫剧项目" }),
        h("h2", { text: project.name }),
        h("p", {
          class: "muted small",
          text: [
            project.aspectRatio || null,
            project.creationMode === "narration" ? "旁白" : project.creationMode === "dialogue" ? "对白" : null,
            `${state.episodes.length} 集`,
            `${state.subjects.length} 个主体`,
          ]
            .filter(Boolean)
            .join(" · "),
        }),
      ),
      h("div", { class: "drama-heading-actions" }, button("归档项目", () => void archiveProject(), "danger quiet")),
    );
    const body = h("div", { class: "drama-project-body" });
    body.append(
      h(
        "section",
        { class: "drama-section" },
        h(
          "div",
          { class: "drama-section-head" },
          h("div", {}, h("h3", { text: "分集" }), muted("分集创建后可直接录入分镜。")),
        ),
        episodeBar(),
        state.episodes.length ? null : muted("还没有分集，先创建第 1 集。"),
      ),
    );

    const subjects = h(
      "section",
      { class: "drama-section" },
      h(
        "div",
        { class: "drama-section-head" },
        h(
          "div",
          {},
          h("h3", { text: "主体" }),
          muted("角色、场景、道具；候选图来自生成历史或我的资产。"),
        ),
        button("新建主体", createSubjectForm, "quiet"),
      ),
    );
    if (state.subjects.length) {
      const grid = h("div", { class: "drama-grid" });
      for (const subject of state.subjects) grid.append(subjectCard(subject));
      subjects.append(grid);
    } else subjects.append(muted("暂无主体。"));

    const shots = h(
      "section",
      { class: "drama-section" },
      h(
        "div",
        { class: "drama-section-head" },
        h(
          "div",
          {},
          h("h3", { text: "分镜" }),
          muted(
            state.episodeId
              ? "手工镜头、图片/视频候选与定稿；预览地址短期有效。"
              : "先创建或选择一集。",
          ),
        ),
        state.episodeId ? button("新建镜头", createShotForm, "primary") : null,
      ),
    );
    if (!state.episodeId) shots.append(muted("请先创建分集。"));
    else if (!state.storyboard) shots.append(muted("正在读取分镜…"));
    else if (!state.storyboard.items?.length) shots.append(muted("本集还没有镜头。"));
    else {
      const list = h("div", { class: "drama-shots" });
      for (const shot of state.storyboard.items) list.append(shotCard(shot));
      shots.append(list);
    }

    body.append(subjects, shots);
    ui.main.replaceChildren(head, body);
  }

  function renderNotice() {
    if (!ui) return;
    const nodes = [];
    if (state.busy) nodes.push(h("p", { class: "drama-busy", text: `${state.busyLabel}…` }));
    if (state.conflict) {
      nodes.push(
        h(
          "div",
          { class: "drama-alert warn" },
          h("span", { text: state.conflict }),
          button(
            "刷新最新内容",
            () => {
              state.conflict = "";
              void reloadCurrent();
            },
            "quiet small",
          ),
        ),
      );
    }
    if (state.error) nodes.push(h("div", { class: "drama-alert error", text: state.error }));
    else if (state.notice) nodes.push(h("div", { class: "drama-alert ok", text: state.notice }));
    ui.notice.replaceChildren(...nodes);
    if (ui.refresh) ui.refresh.disabled = state.loading || state.busy;
  }

  function renderPending() {
    if (!ui) return;
    if (!state.pending.size) {
      ui.pending.replaceChildren();
      return;
    }
    const box = h("div", { class: "drama-pending", role: "alert" });
    for (const [key, entry] of state.pending) {
      box.append(
        h("span", { text: `${entry.label}结果未知；保留原请求身份，确认后可重试。` }),
        button("重试原请求", () => void entry.retry(), "small"),
      );
    }
    ui.pending.replaceChildren(box);
  }

  function render() {
    if (!state.mounted || !ui) return;
    renderNotice();
    renderPending();
    renderProjects();
    renderMain();
  }

  async function resolveAssets(run, projectId) {
    const ids = new Set();
    const overview = state.overview;
    for (const subject of overview?.assets?.subjects || []) {
      if (subject.primary?.assetId) ids.add(subject.primary.assetId);
      for (const candidate of subject.candidates || [])
        if (candidate.assetId) ids.add(candidate.assetId);
    }
    for (const storyboard of overview?.assets?.storyboards || [])
      for (const shot of storyboard.shots || []) {
        if (shot.image?.assetId) ids.add(shot.image.assetId);
        if (shot.video?.assetId) ids.add(shot.video.assetId);
      }
    for (const shot of state.storyboard?.items || [])
      for (const candidate of shot.candidates || [])
        if (candidate.assetId) ids.add(candidate.assetId);
    const list = [...ids];
    if (!list.length) {
      state.assets.clear();
      return;
    }
    try {
      const map = new Map();
      for (let index = 0; index < list.length; index += 64) {
        const page = await api.resolveProjectAssets(
          projectId,
          list.slice(index, index + 64),
          { signal: run.signal },
        );
        if (!live(run)) return;
        for (const item of page.items || []) {
          if (item.available) {
            let downloadUrl = null;
            try {
              downloadUrl = safeMediaUrl(item.downloadUrl);
            } catch {
              downloadUrl = null;
            }
            map.set(item.assetId, {
              available: !!downloadUrl,
              filename: item.filename,
              contentType: item.contentType,
              size: item.size,
              downloadUrl,
            });
          } else map.set(item.assetId, { available: false });
        }
      }
      if (!live(run)) return;
      state.assets.clear();
      for (const [id, info] of map) state.assets.set(id, info);
    } catch (error) {
      if (!live(run)) return;
      state.assets.clear();
      setError(`预览地址签发失败：${errorMessage(error)}`);
    }
  }

  async function loadStoryboard(run) {
    if (!state.episodeId) {
      state.storyboard = null;
      state.assets.clear();
      await resolveAssets(run, state.projectId);
      if (live(run)) render();
      return;
    }
    try {
      const board = await api.storyboard(
        state.episodeId,
        { limit: 100 },
        { signal: run.signal },
      );
      if (!live(run)) return;
      state.storyboard = board;
      await resolveAssets(run, state.projectId);
      if (!live(run)) return;
      render();
    } catch (error) {
      if (!live(run)) return;
      state.storyboard = null;
      setError(`分镜读取失败：${errorMessage(error)}`);
      render();
    }
  }

  async function selectEpisode(episodeId, existingRun = null) {
    state.episodeId = episodeId;
    state.storyboard = null;
    const run = existingRun || beginRun();
    render();
    await loadStoryboard(run);
  }

  async function selectProject(projectId, { force = false } = {}) {
    if (!state.active || !state.userId) return;
    if (!force && state.projectId === projectId && state.project) {
      render();
      return;
    }
    const run = beginRun();
    state.loading = true;
    state.error = "";
    state.projectId = projectId;
    state.project = null;
    state.overview = null;
    state.subjects = [];
    state.episodes = [];
    state.storyboard = null;
    const previousEpisode = state.episodeId;
    state.assets.clear();
    render();
    try {
      const [overview, episodes, subjects] = await Promise.all([
        api.overview(projectId, { signal: run.signal }),
        api.episodes(projectId, { limit: 100 }, { signal: run.signal }),
        api.subjects(projectId, { limit: 100 }, { signal: run.signal }),
      ]);
      if (!live(run)) return;
      state.overview = overview;
      state.project = overview.project;
      state.episodes = episodes.items || [];
      state.subjects = subjects.items || [];
      state.episodeId =
        state.episodes.find((episode) => episode.episodeId === previousEpisode)?.episodeId ||
        state.episodes[0]?.episodeId ||
        null;
      state.loading = false;
      render();
      await loadStoryboard(run);
    } catch (error) {
      if (!live(run)) return;
      state.loading = false;
      setError(`项目读取失败：${errorMessage(error)}`);
      render();
    }
  }

  async function reloadCurrent() {
    if (!state.projectId || !state.active) {
      render();
      return;
    }
    await selectProject(state.projectId, { force: true });
  }

  async function refreshAssetsOnly() {
    if (!state.projectId || !state.active) return;
    const run = beginRun();
    setNotice("正在重新签发预览地址…");
    render();
    await resolveAssets(run, state.projectId);
    if (live(run)) render();
  }

  async function loadProjects() {
    if (!state.active || !state.userId) {
      render();
      return;
    }
    const run = beginRun();
    state.loading = true;
    state.error = "";
    render();
    try {
      const page = await api.projects({ limit: 100 }, { signal: run.signal });
      if (!live(run)) return;
      state.projects = page.items || [];
      state.loading = false;
      if (!state.projects.some((project) => project.projectId === state.projectId)) {
        state.projectId = state.projects[0]?.projectId || null;
        clearProject();
      }
      render();
      if (state.projectId) await selectProject(state.projectId, { force: !!state.project });
    } catch (error) {
      if (!live(run)) return;
      state.loading = false;
      setError(`项目列表读取失败：${errorMessage(error)}`);
      render();
    }
  }

  function buildSkeleton() {
    const refresh = button(
      "刷新",
      () => {
        if (state.projectId) void reloadCurrent();
        else void loadProjects();
      },
      "quiet",
    );
    const notice = h("div", { class: "drama-notice", role: "status", aria: { "aria-live": "polite" } });
    const pending = h("div", { class: "drama-pending-host" });
    const projects = h("aside", { class: "drama-projects" });
    const main = h("main", { class: "drama-main" });
    const layout = h("div", { class: "drama-layout" }, projects, main);
    const header = h(
      "header",
      { class: "drama-heading" },
      h(
        "div",
        {},
        h("span", { class: "drama-eyebrow", text: "DRAMA · ASSETS" }),
        h("h2", { text: "漫剧资产工作台" }),
        h("p", {
          class: "muted small",
          text: "手工项目、分集、主体与镜头；候选与定稿复用统一资产库。",
        }),
      ),
      h("div", { class: "drama-heading-actions" }, refresh),
    );
    mountedRoot.replaceChildren(header, notice, pending, layout);
    ui = { projects, main, notice, pending, refresh };
  }

  function ensureStyles() {
    const head = doc?.head;
    if (!head || typeof head.append !== "function") return;
    try {
      if (doc.querySelector?.('link[data-drama-style="true"]')) return;
    } catch {
      /* Mock documents may not support attribute selectors. */
    }
    const link = doc.createElement("link");
    link.rel = "stylesheet";
    link.href = "/drama.css";
    link.setAttribute("data-drama-style", "true");
    head.append(link);
  }

  const controller = {
    state,
    mount(target = root) {
      if (!target) throw new Error("漫剧工作台需要一个挂载根元素。");
      if (state.mounted && mountedRoot === target) {
        render();
        return controller;
      }
      doc = documentOption || target.ownerDocument || doc || globalThis.document;
      if (!doc?.createElement) throw new Error("漫剧工作台缺少 document。");
      mountedRoot = target;
      target.classList?.add("drama-workspace");
      state.mounted = true;
      buildSkeleton();
      ensureStyles();
      render();
      if (state.active && state.userId) void loadProjects();
      return controller;
    },
    setContext,
    activate(input) {
      const context =
        input ?? (typeof getContext === "function" ? getContext() : null);
      const changed = context ? setContext(context) : false;
      state.active = true;
      if (state.mounted) {
        if (!state.userId) {
          resetAll();
          render();
        } else if (
          !state.loading &&
          (changed || (!state.projects.length && !state.error))
        ) {
          void loadProjects();
        } else render();
      }
      return controller;
    },
    deactivate() {
      state.active = false;
      abortUpload();
      closeDialog(null);
      queryController.abort();
      state.epoch++;
      state.loading = false;
      if (state.mounted) render();
      return controller;
    },
    context() {
      return { ...state.context };
    },
    reload() {
      return state.projectId ? reloadCurrent() : loadProjects();
    },
    dispose() {
      resetAll();
      state.mounted = false;
      state.active = false;
      mountedRoot?.replaceChildren();
      mountedRoot = null;
      ui = null;
    },
  };
  if (context) setContext(context);
  if (root) controller.mount(root);
  return controller;
}
