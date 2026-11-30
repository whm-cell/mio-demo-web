import {
  createVideoJob,
  getAsset,
  getVideoCapabilities,
  getVideoJob,
  listVideoJobs,
  listVideoModels,
} from "./api.js";
import { getAssetPicker } from "./asset-picker.js";
import { appendVideoAssetField } from "./video-assets.js";
import { descriptorFor, descriptorOptions } from "./video-capabilities.js";

const MODE_LABELS = {
  text_to_video: "文生视频",
  first_frame: "首帧生成",
  last_frame: "尾帧生成",
  start_end: "首尾帧生成",
  reference_subjects: "主体参考",
  full: "完整参考",
  video_ref: "视频参考",
  video_edit: "视频编辑",
};

const PARAMETER_LABELS = {
  ratio: "画面比例",
  resolution: "分辨率",
  durationSeconds: "时长（秒）",
  generateAudio: "生成音频",
  audioType: "音频类型",
  audioSetting: "音频设置",
  watermark: "水印",
  offPeak: "错峰生成",
  multiShot: "多镜头",
};

const PARAMETER_KEYS = new Set([
  "ratio",
  "resolution",
  "durationSeconds",
  "generateAudio",
  "audioType",
  "audioSetting",
  "watermark",
  "offPeak",
  "firstFrame",
  "lastFrame",
  "references",
  "subjects",
  "multiShot",
  "shots",
  "multiframeSegments",
]);

const STATUS_LABELS = {
  accepted: "已受理",
  submitted: "已提交",
  processing: "处理中",
  materializing: "正在保存结果",
  completed: "已完成",
  partial: "部分完成",
  materialization_failed: "结果保存失败",
  failed: "失败",
  rejected: "已拒绝",
  unknown: "结果未知",
  cancelled: "已取消",
};

const el = (id) => document.getElementById(id);
const state = {
  active: false,
  models: [],
  capabilities: null,
  selectedModelRef: "",
  jobs: [],
  nextCursor: null,
  jobsLoading: false,
  catalogLoaded: false,
  capabilityRequest: 0,
};

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function node(tag, className, text) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (text !== undefined) result.textContent = String(text);
  return result;
}

function setHidden(element, hidden) {
  if (element) element.classList.toggle("hidden", hidden);
}

function normalizeModels(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.items)) return payload.items;
  if (Array.isArray(payload?.models)) return payload.models;
  return [];
}

function modelRefOf(model) {
  return typeof model?.modelRef === "string" ? model.modelRef : "";
}

function modelLabel(model) {
  return (
    model?.name ||
    model?.displayName ||
    model?.modelId ||
    model?.modelKey ||
    modelRefOf(model) ||
    "未知模型"
  );
}

function formatError(error) {
  const materialMessages = {
    MATERIAL_NOT_ACTIVE:
      "认证素材或素材组已失效、不可用或正在同步，请刷新素材状态后重新选择。",
    MATERIAL_REFERENCE_CONFLICT:
      "认证素材在提交期间发生变化，请刷新后重新选择。",
    MATERIAL_BUSY: "认证素材正在处理，请稍后刷新重试。",
    RESOURCE_IN_USE: "认证素材正被任务占用，请查询任务状态后再操作。",
  };
  if (materialMessages[error?.code])
    return `${materialMessages[error.code]} [${error.code}]`;
  const code = typeof error?.code === "string" ? ` [${error.code}]` : "";
  const requestId =
    typeof error?.requestId === "string"
      ? ` · 请求 ID：${error.requestId}`
      : "";
  return `${error?.message || "请求失败，请检查登录状态和后端版本。"}${code}${requestId}`;
}

function showNotice(message, kind = "info") {
  const notice = el("videoNotice");
  notice.textContent = message;
  notice.className = `notice notice-${kind}`;
  setHidden(notice, false);
}

function clearNotice() {
  setHidden(el("videoNotice"), true);
}

function showJobsError(message) {
  const target = el("videoJobsError");
  target.textContent = message;
  setHidden(target, !message);
}

function showCapabilityError(message) {
  const target = el("videoCapabilityError");
  target.textContent = message;
  setHidden(target, !message);
}

