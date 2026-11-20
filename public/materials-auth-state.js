import { MaterialClientError } from './materials-api.js';
import { createResourcePoller } from './materials-poll.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const STATES = new Set(['creating', 'pending', 'verifying', 'completed', 'failed', 'expired', 'unknown']);
const TERMINAL = new Set(['completed', 'failed', 'expired']);

export function readAuthView(value) {
  if (!value || !UUID.test(value.sessionId) || !STATES.has(value.state) ||
      !Number.isFinite(Date.parse(value.expiresAt)) || !Number.isFinite(value.pollAfterMs) ||
      value.pollAfterMs < 0 || value.pollAfterMs > 120_000 ||
      (value.groupId !== undefined && !UUID.test(value.groupId)) ||
      (value.errorCode !== null && (typeof value.errorCode !== 'string' || !/^[A-Z0-9_]{1,100}$/.test(value.errorCode)))) {
    throw new MaterialClientError(0, 'AUTH_RESPONSE_INVALID');
  }
  let launchUrl;
  if (value.launchUrl !== undefined) {
    let url; try { url = new URL(value.launchUrl); } catch { throw new MaterialClientError(0, 'AUTH_LAUNCH_INVALID'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        url.pathname !== `/api/v1/materials/auth-sessions/${value.sessionId}/launch`) {
      throw new MaterialClientError(0, 'AUTH_LAUNCH_INVALID');
    }
    if (value.state === 'pending' || value.state === 'unknown') launchUrl = url.href;
  }
  return { sessionId: value.sessionId, state: value.state, expiresAt: value.expiresAt,
    ...(launchUrl ? { launchUrl } : {}), ...(value.groupId ? { groupId: value.groupId } : {}),
    pollAfterMs: TERMINAL.has(value.state) ? 0 : value.pollAfterMs, errorCode: value.errorCode };
}

/** Auth state is server-owned. This controller never declares success from a scan or browser callback. */
export function createMaterialAuthController({ api, storage, onChange = () => {}, onError = () => {},
  onCompleted = () => {}, isVisible = () => true, now = Date.now, randomUUID = () => crypto.randomUUID() }) {
  let context = '', storageKey = '', generation = 0, view = null, requestId = null;
  let creating = false, querying = false, paused = false, closed = false, notified = null, errorCode = null, request, visible = isVisible();
  const poller = createResourcePoller({ isVisible, onError: fail });
  const snapshot = () => ({ view, requestId, creating, querying, paused, errorCode,
    locallyExpired: Boolean(view && Date.parse(view.expiresAt) <= now()),
    canCreate: Boolean(context && !creating && !querying && (!view || TERMINAL.has(view.state))),
  });
  const emit = () => onChange(snapshot());
  function fail(error) {
    if (error?.name === 'AbortError') return;
    errorCode = error?.code || 'AUTH_QUERY_FAILED'; emit(); onError(error);
  }
  const persist = () => {
    if (!storageKey) return;
    try { storage?.setItem(storageKey, JSON.stringify({ requestId, sessionId: view?.sessionId || null })); } catch {}
  };
  function watch() {
    poller.stopAll();
    if (!view || paused || !visible || TERMINAL.has(view.state) || Date.parse(view.expiresAt) <= now()) return;
    const captured = generation, id = view.sessionId;
    poller.watch(id, { pollAfterMs: view.pollAfterMs,
      load: (signal) => api.authSession(id, signal),
      onValue: (result) => { if (captured === generation && !closed) accept(result); },
    });
  }
  function accept(value) {
    const next = readAuthView(value);
    if (view && next.sessionId !== view.sessionId) throw new MaterialClientError(0, 'AUTH_SESSION_MISMATCH');
    if (view && TERMINAL.has(view.state) && next.state !== view.state) return;
    view = next; errorCode = null; persist(); emit();
    if (next.state === 'completed' && next.groupId && notified !== next.sessionId) {
      notified = next.sessionId; onCompleted(next);
    }
    watch();
  }
  function invalidate() {
    generation++; request?.abort(); request = null; poller.stopAll();
    view = null; requestId = null; creating = false; querying = false; paused = false; errorCode = null; notified = null;
  }
  async function query(id, verify = false) {
    if (!context || querying || creating || closed) return;
    poller.stopAll(); const captured = generation, controller = new AbortController(); request = controller;
    querying = true; emit();
    try {
      const value = await (verify ? api.verifyAuthSession(id, controller.signal) : api.authSession(id, controller.signal));
      if (captured === generation && !controller.signal.aborted && !closed) accept(value);
    } catch (error) { if (captured === generation && !controller.signal.aborted) fail(error); }
    finally {
      if (captured === generation) { querying = false; if (request === controller) request = null; emit(); }
    }
  }
  return {
    snapshot,
    setContext(key, persistenceKey) {
      if (context === key && storageKey === persistenceKey) return;
      invalidate(); context = key; storageKey = key ? persistenceKey : ''; emit();
      if (!key) return;
      let saved;
      try { saved = JSON.parse(storage?.getItem(storageKey) || 'null'); } catch {}
      if (UUID.test(saved?.requestId)) requestId = saved.requestId;
      if (UUID.test(saved?.sessionId)) void query(saved.sessionId);
      else emit();
    },
    clear() { invalidate(); context = ''; storageKey = ''; emit(); },
    async create(consented) {
      if (!consented) { fail(new MaterialClientError(400, 'AUTH_CONSENT_REQUIRED')); return; }
      if (!snapshot().canCreate || closed) return;
      if (view && TERMINAL.has(view.state)) { view = null; requestId = null; notified = null; paused = false; }
      requestId ||= randomUUID(); persist(); errorCode = null;
      const captured = generation, controller = new AbortController(); request = controller; creating = true; emit();
      try {
        const value = await api.createAuthSession(requestId, controller.signal);
        if (captured === generation && !controller.signal.aborted && !closed) accept(value);
      } catch (error) { if (captured === generation && !controller.signal.aborted) fail(error); }
      finally {
        if (captured === generation) { creating = false; if (request === controller) request = null; emit(); }
      }
    },
    refresh() { if (view) return query(view.sessionId); },
    verify() { if (view && ['pending', 'unknown'].includes(view.state)) return query(view.sessionId, true); },
    setPaused(value) { paused = value; poller.setActive(visible && !paused); if (value) poller.stopAll(); else watch(); emit(); },
    setVisible(value) { visible = value; poller.setActive(value && !paused); if (value && !paused) watch(); },
    tick() { if (view && Date.parse(view.expiresAt) <= now()) poller.stopAll(); emit(); },
    close() { closed = true; invalidate(); emit(); },
  };
}
