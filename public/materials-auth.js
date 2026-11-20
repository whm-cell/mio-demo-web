import { createMaterialAuthController } from './materials-auth-state.js';
import { authQrSvg } from './materials-auth-qr.js';

const LABELS = { creating: '正在创建', pending: '等待本人扫码', verifying: '服务端复核中',
  completed: '服务端已确认认证完成', failed: '认证未完成', expired: '会话已过期', unknown: '结果未知，保留原会话' };

/** Small acceptance-panel adapter; callbacks never supply a group identity to the backend. */
export function mountMaterialAuthPanel({ root, api, run, onError, onCompleted }) {
  const el = Object.fromEntries([...root.querySelectorAll('[id]')].map((node) => [node.id, node]));
  let enabled = false, parentBusy = false, current = null, renderedLaunch = null, lastKey = '', consentResetFor = null;
  const controller = createMaterialAuthController({ api, storage: window.sessionStorage,
    onChange: render, onError, onCompleted, isVisible: () => !document.hidden,
  });
  function render(snapshot) {
    current = snapshot;
    const view = snapshot.view;
    if (view && ['completed', 'failed', 'expired'].includes(view.state) && consentResetFor !== view.sessionId) {
      el['material-auth-consent'].checked = false; consentResetFor = view.sessionId;
    }
    const busy = parentBusy || snapshot.creating || snapshot.querying;
    el['material-auth-start'].disabled = !enabled || busy || !snapshot.canCreate || !el['material-auth-consent'].checked;
    el['material-auth-start'].textContent = snapshot.creating ? '正在创建原会话…' : !view && snapshot.requestId ? '重试原创建请求' : view && !['completed', 'failed', 'expired'].includes(view.state) ? '保留当前认证会话' : view ? '创建新的认证会话' : '创建本人认证二维码';
    el['material-auth-refresh'].disabled = !enabled || busy || !view;
    el['material-auth-verify'].disabled = !enabled || busy || !view || !['pending', 'unknown'].includes(view.state);
    el['material-auth-pause'].disabled = !view || busy || ['completed', 'failed', 'expired'].includes(view.state);
    el['material-auth-pause'].textContent = snapshot.paused ? '恢复状态轮询' : '停止本页轮询';
    el['material-auth-consent'].disabled = !enabled || busy || Boolean(view && !['completed', 'failed', 'expired'].includes(view.state));
    el['material-auth-state'].textContent = view ? LABELS[view.state] : snapshot.requestId ? '原创建请求待核对' : '尚未创建认证会话';
    el['material-auth-state'].className = `pill pill-${view?.state === 'completed' ? 'success' : view?.state === 'failed' ? 'danger' : 'muted'}`;
    el['material-auth-error'].textContent = snapshot.errorCode || view?.errorCode || '';
    el['material-auth-error'].classList.toggle('hidden', !el['material-auth-error'].textContent);
    el['material-auth-result'].classList.toggle('hidden', !view?.groupId || view.state !== 'completed');
    if (view?.groupId && view.state === 'completed') el['material-auth-result'].textContent = `认证结果已归属当前用户。组 ${view.groupId}；可在真人列表命名。`;
    if (view) {
      const remaining = Math.max(0, Math.ceil((Date.parse(view.expiresAt) - Date.now()) / 1000));
      el['material-auth-expiry'].textContent = remaining > 0 ? `本地有效期剩余 ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')} · ${new Date(view.expiresAt).toLocaleTimeString('zh-CN', { hour12: false })} 到期` : '本地倒计时已结束，请查询原会话核对服务端状态。';
      const limited = snapshot.errorCode === 'AUTH_QUERY_LIMITED' || view.errorCode === 'AUTH_QUERY_LIMITED';
      el['material-auth-hint'].textContent = limited ? '复核受频率或次数限制；保留原会话，稍后可再查询，持续受限需人工核对。不自动重新创建或自动复核。' : view.state === 'unknown' ? '可查询本地状态，或显式复核原会话。如仍有有效二维码，可由本人继续使用；无二维码时需人工核对，不自动新建。' : view.state === 'completed' ? '二维码已清除；成功来自后端持久状态。删组不代表撤销第三方授权。' : snapshot.paused ? '本页已停止轮询，远端认证可能仍继续；可查询本地状态。' : '自动轮询只读取本地状态；“复核原会话”才请求后端核对原认证结果。手机扫码或回调跳转本身不代表认证成功。';
    } else {
      el['material-auth-expiry'].textContent = '认证会话有效期 20 分钟。';
      el['material-auth-hint'].textContent = snapshot.requestId ? '创建响应未知。点击“重试原创建请求”会沿用同一 requestId，不自动新建。' : '先确认测试说明，再由本人主动创建二维码。页面加载、刷新和切换分组不会自动创建会话。';
    }
    const launch = ['pending', 'unknown'].includes(view?.state) && !snapshot.locallyExpired ? view.launchUrl : null;
    if (launch !== renderedLaunch) {
      el['material-auth-qr'].replaceChildren();
      el['material-auth-open'].removeAttribute('href');
      renderedLaunch = launch;
      if (launch) {
        // The QR SVG contains only library-generated path data, not interpolated user text.
        el['material-auth-qr'].innerHTML = authQrSvg(launch);
        el['material-auth-open'].href = launch;
      }
    }
    el['material-auth-launch'].classList.toggle('hidden', !launch);
  }
  el['material-auth-consent'].addEventListener('change', () => render(controller.snapshot()));
  el['material-auth-start'].addEventListener('click', () => void run(() => controller.create(el['material-auth-consent'].checked)));
  el['material-auth-refresh'].addEventListener('click', () => void run(() => controller.refresh()));
  el['material-auth-verify'].addEventListener('click', () => void run(() => controller.verify()));
  el['material-auth-pause'].addEventListener('click', () => controller.setPaused(!current?.paused));
  let timer = setInterval(() => controller.tick(), 1000);
  render(controller.snapshot());
  return {
    setContext(key, persistenceKey) {
      enabled = Boolean(key);
      if (key !== lastKey) { el['material-auth-consent'].checked = false; lastKey = key; consentResetFor = null; }
      controller.setContext(key, persistenceKey); render(controller.snapshot());
    },
    setBusy(value) { parentBusy = value; render(controller.snapshot()); },
    setVisible(value) {
      if (!value) { clearInterval(timer); timer = null; }
      else if (timer === null) timer = setInterval(() => controller.tick(), 1000);
      controller.setVisible(value);
    },
    clear() { enabled = false; lastKey = ''; consentResetFor = null; el['material-auth-consent'].checked = false; controller.clear(); },
    close() { clearInterval(timer); controller.close(); },
  };
}
