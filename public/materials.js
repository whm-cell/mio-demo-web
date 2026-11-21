import { createMaterialsClient, MaterialClientError } from './materials-api.js';
import { createResourcePoller } from './materials-poll.js';
import { mountMaterialAuthPanel } from './materials-auth.js';

const api = createMaterialsClient();
const el = Object.fromEntries([...document.querySelectorAll('[id]')].map((node) => [node.id, node]));
const state = {
  config: null, me: null, key: '', epoch: 0, controller: new AbortController(),
  contextController: null, contextVersion: 0, busy: false, closed: false,
  groups: new Map(), groupCursor: null, group: null, items: new Map(), itemCursor: null,
  syncCursor: null, operations: new Map(), createIntent: null, registerIntent: null, uploadedAssetId: null, authCompletedGroupId: null,
  deleteTarget: null, deleteRequestIds: new Map(), confirmedDeletes: { groups: new Set(), items: new Set() },
};
let authPanel;
const labels = {
  ready: '就绪', creating: '创建中', deleting: '删除中', deleted: '已移除', failed: '失败',
  unknown: '结果未知，需核对', registering: '登记中', processing: '审核中', active: '可用',
  rejected: '已拒绝', succeeded: '已完成', unqueried: '尚未查询',
};
const stages = ['permission', 'uploading', 'completing', 'ready', 'registering', 'reviewing'];
const stageLabels = ['正在申请上传权限…', '浏览器正在直接上传 COS…', '正在 complete 确认原件…', '原件已 ready，可提交素材登记。', '正在登记远程素材…', '已提交，请以服务端审核状态为准。'];
const materialPoller = createResourcePoller({ onError: handleError });
const operationPoller = createResourcePoller({ onError: handleError });

