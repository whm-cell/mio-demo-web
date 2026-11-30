const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class ApiError extends Error {
  constructor(status, code, message, requestId = null) {
    super(message || code || `HTTP_${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = code || `HTTP_${status}`;
    this.requestId = requestId;
  }
}

export async function requestJson(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.json !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }

  const res = await fetch(url, {
    credentials: 'include',
    method: options.method ?? (options.json !== undefined ? 'POST' : 'GET'),
    headers,
    body: options.json !== undefined ? JSON.stringify(options.json) : options.body,
    signal: options.signal,
  });

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const nested = data && typeof data === 'object' ? data.error : null;
    const code =
      (nested && typeof nested.code === 'string' && nested.code) ||
      (data && typeof data.code === 'string' && data.code) ||
      `HTTP_${res.status}`;
    const message =
      (nested && typeof nested.message === 'string' && nested.message) ||
      (data && typeof data.message === 'string' && data.message) ||
      res.statusText ||
      code;
    const requestId =
      (nested && typeof nested.requestId === 'string' && nested.requestId) ||
      res.headers.get('x-request-id');
    throw new ApiError(res.status, code, message, requestId);
  }

  return data;
}

export function normalizeImageAssetIds(assetIds) {
  if (!Array.isArray(assetIds)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of assetIds) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim().toLowerCase();
    if (!UUID_V4_RE.test(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= 4) break;
  }
  return out;
}

export function getDemoConfig() {
  return requestJson('/demo-api/config');
}

export function setDemoMode(mode) {
  return requestJson('/demo-api/config', { method: 'POST', json: { mode } });
}

export function getMe() {
  return requestJson('/api/v1/me');
}

export function getSession() {
  return requestJson('/api/auth/get-session');
}

export function signInEmail(email, password) {
  return requestJson('/api/auth/sign-in/email', {
    method: 'POST',
    json: { email, password },
  });
}

export function signUpEmail(name, email, password) {
  return requestJson('/api/auth/sign-up/email', {
    method: 'POST',
    json: { name, email, password },
  });
}

export function signOut() {
  return requestJson('/api/auth/sign-out', {
    method: 'POST',
    json: {},
  });
}

export function createWechatQrSession(callbackURL = '/auth/wechat/qr-complete') {
  return requestJson('/api/auth/wechat/qr-session', {
    method: 'POST',
    json: { callbackURL },
  });
}

export function pollWechatQrSession(qrcodeId) {
  return requestJson(`/api/auth/wechat/qr-session/${encodeURIComponent(qrcodeId)}/poll`);
}

export function getOnelinkProvider() {
  return requestJson('/api/v1/providers/onelink');
}

export function putOnelinkCredential(apiKey, expectedRevision) {
  return requestJson('/api/v1/providers/onelink/credential', {
    method: 'PUT',
    json: { apiKey, expectedRevision },
  });
}

export function testOnelinkCatalog() {
  return requestJson('/api/v1/providers/onelink/test', {
    method: 'POST',
    json: {},
  });
}

export function listOnelinkModels() {
  return requestJson('/api/v1/providers/onelink/models');
}

export function listVideoModels() {
  return requestJson('/api/v1/providers/onelink/models?category=video');
}

export function getVideoCapabilities(modelRef) {
  return requestJson(`/api/v1/compute/video-capabilities/${encodeURIComponent(modelRef)}`);
}

export function createVideoJob(input) {
  return requestJson('/api/v1/compute/videos', { method: 'POST', json: input });
}

export function listVideoJobs(cursor) {
  const query = new URLSearchParams();
  if (cursor) query.set('cursor', cursor);
  const encoded = query.toString();
  const suffix = encoded ? `?${encoded}` : '';
  return requestJson(`/api/v1/compute/videos${suffix}`);
}

export function getVideoJob(jobId) {
  return requestJson(`/api/v1/compute/videos/${encodeURIComponent(jobId)}`);
}

export function listConversations(limit = 50, workspace) {
  const query = new URLSearchParams({ limit: String(limit) });
  if (workspace) query.set('workspace', workspace);
  return requestJson(`/api/v1/conversations?${query}`);
}

export function createConversation(modelRef, workspace) {
  return requestJson('/api/v1/conversations', {
    method: 'POST',
    json: { ...(modelRef ? { modelRef } : {}), ...(workspace ? { workspace } : {}) },
  });
}

export function setConversationAudioSelection(conversationId, voiceRef, expectedRevision) {
  return requestJson('/api/v1/conversations/' + encodeURIComponent(conversationId) + '/audio-selection', {
    method: 'PATCH', json: { voiceRef, expectedRevision },
  });
}

export function getConversationHistory(conversationId, afterSeq = -1, limit = 100) {
  const id = encodeURIComponent(conversationId);
  return requestJson(
    `/api/v1/conversations/${id}/history?afterSeq=${encodeURIComponent(afterSeq)}&limit=${encodeURIComponent(limit)}`,
  );
}

export function sendConversationMessage(conversationId, { requestId, text, imageAssetIds, audioContext }) {
  const id = encodeURIComponent(conversationId);
  const cleanedIds = normalizeImageAssetIds(imageAssetIds);
  const payload = {
    requestId,
    text,
    ...(cleanedIds.length > 0 ? { imageAssetIds: cleanedIds } : {}),
    ...(audioContext ? { audioContext } : {}),
  };
  return requestJson(`/api/v1/conversations/${id}/messages`, {
    method: 'POST',
    json: payload,
  });
}

export function cancelConversationTurn(conversationId) {
  const id = encodeURIComponent(conversationId);
  return requestJson(`/api/v1/conversations/${id}/cancel`, {
    method: 'POST',
    json: {},
  });
}

export function openConversationEvents(conversationId) {
  return new EventSource(`/api/v1/conversations/${encodeURIComponent(conversationId)}/events`);
}

function createAssetUpload({ filename, contentType, size }) {
  return requestJson('/api/v1/assets/uploads', {
    method: 'POST',
    json: { filename, contentType, size },
  });
}

async function putAssetBinaryViaRelay(uploadUrl, fileOrBytes, contentType) {
  const target = encodeURIComponent(uploadUrl);
  const res = await fetch(`/demo-api/cos-upload?target=${target}`, {
    method: 'PUT',
    credentials: 'include',
    headers: {
      'content-type': contentType || 'application/octet-stream',
    },
    body: fileOrBytes,
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => null);
    throw new ApiError(
      res.status,
      errBody?.error?.code || `UPLOAD_HTTP_${res.status}`,
      errBody?.error?.message || `COS relay failed (${res.status})`,
    );
  }
}

function completeAssetUpload(assetId) {
  return requestJson(`/api/v1/assets/${encodeURIComponent(assetId)}/complete`, {
    method: 'POST',
    json: {},
  });
}

export function getAsset(assetId) {
  return requestJson(`/api/v1/assets/${encodeURIComponent(assetId)}`);
}

export async function uploadImageAsset(file, onStage) {
  onStage?.('正在申请上传地址...');
  const init = await createAssetUpload({
    filename: file.name || 'image.png',
    contentType: file.type || 'image/png',
    size: file.size,
  });
  onStage?.('正在上传图片字节到对象存储...');
  await putAssetBinaryViaRelay(init.uploadUrl, file, file.type || 'image/png');
  onStage?.('正在确认资产登记...');
  const completed = await completeAssetUpload(init.assetId);
  return completed;
}

export function getImageJob(jobId) {
  return requestJson(`/api/v1/compute/images/${encodeURIComponent(jobId)}`);
}

export function recoverImageJob(jobId) {
  return requestJson(`/api/v1/compute/images/${encodeURIComponent(jobId)}/recover`, {
    method: 'POST',
    json: {},
  });
}

// Audio voice reads and refreshes use the local database directory.
export function listAudioModels(options = {}) {
  return requestJson('/api/v1/audio/models', options);
}

export function listAudioVoices(filters = {}, options = {}) {
  const query = new URLSearchParams();
  for (const key of ['search', 'source', 'favorite', 'limit', 'cursor']) {
    if (filters[key] !== undefined && filters[key] !== null && filters[key] !== '') {
      query.set(key, String(filters[key]));
    }
  }
  const suffix = query.size ? `?${query}` : '';
  return requestJson(`/api/v1/audio/voices${suffix}`, options);
}

export function refreshAudioVoices(options = {}) {
  return requestJson('/api/v1/audio/voices/refresh', {
    ...options, method: 'POST', json: {},
  });
}

export function getAudioVoice(voiceRef, options = {}) {
  return requestJson(`/api/v1/audio/voices/${encodeURIComponent(voiceRef)}`, options);
}

export function setAudioVoiceFavorite(voiceRef, favorite, options = {}) {
  return requestJson(`/api/v1/audio/voices/${encodeURIComponent(voiceRef)}`, {
    ...options, method: 'PATCH', json: { favorite },
  });
}


export function listAudioOperationModels(operation, options = {}) {
  return requestJson(`/api/v1/audio/models?operation=${encodeURIComponent(operation)}`, options);
}

export function createAudioJob(input, options = {}) {
  return requestJson('/api/v1/audio/jobs', { ...options, method: 'POST', json: input });
}

export function cloneAudioVoice(input, options = {}) {
  return requestJson('/api/v1/audio/voices/clone', { ...options, method: 'POST', json: input });
}

export function getAudioJob(jobId, options = {}) {
  return requestJson(`/api/v1/audio/jobs/${encodeURIComponent(jobId)}`, options);
}

export function recoverAudioJob(jobId, options = {}) {
  return requestJson(`/api/v1/audio/jobs/${encodeURIComponent(jobId)}/recover`, { ...options, method: 'POST', json: {} });
}

export function cancelAudioJob(jobId, options = {}) {
  return requestJson(`/api/v1/audio/jobs/${encodeURIComponent(jobId)}/cancel`, { ...options, method: 'POST', json: {} });
}

export function listAudioRecords(filters = {}, options = {}) {
  const query = new URLSearchParams();
  for (const key of ['limit', 'before']) if (filters[key] !== undefined) query.set(key, String(filters[key]));
  return requestJson('/api/v1/audio/records' + (query.size ? `?${query}` : ''), options);
}

export function getAudioRecord(recordId, options = {}) {
  return requestJson(`/api/v1/audio/records/${encodeURIComponent(recordId)}`, options);
}

export async function uploadAudioSample(file, onStage) {
  const extensions = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4' };
  const extension = file.name?.split('.').at(-1)?.toLowerCase();
  const contentType = extensions[extension];
  if (!contentType || !file.size || file.size > 20 * 1024 * 1024) {
    throw new ApiError(400, 'AUDIO_SAMPLE_INVALID', '请选择不超过 20 MiB 的 MP3、WAV 或 M4A 文件。');
  }
  onStage?.('正在申请样本上传地址…');
  const init = await createAssetUpload({ filename: file.name, contentType, size: file.size });
  onStage?.('正在上传声音样本…');
  await putAssetBinaryViaRelay(init.uploadUrl, file, contentType);
  onStage?.('正在确认样本资产…');
  return completeAssetUpload(init.assetId);
}