function uniqueId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues)
    globalThis.crypto.getRandomValues(bytes);
  else
    for (let i = 0; i < bytes.length; i += 1)
      bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function formatMode(mode) {
  return MODE_LABELS[mode] || mode || "未知模式";
}

function renderModels() {
  const select = el("videoModelSelect");
  const previous = state.selectedModelRef;
  select.replaceChildren();
  if (!state.models.length) {
    select.add(
      new Option(
        state.catalogLoaded ? "目录中没有视频模型" : "读取模型目录",
        "",
      ),
    );
    select.disabled = true;
    state.selectedModelRef = "";
    renderModelSummary();
    return;
  }
  select.add(new Option("选择视频模型…", ""));
  for (const model of state.models) {
    const ref = modelRefOf(model);
    if (!ref) continue;
    const label = `${modelLabel(model)}${model.video?.runnable === false ? " · 暂不可用" : ""}`;
    select.add(new Option(label, ref));
  }
  select.disabled = false;
  const preserve = state.models.some((model) => modelRefOf(model) === previous);
  select.value = preserve ? previous : select.options[1]?.value || "";
  state.selectedModelRef = select.value;
  renderModelSummary();
}

function renderModelSummary() {
  const model = state.models.find(
    (item) => modelRefOf(item) === state.selectedModelRef,
  );
  const summary = el("videoModelSummary");
  if (!model) {
    summary.textContent = state.catalogLoaded
      ? "当前目录没有可选择的视频模型。"
      : "登录并配置 OneLink Key 后读取当前账号的 video 目录。";
    return;
  }
  const video = isRecord(model.video) ? model.video : {};
  const details = [
    model.modelId || model.modelKey,
    video.adaptation?.profile,
    video.adaptation?.operation,
  ].filter((value) => typeof value === "string" && value.length > 0);
  summary.textContent = details.length
    ? details.join(" · ")
    : model.description || "已选择模型，正在读取其能力声明。";
}

function renderCapabilitySummary(capabilities) {
  const container = el("videoCapabilitySummary");
  container.replaceChildren();
  const modes = Array.isArray(capabilities?.modes) ? capabilities.modes : [];
  for (const item of modes) {
    if (!isRecord(item) || typeof item.mode !== "string") continue;
    const chip = node(
      "span",
      `video-mode-chip${item.supported === true ? " is-supported" : ""}`,
    );
    chip.append(node("span", "", formatMode(item.mode)));
    chip.append(
      node("span", "tiny", item.supported === true ? "支持" : "不可用"),
    );
    container.append(chip);
  }
  const version = capabilities?.capabilitiesVersion;
  if (typeof version === "string" && version) {
    const chip = node("span", "video-mode-chip", `能力版本 ${version}`);
    container.append(chip);
  }
  if (capabilities?.cancellation) {
    container.append(
      node(
        "span",
        "video-mode-chip",
        capabilities.cancellation.supported ? "可请求取消" : "不支持取消",
      ),
    );
  }
  el("videoAvailability").textContent =
    capabilities?.available === true ? "可用" : "不可用";
  el("videoAvailability").className =
    `pill ${capabilities?.available === true ? "pill-accent" : "pill-muted"}`;
  el("videoCapabilityJson").textContent = JSON.stringify(capabilities, null, 2);
}

function modeEntries(capabilities) {
  if (!Array.isArray(capabilities?.modes)) return [];
  return capabilities.modes.filter(
    (item) => isRecord(item) && typeof item.mode === "string",
  );
}

function selectModeEntry() {
  const selected = el("videoModeSelect").value;
  return (
    modeEntries(state.capabilities).find((item) => item.mode === selected) ||
    null
  );
}

function descriptorSupported(descriptor) {
  if (descriptor === false || descriptor === null) return false;
  if (
    isRecord(descriptor) &&
    (descriptor.supported === false || descriptor.enabled === false)
  )
    return false;
  return descriptor !== undefined;
}

function descriptorDefault(descriptor) {
  return isRecord(descriptor) && Object.hasOwn(descriptor, "default")
    ? descriptor.default
    : undefined;
}