function notice(message, error = false) {
  el.notice.textContent = message;
  el.notice.dataset.error = String(error);
  el.notice.classList.toggle('hidden', !message);
}
function errorNotice(message, error) {
  notice(`${message} ${error?.code || 'CLIENT_ERROR'}${error?.requestId ? ` · requestId: ${error.requestId}` : ''}`, true);
}
function handleError(error) {
  if (error?.name === 'AbortError') return;
  if (error?.status === 401) {
    clearData(); state.me = null; state.key = ''; renderIdentity();
  }
  const code = error?.code || 'CLIENT_ERROR';
  const hints = {
    COS_DIRECT_UPLOAD_CORS_OR_NETWORK: '浏览器未能直接上传 COS。请检查当前页面 Origin 的 COS CORS 配置或网络；不会改走应用中继。',
    COS_DIRECT_UPLOAD_TIMEOUT: '直传超时，尚未确认原件。请核对网络后重新选择文件。',
    NETWORK_RESULT_UNKNOWN: '请求结果待核对。不会自动重复创建；可用相同输入重试以取回原操作。',
    CONTEXT_CHANGED: '账号会话或后端已变化，已清空旧数据。请在当前上下文重新操作。',
    MATERIAL_IMAGE_INVALID: '图片未满足素材规格，原件仍保留。',
    RESOURCE_IN_USE: '资源仍有素材或在途引用，暂时不能移除。',
  };
  errorNotice(hints[code] || '操作未完成。', error);
}
function clearData() {
  state.epoch += 1;
  state.controller.abort(); state.controller = new AbortController();
  materialPoller.stopAll(); operationPoller.stopAll();
  authPanel?.clear(); state.authCompletedGroupId = null;
  state.groups.clear(); state.items.clear(); state.operations.clear();
  state.confirmedDeletes.groups.clear(); state.confirmedDeletes.items.clear();
  state.group = null; state.groupCursor = null; state.itemCursor = null; state.syncCursor = null;
  state.createIntent = null; state.registerIntent = null; state.deleteRequestIds.clear(); state.uploadedAssetId = null;
  el['source-asset-id'].value = ''; el['material-name'].value = ''; el['image-file'].value = '';
  el['new-group-name'].value = ''; el['upload-progress'].classList.add('hidden');
  closeDeleteDialog(); setStage(null); notice('');
  renderGroups(); renderGroup(); renderOperations();
}
function renderIdentity() {
  const me = state.me;
  el.identity.textContent = me ? `当前用户 ${me.userId}` : '请登录后使用素材库。';
  el['login-form'].classList.toggle('hidden', Boolean(me));
  el.logout.classList.toggle('hidden', !me);
  el.mode.value = state.config?.mode || 'sandbox';
  const cfg = state.config;
  el.health.textContent = cfg ? `${cfg.mode === 'dev' ? '真实 Dev' : '模拟 Sandbox'} · ${cfg.health?.ready ? '后端就绪' : '后端未就绪'} · ${cfg.upstreamOrigin}` : '后端不可达';
  authPanel?.setContext(state.key, me ? `mio.materials.auth:${cfg?.mode}:${cfg?.upstreamOrigin}:${me.userId}` : '');
  updateButtons();
}
function updateButtons() {
  const loggedIn = Boolean(state.me);
  for (const button of document.querySelectorAll('button')) {
    if (button.closest('#delete-dialog') || button.closest('[data-material-auth]')) continue;
    const authControl = Boolean(button.closest('#login-form')) || button.id === 'check-session';
    button.disabled = state.busy || (!loggedIn && !authControl);
  }
  el.mode.disabled = state.busy;
  el['group-type'].disabled = state.busy || !loggedIn;
  el['confirm-delete'].disabled = state.busy || !loggedIn;
  el['confirm-cascade-delete'].disabled = state.busy || !loggedIn;
  el['create-group-form'].classList.toggle('hidden', el['group-type'].value !== 'aigc');
  const groupReady = state.group?.state === 'ready';
  for (const id of ['rename-form', 'upload-form', 'register-form']) {
    for (const input of el[id].querySelectorAll('button,input')) input.disabled = state.busy || !groupReady;
  }
  el['sync-group'].disabled = state.busy || !groupReady;
  el['sync-next'].disabled = state.busy || !groupReady;
  authPanel?.setBusy(state.busy);
}
async function refreshContext() {
  state.contextController?.abort();
  const controller = new AbortController(); state.contextController = controller;
  const version = ++state.contextVersion;
  const config = await api.config(controller.signal);
  let me = null;
  try { me = await api.me(controller.signal); } catch (error) { if (error.status !== 401) throw error; }
  if (state.closed || version !== state.contextVersion) return false;
  const key = me ? `${config.mode}:${config.upstreamOrigin}:${me.userId}:${me.sessionId}` : '';
  const changed = state.key !== key || state.config?.mode !== config.mode || state.config?.upstreamOrigin !== config.upstreamOrigin;
  if (changed) clearData();
  state.config = config; state.me = me; state.key = key; renderIdentity();
  if (changed && me) { restoreOperations(); await loadGroups(); }
  return changed;
}
async function action(work, { needsLogin = true, checkContext = true } = {}) {
  if (state.busy) return;
  state.busy = true; updateButtons();
  try {
    const previousKey = state.key;
    if (checkContext) {
      await refreshContext();
      if (previousKey && previousKey !== state.key) throw new MaterialClientError(409, 'CONTEXT_CHANGED');
    }
    if (needsLogin && !state.me) throw new MaterialClientError(401, 'UNAUTHORIZED');
    const epoch = state.epoch;
    await work(state.controller.signal, () => epoch === state.epoch && !state.closed);
  } catch (error) { handleError(error); }
  finally {
    state.busy = false; updateButtons();
    materialPoller.setActive(!document.hidden); operationPoller.setActive(!document.hidden);
    authPanel?.setVisible(!document.hidden);
    if (state.authCompletedGroupId) void showAuthCompletedGroup();
  }
}
function node(tag, text, className = '') {
  const value = document.createElement(tag); value.textContent = text; value.className = className; return value;
}
function button(text, handler, className = 'btn btn-secondary btn-xs') {
  const value = node('button', text, className); value.type = 'button'; value.addEventListener('click', handler); return value;
}
function badge(value) {
  return node('span', labels[value] || value, `pill pill-${value === 'active' || value === 'ready' || value === 'succeeded' ? 'success' : value === 'rejected' || value === 'failed' ? 'danger' : 'muted'}`);
}
async function loadGroups(append = false) {
  const epoch = state.epoch;
  const result = await api.groups(el['group-type'].value, append ? state.groupCursor : null, state.controller.signal);
  if (epoch !== state.epoch) return;
  if (!Array.isArray(result.items)) throw new MaterialClientError(0, 'RESPONSE_INVALID');
  if (!append) state.groups.clear();
  for (const group of result.items) {
    if (!state.confirmedDeletes.groups.has(group.groupId)) state.groups.set(group.groupId, group);
  }
  state.groupCursor = result.nextCursor; renderGroups();
}
function renderGroups() {
  el.groups.replaceChildren();
  for (const group of state.groups.values()) {
    const entry = button('', () => void action(() => selectGroup(group.groupId)), 'btn btn-secondary group-button');
    entry.setAttribute('aria-current', String(state.group?.groupId === group.groupId));
    entry.append(node('span', group.name), node('span', `${group.materialCount} 张 · ${labels[group.state] || group.state}`, 'group-caption'));
    el.groups.append(entry);
  }
  el['groups-hint'].textContent = state.groups.size ? '只读本地分页，不触发远端同步。' : state.me ? '暂无已登记的素材组。' : '登录后查看本地登记的素材组。';
  el['more-groups'].classList.toggle('hidden', !state.groupCursor);
}
async function selectGroup(id) {
  closeDeleteDialog();
  const epoch = state.epoch;
  const group = await api.group(id, state.controller.signal);
  if (epoch !== state.epoch || state.confirmedDeletes.groups.has(id)) return;
  materialPoller.stopAll(); state.group = group; state.items.clear(); state.itemCursor = null; state.syncCursor = null;
  state.registerIntent = null; state.uploadedAssetId = null; el['source-asset-id'].value = ''; el['image-file'].value = ''; setStage(null);
  el['sync-summary'].textContent = '每次只同步一批，不自动扫描其他组。';
  renderGroup(); renderGroups(); await loadMaterials();
}
function renderGroup() {
  const group = state.group;
  el['group-detail'].classList.toggle('hidden', !group);
  el['empty-selection'].classList.toggle('hidden', Boolean(group));
  if (!group) { el.materials.replaceChildren(); return; }
  el['group-name'].textContent = group.name; el['group-id'].textContent = group.groupId;
  el['group-state'].replaceWith(Object.assign(badge(group.state), { id: 'group-state' }));
  el['group-state'] = document.getElementById('group-state');
  el['group-summary'].textContent = `${group.type === 'real' ? '真人' : 'AIGC'} · 认证 ${group.authStatus} · ${group.materialCount} 张 · revision ${group.revision} · 最近同步 ${group.lastSyncedAt || '暂无'}${group.lastSyncErrorCode ? ` · ${group.lastSyncErrorCode}` : ''}`;
  el['rename-name'].value = group.name; el['sync-next'].classList.toggle('hidden', !state.syncCursor); updateButtons();
}
async function loadMaterials(append = false) {
  const id = state.group?.groupId; if (!id) return;
  const epoch = state.epoch;
  const result = await api.materials(id, append ? state.itemCursor : null, state.controller.signal);
  if (epoch !== state.epoch || state.group?.groupId !== id) return;
  if (!Array.isArray(result.items)) throw new MaterialClientError(0, 'RESPONSE_INVALID');
  if (!append) { state.items.clear(); materialPoller.stopAll(); }
  for (const item of result.items) {
    if (state.confirmedDeletes.items.has(item.materialId)) continue;
    state.items.set(item.materialId, item); watchMaterial(item);
  }
  state.itemCursor = result.nextCursor; renderMaterials();
}
async function refreshSelectedGroup(signal, current) {
  const id = state.group?.groupId; if (!id) return;
  try {
    const group = await api.group(id, signal); if (!current() || state.group?.groupId !== id) return;
    state.group = group.state === 'deleted' ? null : group; renderGroup();
    if (state.group) await loadMaterials();
  } catch (error) {
    if (error.status !== 404) throw error;
    if (current()) { state.group = null; state.items.clear(); materialPoller.stopAll(); renderGroup(); }
  }
}
function watchMaterial(item) {
  const epoch = state.epoch;
  materialPoller.watch(item.materialId, {
    pollAfterMs: item.pollAfterMs,
    load: (signal) => api.refreshMaterial(item.materialId, signal),
    onValue: (value) => {
      if (epoch !== state.epoch) return;
      state.items.set(value.materialId, value); renderMaterials();
    },
  });
}
function renderMaterials() {
  el.materials.replaceChildren();
  for (const item of state.items.values()) {
    const card = node('article', '', 'material-card');
    card.append(node('h3', item.name || '未命名素材'), badge(item.state), node('p', item.materialId, 'mono tiny muted'));
    if (item.previewUrl) {
      let url; try { url = new URL(item.previewUrl); } catch { url = null; }
      if (url?.protocol === 'https:') {
        const image = document.createElement('img'); image.className = 'material-preview'; image.src = url.href;
        image.referrerPolicy = 'no-referrer'; image.alt = item.name || '素材预览'; image.loading = 'lazy'; card.append(image);
      }
    }
    card.append(node('p', item.sourceAssetId ? `原件 ${item.sourceAssetId}` : '远端已有素材，本地未关联原件', 'tiny muted'));
    if (item.errorCode) card.append(node('p', item.errorCode, 'small error-text'));
    const actions = node('div', '', 'row-actions');
    actions.append(button('复核审核状态', () => void action(async (signal, current) => {
      materialPoller.stop(item.materialId);
      const value = await api.refreshMaterial(item.materialId, signal);
      if (!current() || state.group?.groupId !== item.groupId || state.confirmedDeletes.items.has(item.materialId)) return;
      state.items.set(value.materialId, value); watchMaterial(value); renderMaterials();
    })), button('移除…', () => openDelete('items', item), 'btn btn-danger btn-xs'));
    card.append(actions); el.materials.append(card);
  }
  el['items-hint'].textContent = state.items.size ? '审核轮询按服务端建议间隔进行，页面隐藏时暂停。' : '本地暂无素材，可上传原图登记或显式同步远端。';
  el['more-materials'].classList.toggle('hidden', !state.itemCursor); updateButtons();
}
function operationStorageKey() { return `mio.materials.operations:${state.config?.mode}:${state.me?.userId}`; }
function rememberOperations() {
  try { sessionStorage.setItem(operationStorageKey(), JSON.stringify([...state.operations.keys()].slice(-20))); } catch {}
}
function restoreOperations() {
  try {
    const ids = JSON.parse(sessionStorage.getItem(operationStorageKey()) || '[]');
    if (Array.isArray(ids)) for (const id of ids.slice(-20)) if (typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)) state.operations.set(id, { operationId: id, state: 'unqueried' });
  } catch {}
  renderOperations();
}
function trackOperation(operation) {
  if (!operation?.operationId) return;
  state.operations.set(operation.operationId, operation); rememberOperations(); renderOperations();
  const epoch = state.epoch;
  operationPoller.watch(operation.operationId, {
    pollAfterMs: operation.pollAfterMs,
    load: (signal) => api.operation(operation.operationId, signal),
    onValue: (value) => {
      if (epoch !== state.epoch || value.operationId !== operation.operationId) return;
      state.operations.set(value.operationId, value); renderOperations();
      if (value.state !== operation.state) renderDeleteOperation(value);
    },
  });
}
function renderOperations() {
  el.operations.replaceChildren();
  for (const op of [...state.operations.values()].reverse()) {
    const card = node('div', '', 'operation-card');
    card.append(badge(op.state), node('p', op.operationId, 'mono tiny muted'));
    if (op.errorCode) card.append(node('p', op.errorCode));
    if (op.resultLocalId) card.append(node('p', `本地结果 ${op.resultLocalId}`, 'mono tiny muted'));
    card.append(button('查询原操作', () => void action(async (signal, current) => {
      operationPoller.stop(op.operationId);
      const value = await api.operation(op.operationId, signal); if (!current()) return;
      if (value.operationId !== op.operationId) throw new MaterialClientError(0, 'RESPONSE_INVALID');
      trackOperation(value);
      if (renderDeleteOperation(value)) return;
      await loadGroups();
      await refreshSelectedGroup(signal, current);
    })));
    el.operations.append(card);
  }
  if (!state.operations.size) el.operations.append(node('p', '暂无操作。', 'small muted'));
  updateButtons();
}
function setStage(stage) {
  const index = stages.indexOf(stage);
  const includesUpload = Boolean(index < 4 || (state.uploadedAssetId && state.uploadedAssetId === el['source-asset-id'].value.trim()));
  for (const entry of el['upload-stages'].children) {
    const position = stages.indexOf(entry.dataset.stage);
    entry.dataset.current = String(position === index);
    entry.dataset.done = String(index >= 0 && position < index && (position >= 4 || includesUpload));
  }
  el['upload-status'].textContent = index >= 0 ? stageLabels[index] : '文件直接从浏览器传到 COS，失败时不会改走应用中继。';
}
function closeDeleteDialog() {
  const dialog = el['delete-dialog'];
  state.deleteTarget = null;
  if (dialog.open) dialog.close();
  dialog.returnValue = '';
  el['delete-target'].textContent = '';
  el['delete-cascade-warning'].textContent = '';
  el['delete-count'].textContent = '';
}
function renderDeleteStep(cascade) {
  el['delete-heading'].textContent = cascade ? '确认永久删除整组' : '确认移除范围';
  el['delete-dialog'].setAttribute('aria-describedby', cascade ? 'delete-cascade-warning delete-count delete-impact' : 'delete-target delete-impact');
  el['delete-options'].classList.toggle('hidden', cascade);
  el['delete-cascade-warning'].classList.toggle('hidden', !cascade);
  el['confirm-delete'].classList.toggle('hidden', cascade);
  el['confirm-cascade-delete'].classList.toggle('hidden', !cascade);
}
function openDelete(kind, resource) {
  const dialog = el['delete-dialog'];
  if (state.busy || !state.group || !resource || dialog.open) return;
  const isGroup = kind === 'groups';
  const id = isGroup ? resource.groupId : resource.materialId;
  const name = resource.name || id;
  state.deleteTarget = { kind, id, revision: resource.revision, groupId: state.group.groupId, cascade: false };
  dialog.returnValue = '';
  el['delete-target'].textContent = `${isGroup ? '素材组' : '素材'}「${name}」`;
  el['delete-upstream-label'].textContent = isGroup ? '永久删除远程素材组及组内全部远程素材' : '同时删除远端资源（不可逆）';
  el['delete-local-hint'].classList.toggle('hidden', !isGroup);
  el['delete-count'].classList.toggle('hidden', !isGroup);
  el['delete-count'].textContent = isGroup ? `本地登记素材 ${resource.materialCount} 张` : '';
  el['delete-cascade-warning'].textContent = isGroup ? `永久删除远程素材组「${name}」？该组及删除时组内的全部远程素材都会被永久删除，包括尚未显示在 Mio 中的素材。删除后无法恢复。` : '';
  el['delete-local'].checked = true;
  el['confirm-delete'].textContent = '确认执行';
  renderDeleteStep(false);
  dialog.showModal();
}
function removeDeletedResource(kind, id, scope) {
  // A read can finish after the operation poll has confirmed deletion.
  state.confirmedDeletes[kind].add(id);
  if (kind === 'groups') {
    state.groups.delete(id);
    if (state.group?.groupId === id) {
      closeDeleteDialog(); state.group = null; state.items.clear(); materialPoller.stopAll(); renderGroup();
    }
    renderGroups(); updateButtons();
  } else {
    materialPoller.stop(id);
    if (state.items.delete(id) && state.group) {
      const group = { ...state.group, materialCount: Math.max(0, state.group.materialCount - 1) };
      state.group = group;
      if (state.groups.has(group.groupId)) state.groups.set(group.groupId, group);
      renderGroup(); renderGroups();
    }
    renderMaterials();
  }
  notice(scope === 'local' ? '已完成本地移除，远端资源和 COS 原件保留。' : '远程删除已完成，COS 原件保留。');
}
function renderDeleteOperation(operation) {
  const isGroup = operation.kind === 'delete_group_upstream';
  if (!isGroup && operation.kind !== 'delete_material_upstream') return false;
  if (operation.state === 'succeeded' && operation.resultLocalId) {
    removeDeletedResource(isGroup ? 'groups' : 'items', operation.resultLocalId, 'upstream');
  } else if (operation.state === 'failed') {
    errorNotice('删除失败。', { code: operation.errorCode || 'MATERIAL_OPERATION_FAILED' });
  } else if (operation.state === 'deleting') {
    notice('删除尚未完成，请查询原操作。');
  } else {
    notice('删除结果未知，请查询原操作。', true);
  }
  return true;
}
function handleDeleteError(error) {
  if (error?.name === 'AbortError' || error?.status === 401) { handleError(error); return; }
  const uncertain = error.status === 0 || error.status >= 500 || error.code === 'UPSTREAM_RESULT_UNKNOWN';
  errorNotice(uncertain ? '删除结果未知。请核对资源状态；重试时需再次确认。' : '删除失败。', error);
}
function submitDelete(scope, confirmCascade = false) {
  const target = state.deleteTarget;
  if (!el['delete-dialog'].open || !target || state.busy) return;
  closeDeleteDialog();
  void action(async (signal, current) => {
    const { kind, id, revision, groupId } = target;
    const isGroup = kind === 'groups';
    const resource = isGroup ? state.group : state.items.get(id);
    if (state.group?.groupId !== groupId || resource?.revision !== revision) {
      notice('删除目标已变化，请重新确认。', true);
      return;
    }
    const signature = `${kind}:${id}:${revision}:${scope}`;
    if (!state.deleteRequestIds.has(signature)) state.deleteRequestIds.set(signature, crypto.randomUUID());
    const payload = { requestId: state.deleteRequestIds.get(signature), revision, scope, ...(confirmCascade ? { confirmCascade: true } : {}) };
    let result;
    try { result = await api.deleteResource(kind, id, payload, signal); }
    catch (error) { if (current()) handleDeleteError(error); return; }
    if (!current()) return;
    if (scope === 'local') {
      const deleted = isGroup ? result.group : result.material;
      if (deleted?.state === 'deleted' && (isGroup ? deleted.groupId : deleted.materialId) === id) removeDeletedResource(kind, id, scope);
      else handleDeleteError(new MaterialClientError(0, 'RESPONSE_INVALID'));
      return;
    }
    const operation = result.operation;
    const expectedKind = isGroup ? 'delete_group_upstream' : 'delete_material_upstream';
    if (!operation?.operationId || operation.kind !== expectedKind || (operation.state === 'succeeded' && operation.resultLocalId !== id)) {
      handleDeleteError(new MaterialClientError(0, 'RESPONSE_INVALID'));
      return;
    }
    trackOperation(operation);
    renderDeleteOperation(operation);
  });
}
async function syncGroup(next, signal, current) {
  const result = await api.syncGroup(state.group.groupId, next ? state.syncCursor : null, signal);
  if (!current()) return;
  state.syncCursor = result.nextCursor;
  el['sync-summary'].textContent = `本批同步已返回，${result.syncedCount} 条。${result.nextCursor ? '还有下一批，需显式继续。' : '本轮分页结束。'}`;
  state.group = result.group;
  renderGroup(); await loadMaterials(); await loadGroups();
}

