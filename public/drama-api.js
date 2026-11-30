import { ApiError, requestJson } from "./api.js";

const enc = encodeURIComponent;

function pageQuery(input = {}, keys = ["q", "cursor", "limit"]) {
  const search = new URLSearchParams();
  for (const key of keys) {
    const value = input[key];
    if (value !== undefined && value !== null && value !== "")
      search.set(key, String(value));
  }
  return search.size ? `?${search}` : "";
}

/**
 * Same-origin drama endpoints. Media candidates only carry the canonical
 * source objects handed back by the shared asset picker.
 */
export function createDramaApi({ request = requestJson } = {}) {
  const get = (path, options) => request(path, options);
  const send = (path, method, body, options) =>
    request(path, { ...options, method, json: body });
  const post = (path, body, options) => send(path, "POST", body, options);

  return {
    projects: (input = {}, options) =>
      get(`/api/v1/drama-projects${pageQuery(input)}`, options),
    createProject: (input, options) =>
      post("/api/v1/drama-projects", input, options),
    project: (projectId, options) =>
      get(`/api/v1/drama-projects/${enc(projectId)}`, options),
    patchProject: (projectId, input, options) =>
      send(`/api/v1/drama-projects/${enc(projectId)}`, "PATCH", input, options),
    archiveProject: (projectId, input, options) =>
      send(`/api/v1/drama-projects/${enc(projectId)}`, "DELETE", input, options),
    overview: (projectId, options) =>
      get(`/api/v1/drama-projects/${enc(projectId)}/overview`, options),
    resolveProjectAssets: (projectId, assetIds, options) =>
      post(
        `/api/v1/drama-projects/${enc(projectId)}/assets/resolve`,
        { assetIds },
        options,
      ),

    episodes: (projectId, input = {}, options) =>
      get(
        `/api/v1/drama-projects/${enc(projectId)}/episodes${pageQuery(input, ["cursor", "limit"])}`,
        options,
      ),
    createEpisode: (projectId, input, options) =>
      post(`/api/v1/drama-projects/${enc(projectId)}/episodes`, input, options),
    patchEpisode: (episodeId, input, options) =>
      send(`/api/v1/drama-episodes/${enc(episodeId)}`, "PATCH", input, options),
    deleteEpisode: (episodeId, input, options) =>
      send(`/api/v1/drama-episodes/${enc(episodeId)}`, "DELETE", input, options),

    subjects: (projectId, input = {}, options) =>
      get(
        `/api/v1/drama-projects/${enc(projectId)}/subjects${pageQuery(input, ["q", "type", "episodeId", "cursor", "limit"])}`,
        options,
      ),
    createSubject: (projectId, input, options) =>
      post(`/api/v1/drama-projects/${enc(projectId)}/subjects`, input, options),
    subject: (subjectId, options) =>
      get(`/api/v1/drama-subjects/${enc(subjectId)}`, options),
    patchSubject: (subjectId, input, options) =>
      send(`/api/v1/drama-subjects/${enc(subjectId)}`, "PATCH", input, options),
    deleteSubject: (subjectId, input, options) =>
      send(`/api/v1/drama-subjects/${enc(subjectId)}`, "DELETE", input, options),
    subjectCandidates: (subjectId, options) =>
      get(`/api/v1/drama-subjects/${enc(subjectId)}/candidates`, options),
    addSubjectCandidate: (subjectId, input, options) =>
      post(`/api/v1/drama-subjects/${enc(subjectId)}/candidates`, input, options),
    deleteSubjectCandidate: (subjectId, candidateId, input, options) =>
      send(
        `/api/v1/drama-subjects/${enc(subjectId)}/candidates/${enc(candidateId)}`,
        "DELETE",
        input,
        options,
      ),
    setSubjectPrimary: (subjectId, input, options) =>
      send(`/api/v1/drama-subjects/${enc(subjectId)}/primary`, "PUT", input, options),
    cancelSubjectPrimary: (subjectId, input, options) =>
      send(`/api/v1/drama-subjects/${enc(subjectId)}/primary`, "DELETE", input, options),
    setEpisodeSubjects: (episodeId, input, options) =>
      send(`/api/v1/drama-episodes/${enc(episodeId)}/subjects`, "PUT", input, options),

    storyboard: (episodeId, input = {}, options) =>
      get(
        `/api/v1/drama-episodes/${enc(episodeId)}/storyboard${pageQuery(input, ["cursor", "limit"])}`,
        options,
      ),
    createShot: (episodeId, input, options) =>
      post(`/api/v1/drama-episodes/${enc(episodeId)}/shots`, input, options),
    patchShot: (shotId, input, options) =>
      send(`/api/v1/drama-shots/${enc(shotId)}`, "PATCH", input, options),
    deleteShot: (shotId, input, options) =>
      send(`/api/v1/drama-shots/${enc(shotId)}`, "DELETE", input, options),
    copyShot: (shotId, input, options) =>
      post(`/api/v1/drama-shots/${enc(shotId)}/copies`, input, options),
    reorderStoryboard: (episodeId, input, options) =>
      send(
        `/api/v1/drama-episodes/${enc(episodeId)}/storyboard/order`,
        "PUT",
        input,
        options,
      ),

    shotCandidates: (shotId, options) =>
      get(`/api/v1/drama-shots/${enc(shotId)}/candidates`, options),
    addShotCandidate: (shotId, input, options) =>
      post(`/api/v1/drama-shots/${enc(shotId)}/candidates`, input, options),
    deleteShotCandidate: (shotId, candidateId, input, options) =>
      send(
        `/api/v1/drama-shots/${enc(shotId)}/candidates/${enc(candidateId)}`,
        "DELETE",
        input,
        options,
      ),
    setShotFinal: (shotId, input, options) =>
      send(`/api/v1/drama-shots/${enc(shotId)}/final`, "PUT", input, options),
    cancelShotFinal: (shotId, input, options) =>
      send(`/api/v1/drama-shots/${enc(shotId)}/final`, "DELETE", input, options),

    upload: (input, options) =>
      post("/api/v1/assets/uploads", input, options),
    completeUpload: (assetId, options) =>
      post(`/api/v1/assets/${enc(assetId)}/complete`, {}, options),
  };
}