function appendField(container, key, descriptor, controls) {
  const options = descriptorOptions(descriptor);
  const config = isRecord(descriptor) ? descriptor : {};
  const label = node(
    "span",
    "field-label",
    config.label || PARAMETER_LABELS[key] || key,
  );
  const wrapper = node("label", "field");
  wrapper.append(label);

  let control;
  if (options) {
    control = document.createElement("select");
    const defaultValue = descriptorDefault(descriptor);
    const required = config.required === true;
    if (!required)
      control.add(
        new Option(
          defaultValue === undefined ? "使用服务端默认值" : "选择…",
          "",
        ),
      );
    for (const option of options) {
      const value = isRecord(option) ? option.value : option;
      if (value === undefined || value === null) continue;
      const title = isRecord(option) ? (option.label ?? value) : value;
      control.add(new Option(String(title), String(value)));
    }
    if (defaultValue !== undefined) control.value = String(defaultValue);
  } else {
    const type =
      config.type ||
      (typeof descriptor === "boolean"
        ? "boolean"
        : typeof descriptor === "number"
          ? "number"
          : "string");
    if (type === "boolean") {
      wrapper.classList.add("video-boolean-field");
      control = document.createElement("input");
      control.type = "checkbox";
      control.checked = descriptorDefault(descriptor) === true;
      wrapper.replaceChildren(
        control,
        node(
          "span",
          "field-label",
          config.label || PARAMETER_LABELS[key] || key,
        ),
      );
    } else if (type === "number" || type === "integer") {
      control = document.createElement("input");
      control.type = "number";
      if (Number.isFinite(config.min)) control.min = String(config.min);
      if (Number.isFinite(config.max)) control.max = String(config.max);
      control.step = type === "integer" ? "1" : String(config.step || "any");
      const defaultValue = descriptorDefault(descriptor);
      if (defaultValue !== undefined) control.value = String(defaultValue);
    } else {
      control = document.createElement("input");
      control.type = "text";
      const defaultValue = descriptorDefault(descriptor);
      if (typeof defaultValue === "string" || typeof defaultValue === "number")
        control.value = String(defaultValue);
      if (typeof config.maxLength === "number")
        control.maxLength = config.maxLength;
    }
  }
  control.dataset.videoParam = key;
  if (config.required === true) control.required = true;
  wrapper.append(control);
  if (typeof config.description === "string" && config.description) {
    wrapper.append(node("span", "video-field-help", config.description));
  }
  container.append(wrapper);
  controls.set(key, { control, descriptor });
}

function appendAssetIdField(container, key, controls) {
  const labelText = key === "firstFrame" ? "首帧图片" : "尾帧图片";
  const wrapper = node("div", "field");
  wrapper.append(node("span", "field-label", labelText));
  const input = document.createElement("input");
  input.type = "hidden";
  input.dataset.videoFrame = key;
  const summary = node("span", "video-field-help", "尚未选择图片");
  const choose = node("button", "btn btn-secondary btn-sm", "从资产库选择");
  choose.type = "button";
  const clear = node("button", "btn-link small", "移除");
  clear.type = "button";
  clear.hidden = true;
  const record = { control: input, frame: true, source: null };
  choose.addEventListener("click", async () => {
    try {
      const result = await getAssetPicker(document).open({
        title: "选择" + labelText,
        mediaTypes: ["image"],
        max: 1,
      });
      if (!result || !wrapper.isConnected) return;
      input.value = result[0].assetId;
      record.source = result[0].source;
      summary.textContent = result[0].filename;
      clear.hidden = false;
    } catch (error) {
      showNotice(error.message || "选择图片失败。", "error");
    }
  });
  record.clear = () => {
    input.value = "";
    record.source = null;
    summary.textContent = "尚未选择图片";
    clear.hidden = true;
  };
  clear.addEventListener("click", record.clear);
  wrapper.append(input, summary, choose, clear);
  container.append(wrapper);
  controls.set(key, record);
}

