import { requestJson } from "./api.js";

function query(path, input, keys, options) {
  const search = new URLSearchParams();
  for (const key of keys)
    if (input[key] !== undefined && input[key] !== null && input[key] !== "")
      search.set(key, String(input[key]));
  return requestJson(path + (search.size ? `?${search}` : ""), options);
}
const post = (path, json, options) =>
  requestJson(path, { ...options, method: "POST", json });
const id = encodeURIComponent;
const nodeId = (value) => {
  const bytes = new TextEncoder().encode(value);
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
};
export const assetApi = {
  capabilities: (options) =>
    requestJson("/api/v1/asset-library/capabilities", options),
  remove: (scope, input, options) =>
    post(
      scope === "history"
        ? "/api/v1/asset-history/deletions"
        : "/api/v1/personal-library/deletions",
      input,
      options,
    ),
  history: (input = {}, options) =>
    query(
      "/api/v1/asset-history",
      input,
      ["mediaType", "cursor", "limit"],
      options,
    ),
  nodes: (input = {}, options) =>
    query(
      "/api/v1/personal-library/nodes",
      input,
      ["folderId", "cursor", "limit"],
      options,
    ),
  location: (itemId, input = {}, options) =>
    query(
      `/api/v1/personal-library/items/${id(itemId)}/location`,
      input,
      ["limit"],
      options,
    ),
  search: (input, options) =>
    query(
      "/api/v1/personal-library/search",
      input,
      ["q", "cursor", "limit"],
      options,
    ),
  createFolder: (input, options) =>
    post("/api/v1/personal-library/folders", input, options),
  rename: (node, name, options) =>
    requestJson(
      `/api/v1/personal-library/${node.kind === "folder" ? "folders/" + id(node.folderId) : "items/" + id(node.libraryItemId)}`,
      {
        ...options,
        method: "PATCH",
        json: { baseRevision: node.revision, name },
      },
    ),
  save: (input, options) =>
    post("/api/v1/personal-library/saves", input, options),
  transfer: (kind, input, options) =>
    post(
      `/api/v1/personal-library/${kind === "move" ? "moves" : "copies"}`,
      input,
      options,
    ),
  uploads: (input, options) =>
    post("/api/v1/personal-library/uploads", input, options),
  complete: (uploadId, options) =>
    post(
      `/api/v1/personal-library/uploads/${id(uploadId)}/complete`,
      {},
      options,
    ),
  cancelUpload: (uploadId, options) =>
    requestJson(`/api/v1/personal-library/uploads/${id(uploadId)}`, {
      ...options,
      method: "DELETE",
      json: {},
    }),
  resolve: (source, options) =>
    post("/api/v1/downloads/resolve", { source }, options),
  manifest: (sources, options) =>
    post("/api/v1/downloads/manifest", { sources }, options),
  importCanvas: (input, options) =>
    post("/api/v1/canvas-project-imports", input, options),
  canvasProjects: (input = {}, options) =>
    query("/api/v1/canvas-projects", input, ["cursor", "limit"], options),
  createCanvasProject: (input, options) =>
    post("/api/v1/canvas-projects", input, options),
  projectCanvases: (input, options) =>
    query("/api/v1/canvases", input, ["projectId", "cursor", "limit"], options),
  createCanvas: (input, options) => post("/api/v1/canvases", input, options),
  canvas: (canvasId, options) =>
    requestJson(`/api/v1/canvases/${id(canvasId)}`, options),
  saveCanvas: (canvasId, input, options) =>
    requestJson(`/api/v1/canvases/${id(canvasId)}`, {
      ...options,
      method: "PATCH",
      json: input,
    }),
  canvasResults: (canvasId, node, options) =>
    requestJson(
      `/api/v1/canvases/${id(canvasId)}/nodes/${nodeId(node)}/results`,
      options,
    ),
  canvasResolve: (canvasId, assetIds, options) =>
    post(
      `/api/v1/canvases/${id(canvasId)}/assets/resolve`,
      { assetIds },
      options,
    ),
  recycle: (input = {}, options) =>
    query("/api/v1/recycle-bin", input, ["cursor", "limit"], options),
  restore: (input, options) =>
    post("/api/v1/recycle-bin/restores", input, options),
  purge: (input, options) => post("/api/v1/recycle-bin/purges", input, options),
  emptyRecycle: (input, options) =>
    post("/api/v1/recycle-bin/empty", input, options),
  recycleOperation: (operationId, options) =>
    requestJson(`/api/v1/operations/${id(operationId)}`, options),
  groups: (input = {}, options) =>
    query(
      "/api/v1/materials/groups",
      input,
      ["type", "cursor", "limit"],
      options,
    ),
  group: (groupId, options) =>
    requestJson(`/api/v1/materials/groups/${id(groupId)}`, options),
  material: (materialId, options) =>
    requestJson(`/api/v1/materials/items/${id(materialId)}`, options),
  createGroup: (input, options) =>
    post("/api/v1/materials/groups", input, options),
  renameMaterialGroup: (groupId, input, options) =>
    requestJson(`/api/v1/materials/groups/${id(groupId)}`, {
      ...options,
      method: "PATCH",
      json: input,
    }),
  deleteMaterial: (materialId, input, options) =>
    post(`/api/v1/materials/items/${id(materialId)}/delete`, input, options),
  deleteMaterialGroup: (groupId, input, options) =>
    post(`/api/v1/materials/groups/${id(groupId)}/delete`, input, options),
  materials: (groupId, input = {}, options) =>
    query(
      `/api/v1/materials/groups/${id(groupId)}/materials`,
      input,
      ["cursor", "limit"],
      options,
    ),
  registerMaterial: (groupId, input, options) =>
    post(`/api/v1/materials/groups/${id(groupId)}/materials`, input, options),
  refreshMaterial: (materialId, options) =>
    post(`/api/v1/materials/items/${id(materialId)}/refresh`, {}, options),
  syncGroup: (groupId, cursor, options) =>
    post(
      `/api/v1/materials/groups/${id(groupId)}/sync`,
      cursor ? { cursor } : {},
      options,
    ),
  operation: (operationId, options) =>
    requestJson(`/api/v1/materials/operations/${id(operationId)}`, options),
  createAuth: (input, options) =>
    post("/api/v1/materials/auth-sessions", input, options),
  authSession: (sessionId, options) =>
    requestJson(`/api/v1/materials/auth-sessions/${id(sessionId)}`, options),
  refreshAuth: (sessionId, options) =>
    post(
      `/api/v1/materials/auth-sessions/${id(sessionId)}/refresh`,
      {},
      options,
    ),
};

export function sourceFor(node) {
  if (node.historyId)
    return { kind: "generation_history", historyId: node.historyId };
  if (node.kind === "folder")
    return { kind: "personal_folder", folderId: node.folderId };
  return { kind: "personal_library", libraryItemId: node.libraryItemId };
}

// Private personal-library uploads intentionally bypass the demo's binary relay.
export async function putPersonalFile(ticket, file, signal) {
  const target = new URL(ticket.uploadUrl);
  if (
    target.protocol !== "https:" &&
    !(
      target.protocol === "http:" &&
      ["127.0.0.1", "localhost"].includes(target.hostname)
    )
  )
    throw new Error("上传地址无效");
  const response = await fetch(target.href, {
    method: "PUT",
    credentials: "omit",
    headers: {
      ...ticket.uploadHeaders,
      "content-type": file.type || "application/octet-stream",
    },
    body: file,
    signal,
  });
  if (!response.ok)
    throw new Error(
      `原件上传失败（HTTP ${response.status}），请检查直传权限或重新上传。`,
    );
}
