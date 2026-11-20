const BASE = '/api/v1/materials';

export class MaterialClientError extends Error {
  constructor(status, code, requestId = null, retryAfterMs = 0) {
    super(code);
    this.name = 'MaterialClientError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.retryAfterMs = retryAfterMs;
  }
}

export function retryAfterMilliseconds(value, now = Date.now()) {
  if (!value) return 0;
  if (/^\d+(?:\.\d+)?$/.test(value)) {
    const milliseconds = Number(value) * 1000;
    return Number.isFinite(milliseconds) ? Math.ceil(milliseconds) : 0;
  }
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}

/** The browser sends only the file to COS; no application relay or credential cookies. */
export function putFileDirect(uploadUrl, file, { signal, onProgress } = {}) {
  let url;
  try { url = new URL(uploadUrl); } catch { throw new MaterialClientError(0, 'COS_UPLOAD_URL_INVALID'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
      !/^[a-z0-9-]+\.cos\.[a-z0-9-]+\.myqcloud\.com$/i.test(url.hostname)) {
    throw new MaterialClientError(0, 'COS_UPLOAD_URL_INVALID');
  }
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const finish = (error) => {
      signal?.removeEventListener('abort', abort);
      if (error) reject(error); else resolve();
    };
    const abort = () => { xhr.abort(); finish(new DOMException('Upload aborted', 'AbortError')); };
    xhr.open('PUT', url.href);
    xhr.withCredentials = false;
    xhr.timeout = 120_000;
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(Math.round(event.loaded / event.total * 100));
    };
    xhr.onload = () => finish(xhr.status >= 200 && xhr.status < 300 ? null :
      new MaterialClientError(xhr.status, `COS_UPLOAD_HTTP_${xhr.status}`));
    xhr.onerror = () => finish(new MaterialClientError(0, 'COS_DIRECT_UPLOAD_CORS_OR_NETWORK'));
    xhr.ontimeout = () => finish(new MaterialClientError(0, 'COS_DIRECT_UPLOAD_TIMEOUT'));
    signal?.addEventListener('abort', abort, { once: true });
    xhr.send(file);
  });
}

export function createMaterialsClient({ fetcher = globalThis.fetch, putFile = putFileDirect } = {}) {
  const json = async (path, { method = 'GET', body, signal } = {}) => {
    let response;
    try {
      response = await fetcher(path, {
        method, credentials: 'include', signal,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw error;
      throw new MaterialClientError(0, 'NETWORK_RESULT_UNKNOWN');
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw new MaterialClientError(response.status,
        data?.error?.code || data?.code || `HTTP_${response.status}`,
        data?.error?.requestId || response.headers.get('x-request-id'),
        retryAfterMilliseconds(response.headers.get('retry-after')));
    }
    if (!data || typeof data !== 'object') throw new MaterialClientError(0, 'RESPONSE_INVALID');
    return data;
  };
  const route = (kind, id, suffix = '') => `${BASE}/${kind}/${encodeURIComponent(id)}${suffix}`;
  const page = (path, values, signal) => {
    const query = new URLSearchParams(Object.entries(values).filter(([, value]) => value !== null && value !== undefined && value !== ''));
    return json(`${path}?${query}`, { signal });
  };
  return {
    config: (signal) => json('/demo-api/config', { signal }),
    setMode: (mode, signal) => json('/demo-api/config', { method: 'POST', body: { mode }, signal }),
    me: (signal) => json('/api/v1/me', { signal }),
    signIn: (email, password, signal) => json('/api/auth/sign-in/email', { method: 'POST', body: { email, password }, signal }),
    signOut: (signal) => json('/api/auth/sign-out', { method: 'POST', body: {}, signal }),
    groups: (type, cursor, signal) => page(`${BASE}/groups`, { type, cursor, limit: 20 }, signal),
    group: (id, signal) => json(route('groups', id), { signal }),
    createGroup: (payload, signal) => json(`${BASE}/groups`, { method: 'POST', body: payload, signal }),
    renameGroup: (id, revision, name, signal) => json(route('groups', id), { method: 'PATCH', body: { revision, name }, signal }),
    syncGroup: (id, cursor, signal) => json(route('groups', id, '/sync'), { method: 'POST', body: cursor ? { cursor } : {}, signal }),
    materials: (groupId, cursor, signal) => page(route('groups', groupId, '/materials'), { cursor, limit: 20 }, signal),
    refreshMaterial: (id, signal) => json(route('items', id, '/refresh'), { method: 'POST', body: {}, signal }),
    deleteResource: (kind, id, payload, signal) => json(route(kind, id, '/delete'), { method: 'POST', body: payload, signal }),
    operation: (id, signal) => json(route('operations', id), { signal }),
    createAuthSession: (requestId, signal) => json(`${BASE}/auth-sessions`, {
      method: 'POST', body: { requestId, source: 'materials', returnTarget: 'materials' }, signal,
    }),
    authSession: (id, signal) => json(route('auth-sessions', id), { signal }),
    verifyAuthSession: (id, signal) => json(route('auth-sessions', id, '/refresh'), {
      method: 'POST', body: {}, signal,
    }),
    registerMaterial: (id, payload, signal) => json(route('groups', id, '/materials'), { method: 'POST', body: payload, signal }),
    async upload(file, { signal, onStage, onProgress } = {}) {
      onStage?.('permission');
      const init = await json('/api/v1/assets/uploads', { method: 'POST', signal,
        body: { filename: file.name || 'material.png', contentType: file.type, size: file.size } });
      signal?.throwIfAborted();
      onStage?.('uploading');
      await putFile(init.uploadUrl, file, { signal, onProgress });
      signal?.throwIfAborted();
      onStage?.('completing');
      const asset = await json(`/api/v1/assets/${encodeURIComponent(init.assetId)}/complete`, { method: 'POST', body: {}, signal });
      if (asset.status !== 'ready') throw new MaterialClientError(409, 'ASSET_NOT_READY');
      onStage?.('ready');
      return asset;
    },
  };
}