function appendJsonField(container, key, descriptor, controls) {
  const config = isRecord(descriptor) ? descriptor : {};
  const wrapper = node("label", "field field-full");
  const jsonExamples = {
    shots: '[{"prompt":"镜头描述","durationSeconds":3}]',
    multiframeSegments:
      '[{"prompt":"镜头描述","keyImage":{"assetId":"…"},"durationSeconds":3}]',
  };
  wrapper.append(node("span", "field-label", config.label || `${key}（JSON）`));
  const textarea = document.createElement("textarea");
  textarea.rows = key === "multiframeSegments" ? 5 : 3;
  textarea.spellcheck = false;
  textarea.required = config.required === true;
  textarea.placeholder =
    config.example || jsonExamples[key] || "[按能力声明填写]";
  textarea.dataset.videoJsonParam = key;
  wrapper.append(textarea);
  wrapper.append(
    node(
      "span",
      "video-field-help",
      config.description || "按该模式的能力声明填写 JSON；留空表示不发送。",
    ),
  );
  container.append(wrapper);
  controls.set(key, { control: textarea, json: true });
}

function requiredFrameKeys(mode) {
  if (mode === "first_frame") return ["firstFrame"];
  if (mode === "last_frame") return ["lastFrame"];
  if (mode === "start_end") return ["firstFrame", "lastFrame"];
  return [];
}

function renderModeFields() {
  const container = el("videoModeFields");
  container.replaceChildren();
  const modeEntry = selectModeEntry();
  if (!modeEntry) return;
  const controls = new Map();
  const parameters = isRecord(modeEntry.parameters) ? modeEntry.parameters : {};
  const frameKeys = requiredFrameKeys(modeEntry.mode);
  for (const key of frameKeys) appendAssetIdField(container, key, controls);

  const standardKeys = [
    "ratio",
    "resolution",
    "durationSeconds",
    "generateAudio",
    "audioType",
    "audioSetting",
    "watermark",
    "offPeak",
    "multiShot",
  ];
  for (const key of standardKeys) {
    const descriptor = descriptorFor(parameters, key);
    if (!descriptorSupported(descriptor)) continue;
    appendField(container, key, descriptor, controls);
  }

  const assetKey =
    modeEntry.mode === "reference_subjects"
      ? "subjects"
      : ["full", "video_ref", "video_edit"].includes(modeEntry.mode)
        ? "references"
        : null;
  if (assetKey)
    controls.set(
      assetKey,
      appendVideoAssetField({
        container,
        key: assetKey,
        parameters,
        mode: modeEntry.mode,
        onError: showNotice,
      }),
    );
  const structuredKeys = ["shots", "multiframeSegments"];
  for (const key of structuredKeys) {
    const descriptor = descriptorFor(parameters, key);
    if (!descriptorSupported(descriptor)) continue;
    appendJsonField(container, key, descriptor, controls);
  }

  if (!container.children.length) {
    container.append(
      node(
        "p",
        "muted small",
        "此模式没有额外的结构化参数声明，只需填写提示词即可。",
      ),
    );
  }
  container.dataset.mode = modeEntry.mode;
  container._videoControls = controls;
}

function renderModeOptions() {
  const select = el("videoModeSelect");
  const previous = select.value;
  select.replaceChildren();
  const entries = modeEntries(state.capabilities);
  for (const item of entries) {
    const option = new Option(
      `${formatMode(item.mode)}${item.supported === true ? "" : " · 不支持"}`,
      item.mode,
    );
    option.disabled = item.supported !== true;
    select.add(option);
  }
  const firstSupported =
    entries.find((item) => item.supported === true)?.mode || "";
  select.value = entries.some(
    (item) => item.mode === previous && item.supported === true,
  )
    ? previous
    : firstSupported;
  select.disabled = !select.value || state.capabilities?.available !== true;
  renderModeFields();
  updateSubmitAvailability();
}

function updateSubmitAvailability() {
  const button = el("videoSubmitBtn");
  button.disabled =
    state.capabilities?.available !== true ||
    !selectModeEntry() ||
    !el("videoSubmitConfirm").checked;
}

