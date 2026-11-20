/** Each local resource owns one timer and one in-flight query. */
export function createResourcePoller({ onError, isVisible = () => !document.hidden } = {}) {
  const entries = new Map();
  let active = true;
  const current = (key, entry) => entries.get(key) === entry;
  const schedule = (key, entry, delay) => {
    clearTimeout(entry.timer);
    entry.delay = delay;
    if (!active || !isVisible() || delay <= 0 || !current(key, entry)) return;
    entry.timer = setTimeout(() => void run(key, entry), delay);
  };
  const run = async (key, entry) => {
    if (!active || !isVisible() || entry.controller || !current(key, entry)) return;
    const controller = new AbortController();
    entry.controller = controller;
    try {
      const value = await entry.load(controller.signal);
      if (controller.signal.aborted || !current(key, entry)) return;
      entry.onValue(value);
      const delay = Number(value.pollAfterMs);
      if (Number.isFinite(delay) && delay > 0) schedule(key, entry, delay);
      else entries.delete(key);
    } catch (error) {
      if (controller.signal.aborted || !current(key, entry)) return;
      onError?.(error, key);
      if (error.status === 429 && error.retryAfterMs > 0) schedule(key, entry, error.retryAfterMs);
      else entries.delete(key);
    } finally {
      if (entry.controller === controller) entry.controller = null;
    }
  };
  const stop = (key) => {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    clearTimeout(entry.timer);
    entry.controller?.abort();
  };
  return {
    watch(key, { load, onValue, pollAfterMs }) {
      stop(key);
      if (!Number.isFinite(pollAfterMs) || !(pollAfterMs > 0)) return;
      const entry = { load, onValue, timer: null, controller: null, delay: pollAfterMs };
      entries.set(key, entry);
      schedule(key, entry, pollAfterMs);
    },
    stop,
    stopAll() { for (const key of entries.keys()) stop(key); },
    setActive(value) {
      active = value;
      for (const [key, entry] of entries) {
        clearTimeout(entry.timer);
        if (!value) { entry.controller?.abort(); entry.controller = null; }
        else schedule(key, entry, entry.delay);
      }
    },
  };
}