async function showAuthCompletedGroup() {
  if (state.busy || !state.authCompletedGroupId) return;
  const groupId = state.authCompletedGroupId; state.authCompletedGroupId = null;
  await action(async () => { el['group-type'].value = 'real'; await loadGroups(); await selectGroup(groupId); });
}
authPanel = mountMaterialAuthPanel({ root: el['material-auth-panel'], api, run: action, onError: handleError,
  onCompleted: (view) => { state.authCompletedGroupId = view.groupId; void showAuthCompletedGroup(); },
});

el['check-session'].addEventListener('click', () => void action(() => {}, { needsLogin: false }));
el['login-form'].addEventListener('submit', (event) => {
  event.preventDefault();
  const email = el.email.value.trim(), password = el.password.value; el.password.value = '';
  void action(async (signal) => { await api.signIn(email, password, signal); await refreshContext(); }, { needsLogin: false, checkContext: false });
});
el.logout.addEventListener('click', () => void action(async (signal) => {
  await api.signOut(signal); clearData(); state.me = null; state.key = ''; renderIdentity();
}));
el.mode.addEventListener('change', () => {
  const mode = el.mode.value;
  clearData(); state.me = null; state.key = ''; renderIdentity();
  void action(async (signal) => { await api.setMode(mode, signal); await refreshContext(); }, { needsLogin: false, checkContext: false });
});
el['group-type'].addEventListener('change', () => {
  closeDeleteDialog();
  void action(async () => { materialPoller.stopAll(); state.group = null; renderGroup(); await loadGroups(); });
});
el['reload-groups'].addEventListener('click', () => void action(() => loadGroups()));
el['more-groups'].addEventListener('click', () => void action(() => loadGroups(true)));
el['reload-materials'].addEventListener('click', () => void action(() => loadMaterials()));
el['more-materials'].addEventListener('click', () => void action(() => loadMaterials(true)));
el['create-group-form'].addEventListener('submit', (event) => {
  event.preventDefault(); const name = el['new-group-name'].value.trim(); if (!name) return;
  void action(async (signal, current) => {
    if (state.createIntent?.name !== name) state.createIntent = { requestId: crypto.randomUUID(), type: 'aigc', name };
    const result = await api.createGroup(state.createIntent, signal); if (!current()) return;
    if (!result.operation?.operationId) throw new MaterialClientError(0, 'RESPONSE_INVALID');
    trackOperation(result.operation);
    if (result.operation.state === 'failed') throw new MaterialClientError(409, result.operation.errorCode || 'MATERIAL_OPERATION_FAILED');
    const group = result.group;
    notice(group ? 'AIGC 组已创建。' : result.operation.state === 'unknown' ? '结果未知，保留原操作待核对。' : '建组请求已受理，请查询原操作。');
    if (group?.state === 'ready') { state.createIntent = null; el['new-group-name'].value = ''; }
    await loadGroups(); if (group?.state === 'ready') await selectGroup(group.groupId);
  });
});
el['rename-form'].addEventListener('submit', (event) => {
  event.preventDefault(); const name = el['rename-name'].value.trim();
  void action(async (signal, current) => {
    const result = await api.renameGroup(state.group.groupId, state.group.revision, name, signal);
    if (!current()) return;
    state.group = result; renderGroup(); await loadGroups(); notice('远端与本地组名已确认保存。');
  });
});
el['sync-group'].addEventListener('click', () => void action((signal, current) => syncGroup(false, signal, current)));
el['sync-next'].addEventListener('click', () => void action((signal, current) => syncGroup(true, signal, current)));
el['remove-group'].addEventListener('click', () => openDelete('groups', state.group));
el['cancel-delete'].addEventListener('click', closeDeleteDialog);
el['delete-dialog'].addEventListener('close', closeDeleteDialog);
for (const radio of [el['delete-local'], el['delete-upstream']]) {
  radio.addEventListener('change', () => {
    el['confirm-delete'].textContent = el['delete-upstream'].checked && state.deleteTarget?.kind === 'groups' ? '继续' : '确认执行';
  });
}
el['confirm-delete'].addEventListener('click', (event) => {
  const target = state.deleteTarget;
  if (!event.isTrusted || !el['delete-dialog'].open || !target || target.cascade || state.busy) return;
  const scope = el['delete-upstream'].checked ? 'upstream' : 'local';
  if (target.kind === 'groups' && scope === 'upstream') {
    target.cascade = true;
    renderDeleteStep(true);
    el['delete-cascade-warning'].focus();
    return;
  }
  submitDelete(scope);
});
el['confirm-cascade-delete'].addEventListener('click', (event) => {
  if (!event.isTrusted || event.detail > 1 || !state.deleteTarget?.cascade) return;
  submitDelete('upstream', true);
});
el['upload-form'].addEventListener('submit', (event) => {
  event.preventDefault(); const file = el['image-file'].files[0]; if (!file) return;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size < 1 || file.size > 20 * 1024 * 1024) {
    handleError(new MaterialClientError(400, 'MATERIAL_IMAGE_INVALID')); return;
  }
  void action(async (signal, current) => {
    el['upload-progress'].value = 0; el['upload-progress'].classList.remove('hidden');
    const asset = await api.upload(file, { signal,
      onStage: (stage) => { if (current()) setStage(stage); },
      onProgress: (percent) => { if (current()) el['upload-progress'].value = percent; },
    });
    if (!current()) return;
    state.uploadedAssetId = asset.assetId; el['source-asset-id'].value = asset.assetId; el['upload-progress'].value = 100;
    notice('浏览器直传和 complete 已完成。下一步提交远程素材登记。');
  });
});
el['register-form'].addEventListener('submit', (event) => {
  event.preventDefault(); const assetId = el['source-asset-id'].value.trim(); const name = el['material-name'].value.trim();
  void action(async (signal, current) => {
    const signature = `${state.group.groupId}:${assetId}:${name}`;
    if (state.registerIntent?.signature !== signature) state.registerIntent = { signature, payload: { requestId: crypto.randomUUID(), assetId, ...(name ? { name } : {}) } };
    setStage('registering');
    const result = await api.registerMaterial(state.group.groupId, state.registerIntent.payload, signal); if (!current()) return;
    if (!result.operation?.operationId) throw new MaterialClientError(0, 'RESPONSE_INVALID');
    trackOperation(result.operation);
    if (result.operation.state === 'failed') throw new MaterialClientError(409, result.operation.errorCode || 'MATERIAL_OPERATION_FAILED');
    const item = result.material;
    if (item) { state.items.set(item.materialId, item); watchMaterial(item); renderMaterials(); }
    setStage('reviewing'); notice('素材登记请求已返回。原件保留；可用性以服务端审核状态为准。');
    if (item && item.state !== 'unknown') { state.registerIntent = null; el['source-asset-id'].value = ''; }
    await refreshSelectedGroup(signal, current); await loadGroups();
  });
});
document.addEventListener('visibilitychange', () => {
  materialPoller.setActive(false); operationPoller.setActive(false);
  authPanel.setVisible(false);
  if (!document.hidden) void action(async () => {
    materialPoller.setActive(true); operationPoller.setActive(true);
    authPanel.setVisible(true);
  }, { needsLogin: false });
});
window.addEventListener('focus', () => { if (!document.hidden) void action(() => {}, { needsLogin: false }); });
window.addEventListener('pagehide', () => {
  closeDeleteDialog();
  state.closed = true; state.contextController?.abort(); state.controller.abort(); materialPoller.stopAll(); operationPoller.stopAll();
  authPanel.clear(); authPanel.setVisible(false);
});
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  state.closed = false; state.key = ''; clearData();
  void action(() => {}, { needsLogin: false });
});
void action(() => {}, { needsLogin: false });