export const dramaApi = createDramaApi();

export const dramaResultSource = (projectId, assetId) => ({
  kind: "drama_result",
  projectId,
  assetId,
});

export function sourceKindLabel(source) {
  if (typeof source === "string")
    return {
      history: "生成历史",
      library: "我的资产",
      upload: "项目直传",
    }[source] || "来源未知";
  if (!source || typeof source !== "object") return "来源未知";
  return {
    generation_history: "生成历史",
    personal_library: "我的资产",
    direct_upload: "项目直传",
    drama_result: "漫剧定稿",
  }[source.kind] || "来源未知";
}

/** Generic assets keep the server's 1 GiB limit; this is not personal-library upload. */
export const MAX_ASSET_UPLOAD_BYTES = 1_073_741_824;

/**
 * The same allowlist enforced by the demo COS relay: private Tencent COS or the
 * local sandbox object path, never the demo server itself or a path traversal.
 */
export function validateUploadTarget(rawTarget, ownPort = null) {
  if (typeof rawTarget !== "string" || !rawTarget) return null;
  let url;
  try {
    url = new URL(rawTarget);
  } catch {
    return null;
  }
  if (url.username || url.password || url.hash) return null;
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (/(?:^|\/)\.\.(?:\/|$)/.test(decodedPath)) return null;
  if (url.protocol === "http:") {
    if (url.hostname !== "127.0.0.1") return null;
    if (!/^\d+$/.test(url.port)) return null;
    const port = Number(url.port);
    if (port < 1 || port > 65535) return null;
    if (ownPort !== null && ownPort !== "" && String(port) === String(ownPort))
      return null;
    if (
      !url.pathname.startsWith("/object/") ||
      url.pathname.length <= "/object/".length
    )
      return null;
    return url;
  }
  if (url.protocol === "https:") {
    const host = url.hostname.toLowerCase();
    const myqcloud = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.myqcloud\.com$/;
    if (!myqcloud.test(host)) return null;
    if (url.port !== "" && url.port !== "443") return null;
    if (!url.pathname.startsWith("/") || url.pathname.length <= 1) return null;
    return url;
  }
  return null;
}

/** Browser-to-COS PUT, with the signed headers and the caller's abort signal. */
export async function putAssetBytes({
  uploadUrl,
  uploadHeaders = {},
  file,
  signal,
  ownPort = null,
  fetchImpl = globalThis.fetch,
}) {
  const target = validateUploadTarget(uploadUrl, ownPort);
  if (!target)
    throw new ApiError(400, "UPLOAD_TARGET_DENIED", "上传地址无效");
  const headers = {
    ...uploadHeaders,
    "content-type":
      String(file.type || "")
        .split(";")[0]
        .trim()
        .toLowerCase() || "application/octet-stream",
  };
  const loopback = target.protocol === "http:";
  const requestUrl = loopback
    ? `/demo-api/cos-upload?target=${encodeURIComponent(target.href)}`
    : target.href;
  const response = await fetchImpl(requestUrl, {
    method: "PUT",
    credentials: loopback ? "include" : "omit",
    headers,
    body: file,
    signal,
  });
  if (response.ok) return;
  let detail = null;
  try {
    detail = await response.json();
  } catch {
    detail = null;
  }
  throw new ApiError(
    response.status,
    detail?.error?.code || `UPLOAD_HTTP_${response.status}`,
    detail?.error?.message || "文件上传失败",
  );
}