async function loadCapabilities(modelRef) {
  const requestNumber = ++state.capabilityRequest;
  state.capabilities = null;
  el("videoCapabilitySummary").replaceChildren();
  el("videoCapabilityJson").textContent = modelRef
    ? "正在读取…"
    : "选择模型后显示能力响应。";
  el("videoAvailability").textContent = modelRef ? "读取中" : "未选择";
  el("videoAvailability").className = "pill pill-muted";
  el("videoModeSelect").replaceChildren(
    new Option(modelRef ? "正在读取能力…" : "请选择视频模型", ""),
  );
  el("videoModeSelect").disabled = true;
  el("videoModeFields").replaceChildren();
  updateSubmitAvailability();
  if (!modelRef) {
    showCapabilityError("");
    return;
  }
  showCapabilityError("正在读取精确型号能力…");
  try {
    const response = await getVideoCapabilities(modelRef);
    if (requestNumber !== state.capabilityRequest) return;
    state.capabilities = response?.capabilities || response;
    renderCapabilitySummary(state.capabilities);
    if (state.capabilities?.available === false) {
      showCapabilityError(
        state.capabilities.unavailableReason ||
          "当前账号或平台暂未开放此视频模型。",
      );
    } else {
      showCapabilityError("");
    }
    renderModeOptions();
  } catch (error) {
    if (requestNumber !== state.capabilityRequest) return;
    state.capabilities = null;
    el("videoCapabilityJson").textContent = "能力查询失败";
    showCapabilityError(formatError(error));
    el("videoAvailability").textContent = "能力未知";
    el("videoAvailability").className = "pill pill-muted";
    el("videoModeSelect").replaceChildren(new Option("能力查询失败", ""));
    el("videoModeSelect").disabled = true;
    updateSubmitAvailability();
  }
}

async function loadModels() {
  clearNotice();
  const badge = el("videoAuthBadge");
  badge.textContent = "正在读取目录";
  badge.className = "pill pill-muted";
  el("videoRefreshModelsBtn").disabled = true;
  try {
    const payload = await listVideoModels();
    state.models = normalizeModels(payload).filter(
      (model) => typeof modelRefOf(model) === "string" && modelRefOf(model),
    );
    state.catalogLoaded = true;
    badge.textContent = `${state.models.length} 个视频模型`;
    badge.className = "pill pill-accent";
    renderModels();
    await loadCapabilities(state.selectedModelRef);
    if (!state.models.length)
      showNotice(
        "当前账号的视频模型目录为空；先配置并刷新 OneLink Key 目录。",
        "warn",
      );
  } catch (error) {
    state.models = [];
    state.catalogLoaded = false;
    badge.textContent = "目录读取失败";
    badge.className = "pill pill-muted";
    renderModels();
    state.capabilities = null;
    showCapabilityError("请先登录，并确认当前后端已开放视频模型目录接口。");
    el("videoCapabilityJson").textContent = "请先读取视频模型目录。";
    showNotice(formatError(error), "error");
  } finally {
    el("videoRefreshModelsBtn").disabled = false;
  }
}

function unwrapJob(response) {
  if (!isRecord(response)) return response;
  return response.job || response.videoJob || response.video || response;
}

function jobIdOf(job) {
  return typeof job?.id === "string"
    ? job.id
    : typeof job?.jobId === "string"
      ? job.jobId
      : "";
}

function jobStateOf(job) {
  return job?.state || job?.status || "状态未知";
}

function errorDescription(error) {
  if (typeof error === "string") return error;
  if (!isRecord(error)) return "";
  return [error.message, error.code]
    .filter((value) => typeof value === "string" && value)
    .join(" · ");
}

function outputAssetId(output) {
  return typeof output?.assetId === "string"
    ? output.assetId
    : typeof output?.asset?.assetId === "string"
      ? output.asset.assetId
      : "";
}

function renderJobRows(rows, replace = false) {
  const container = el("videoJobList");
  if (replace) container.replaceChildren();
  if (replace && !rows.length) {
    container.append(node("p", "muted small", "没有可显示的任务记录。"));
    return;
  }
  for (const job of rows) {
    const id = jobIdOf(job);
    if (!id) continue;
    const row = node("div", "video-job-row");
    row.append(node("span", "mono tiny", id));
    row.append(
      node(
        "span",
        "pill pill-muted",
        STATUS_LABELS[jobStateOf(job)] || jobStateOf(job),
      ),
    );
    row.append(
      node(
        "span",
        "video-job-date muted tiny",
        job.updatedAt || job.createdAt || "",
      ),
    );
    const query = node("button", "btn btn-secondary btn-xs", "读取详情");
    query.type = "button";
    query.addEventListener("click", () => queryJob(id));
    row.append(query);
    container.append(row);
  }
}

async function loadJobs(cursor = null) {
  if (state.jobsLoading) return;
  showJobsError("");
  state.jobsLoading = true;
  const append = cursor !== null;
  const button = el(append ? "videoLoadMoreJobsBtn" : "videoRefreshJobsBtn");
  button.disabled = true;
  try {
    const response = await listVideoJobs(cursor);
    const rows = Array.isArray(response)
      ? response
      : response?.items || response?.jobs || response?.videos || [];
    const page = Array.isArray(rows) ? rows : [];
    if (append) state.jobs.push(...page);
    else state.jobs = page;
    state.nextCursor =
      typeof response?.nextCursor === "string" && response.nextCursor
        ? response.nextCursor
        : null;
    renderJobRows(page, !append);
    setHidden(el("videoLoadMoreJobsBtn"), !state.nextCursor);
    showNotice(`已读取 ${state.jobs.length} 条视频任务记录。`, "info");
  } catch (error) {
    showJobsError(formatError(error));
  } finally {
    button.disabled = false;
    state.jobsLoading = false;
  }
}

function appendMeta(container, label, value) {
  const term = node("dt", "", label);
  const description = node("dd", "", value ?? "—");
  container.append(term, description);
}

function safeMediaUrl(raw) {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const parsed = new URL(raw, window.location.origin);
    return parsed.origin === window.location.origin ||
      parsed.protocol === "https:"
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}

function renderOutputs(job, container) {
  const outputs = Array.isArray(job.outputs) ? job.outputs : [];
  if (!outputs.length) return;
  const list = node("div", "video-output-list");
  outputs.forEach((output, index) => {
    const card = node("article", "video-output-card");
    const heading = node("div", "video-output-heading");
    heading.append(
      node(
        "h5",
        "",
        `输出 ${Number.isInteger(output?.index) ? output.index + 1 : index + 1}`,
      ),
    );
    const mediaType = output?.mediaType || "video";
    heading.append(node("span", "pill pill-muted", mediaType));
    card.append(heading);
    const assetId = outputAssetId(output);
    card.append(node("p", "mono tiny muted", assetId || "资产尚未登记"));
    if (output?.error || output?.errorCode) {
      card.append(
        node(
          "p",
          "video-error",
          errorDescription(output.error) || output.errorCode,
        ),
      );
    }
    if (assetId) {
      const previewSlot = node("div", "video-preview-slot");
      const previewButton = node(
        "button",
        "btn btn-secondary btn-xs",
        "读取资产并预览",
      );
      previewButton.type = "button";
      previewButton.addEventListener("click", async () => {
        previewButton.disabled = true;
        try {
          const asset = await getAsset(assetId);
          if (asset?.status !== "ready" || !asset?.downloadUrl) {
            previewSlot.replaceChildren(
              node(
                "p",
                "video-error",
                `资产状态：${asset?.status || "未知"}，暂不可预览。`,
              ),
            );
            return;
          }
          const url = safeMediaUrl(asset.downloadUrl);
          if (!url) {
            previewSlot.replaceChildren(
              node("p", "video-error", "后端返回的预览地址格式无效。"),
            );
            return;
          }
          const contentType =
            asset.contentType || output?.contentType || mediaType;
          let media;
          if (
            String(contentType).startsWith("image/") ||
            String(mediaType).startsWith("image")
          ) {
            media = node("img");
            media.alt = `视频任务输出 ${index + 1} 的封面或图片`;
          } else {
            media = node("video");
            media.controls = true;
            media.playsInline = true;
            media.preload = "metadata";
          }
          media.src = url;
          previewSlot.replaceChildren(media);
        } catch (error) {
          previewSlot.replaceChildren(
            node("p", "video-error", formatError(error)),
          );
        } finally {
          previewButton.disabled = false;
        }
      });
      card.append(previewButton, previewSlot);
    }
    list.append(card);
  });
  container.append(list);
}

function renderJobDetail(job) {
  const container = el("videoJobDetail");
  container.replaceChildren();
  if (!job) {
    setHidden(container, true);
    return;
  }
  setHidden(container, false);
  const id = jobIdOf(job);
  const heading = node("div", "video-detail-heading");
  heading.append(
    node(
      "h4",
      "",
      `任务 · ${STATUS_LABELS[jobStateOf(job)] || jobStateOf(job)}`,
    ),
  );
  heading.append(node("span", "mono tiny muted", id));
  container.append(heading);

  const meta = node("dl", "video-detail-meta");
  appendMeta(meta, "requestId", job.requestId);
  appendMeta(meta, "modelRef", job.modelRef);
  appendMeta(meta, "mode", formatMode(job.mode));
  appendMeta(meta, "stage", job.stage);
  appendMeta(meta, "创建时间", job.createdAt);
  appendMeta(meta, "更新时间", job.updatedAt);
  if (job.completedAt) appendMeta(meta, "完成时间", job.completedAt);
  container.append(meta);

  const errorText = errorDescription(job.error) || job.errorCode || "";
  if (errorText)
    container.append(node("p", "video-error", `任务错误：${errorText}`));
  if (job.cancellation) {
    const cancellation = isRecord(job.cancellation)
      ? job.cancellation
      : { status: job.cancellation };
    const status =
      cancellation.status ||
      cancellation.state ||
      (cancellation.supported ? "支持" : "不支持");
    container.append(
      node(
        "p",
        "muted small",
        `取消状态：${status}${cancellation.message ? ` · ${cancellation.message}` : ""}`,
      ),
    );
  }
  if (job.recovery) {
    const recovery = isRecord(job.recovery) ? job.recovery : {};
    container.append(
      node(
        "p",
        "muted small",
        `恢复：${recovery.available === true ? "可用" : "不可用"}${recovery.reason ? ` · ${recovery.reason}` : ""}`,
      ),
    );
  }

  const actions = node("div", "video-detail-actions");
  const queryButton = node("button", "btn btn-secondary btn-sm", "重新查询");
  queryButton.type = "button";
  queryButton.addEventListener("click", () => queryJob(id));
  actions.append(queryButton);
  container.append(actions);
  renderOutputs(job, container);
}

async function queryJob(id) {
  if (!id) return;
  showJobsError("");
  try {
    const response = await getVideoJob(id);
    const job = unwrapJob(response);
    renderJobDetail(job);
    el("videoJobIdInput").value = id;
  } catch (error) {
    showJobsError(formatError(error));
  }
}

function readControlValue(key, record) {
  if (record.read) return record.read();
  const control = record.control;
  if (record.json) {
    const raw = control.value.trim();
    if (!raw) return undefined;
    let value;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error(`${key} JSON 格式错误。`);
    }
    if (!Array.isArray(value) && key !== "multiShot")
      throw new Error(`${key} 必须是 JSON 数组。`);
    return value;
  }
  if (record.frame) {
    const assetId = control.value.trim();
    if (!assetId) throw new Error(`${key} 需要从资产库选择图片。`);
    return { assetId };
  }
  if (control.type === "checkbox") return control.checked;
  if (control.value === "") return undefined;
  if (control.type === "number") return Number(control.value);
  return control.value;
}

function buildParameters(mode) {
  const prompt = el("videoPrompt").value.trim();
  if (!prompt) throw new Error("请填写提示词。");
  let codepoints = 0;
  for (let offset = 0; offset < prompt.length; codepoints += 1) {
    offset += prompt.codePointAt(offset) > 0xffff ? 2 : 1;
    if (codepoints === 5000 && offset < prompt.length) {
      throw new Error("提示词最多 5000 个 Unicode 字符。");
    }
  }
  const parameters = { mode, prompt };
  const controls = el("videoModeFields")._videoControls || new Map();
  for (const [key, record] of controls) {
    const value = readControlValue(key, record);
    if (value === undefined) continue;
    if (!PARAMETER_KEYS.has(key))
      throw new Error(`能力声明包含未支持的参数字段：${key}`);
    parameters[key] = value;
  }
  return parameters;
}

function renderSubmittedJob(response, requestId) {
  const job = unwrapJob(response);
  if (job && isRecord(job)) {
    const id = jobIdOf(job);
    if (id) {
      el("videoJobIdInput").value = id;
      renderJobDetail(job);
      return;
    }
  }
  const container = el("videoJobDetail");
  container.replaceChildren();
  setHidden(container, false);
  container.append(node("h4", "", "后端已返回提交响应"));
  container.append(node("p", "muted small", `requestId：${requestId}`));
  container.append(
    node("pre", "video-json", JSON.stringify(response, null, 2)),
  );
}

async function submitOnce(event) {
  event.preventDefault();
  const modeEntry = selectModeEntry();
  if (
    !modeEntry ||
    state.capabilities?.available !== true ||
    modeEntry.supported !== true
  ) {
    showNotice("当前所选模型或模式未被能力接口标记为可用。", "warn");
    return;
  }
  if (!el("videoSubmitConfirm").checked) {
    showNotice("请先勾选确认框，再提交视频任务。", "warn");
    return;
  }
  if (
    typeof state.capabilities?.capabilitiesVersion !== "string" ||
    !state.capabilities.capabilitiesVersion
  ) {
    showNotice("能力响应缺少 capabilitiesVersion，暂不能安全提交。", "error");
    return;
  }

  let parameters;
  try {
    parameters = buildParameters(modeEntry.mode);
  } catch (error) {
    showNotice(error.message || "表单内容无效。", "error");
    return;
  }

  const requestId = uniqueId();
  const payload = {
    requestId,
    modelRef: state.selectedModelRef,
    expectedCapabilitiesVersion: state.capabilities.capabilitiesVersion,
    parameters,
  };
  const button = el("videoSubmitBtn");
  button.disabled = true;
  button.textContent = "正在提交…";
  showNotice(`正在提交唯一请求 ${requestId}。页面不会自动重发。`, "info");
  try {
    const response = await createVideoJob(payload);
    renderSubmittedJob(response, requestId);
    showNotice(
      `已提交一次，requestId：${requestId}。请用任务 ID 查询进展。`,
      "info",
    );
  } catch (error) {
    showNotice(
      `提交请求已尝试，页面不会自动重发。requestId：${requestId}。${formatError(error)}`,
      "error",
    );
  } finally {
    button.textContent = "确认并提交一次";
    updateSubmitAvailability();
  }
}

function activateVideo() {
  document.body.dataset.workspace = "video";
  el("videoWorkspace").classList.remove("hidden");
  el("studioWorkspace").classList.add("hidden");
  const studioButton = el("openStudioBtn");
  studioButton.classList.remove("active");
  studioButton.removeAttribute("aria-current");
  if (!state.catalogLoaded) void loadModels();
}

function deactivateVideo() {
  el("videoWorkspace").classList.add("hidden");
}

function syncHashRoute() {
  if (window.location.hash === "#video") activateVideo();
  else deactivateVideo();
}

function bind() {
  document.addEventListener("mio:asset-context-change", () => {
    for (const record of el("videoModeFields")._videoControls?.values() || [])
      if (record.clear) record.clear();
    el("videoSubmitConfirm").checked = false;
    updateSubmitAvailability();
  });
  window.addEventListener("hashchange", syncHashRoute);
  el("videoRefreshModelsBtn").addEventListener(
    "click",
    () => void loadModels(),
  );
  el("videoModelSelect").addEventListener("change", () => {
    state.selectedModelRef = el("videoModelSelect").value;
    renderModelSummary();
    void loadCapabilities(state.selectedModelRef);
  });
  el("videoModeSelect").addEventListener("change", renderModeFields);
  el("videoSubmitConfirm").addEventListener("change", updateSubmitAvailability);
  el("videoSubmitForm").addEventListener(
    "submit",
    (event) => void submitOnce(event),
  );
  el("videoRefreshJobsBtn").addEventListener("click", () => void loadJobs());
  el("videoLoadMoreJobsBtn").addEventListener("click", () => {
    if (state.nextCursor) void loadJobs(state.nextCursor);
  });
  el("videoLookupForm").addEventListener("submit", (event) => {
    event.preventDefault();
    void queryJob(el("videoJobIdInput").value.trim());
  });
  syncHashRoute();
}

bind();
