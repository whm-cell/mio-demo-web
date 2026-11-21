import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const groupId = '54204af1-5046-4323-86c0-e645184277a1';
const materialId = '9ea54561-4fb9-4c4d-8897-53d78d23472a';
const operationId = '76003887-d5f1-4f78-8d5e-f1b600d35d90';

/** Local protocol substitute for demo UI checks. It never accesses a database or external host. */
export async function startMaterialsFixture() {
  const requests = [];
  const initialGroup = { groupId, name: '产品参考图', type: 'aigc', authStatus: 'not_applicable', state: 'ready', revision: 1, materialCount: 0, lastSyncedAt: null, lastSyncStatus: null, lastSyncErrorCode: null };
  const groups = [{ ...initialGroup }];
  const items = [];
  const authSessions = new Map();
  const deleteOperations = new Map();
  let loggedIn = false, refreshCount = 0, authCase = 'pending', deleteCase = 'succeeded';
  function tombstone(resource) {
    if (resource.materialId) {
      const index = items.indexOf(resource);
      if (index >= 0) {
        items.splice(index, 1);
        groups.find((group) => group.groupId === resource.groupId).materialCount--;
      }
    } else {
      const index = groups.indexOf(resource);
      if (index >= 0) groups.splice(index, 1);
      for (const item of items.filter((value) => value.groupId === resource.groupId)) items.splice(items.indexOf(item), 1);
    }
    return { ...resource, state: 'deleted' };
  }
  const upstream = http.createServer(async (req, res) => {
    const parts = []; for await (const chunk of req) parts.push(chunk);
    const raw = Buffer.concat(parts).toString('utf8');
    const body = raw ? JSON.parse(raw) : {};
    const url = new URL(req.url, 'http://fixture.invalid');
    requests.push({ method: req.method, pathname: url.pathname, body });
    const send = (value, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
    const fail = (code, status) => send({ error: { code, message: code } }, status);
    if (url.pathname === '/readyz') return send({ status: 'ready', instanceId: 'materials-offline-fixture' });
    if (url.pathname === '/api/fixture/auth-case') {
      if (req.method === 'POST') authCase = body.state || 'pending';
      return send({ state: authCase });
    }
    if (url.pathname === '/api/fixture/delete-case') {
      if (req.method === 'POST') deleteCase = body.state;
      return send({ state: deleteCase });
    }
    if (url.pathname === '/api/auth/sign-in/email') { loggedIn = true; res.setHeader('set-cookie', 'fixture-session=demo; HttpOnly; SameSite=Lax; Path=/'); return send({ user: { email: body.email } }); }
    if (url.pathname === '/api/auth/sign-out') { loggedIn = false; return send({ success: true }); }
    if (!loggedIn) return fail('UNAUTHORIZED', 401);
    if (url.pathname === '/api/v1/me') return send({ userId: 'demo-fixture-user', sessionId: 'demo-fixture-session' });
    if (url.pathname === '/api/v1/materials/auth-sessions') {
      const previous = authSessions.get(body.requestId);
      if (previous) return send(previous);
      const sessionId = crypto.randomUUID();
      const session = { sessionId, state: 'pending', expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
        launchUrl: `https://materials.example.test/api/v1/materials/auth-sessions/${sessionId}/launch`, pollAfterMs: 3000, errorCode: null };
      authSessions.set(body.requestId, session);
      return send(session, 201);
    }
    if (url.pathname.startsWith('/api/v1/materials/auth-sessions/')) {
      const session = [...authSessions.values()].find((value) => url.pathname === `/api/v1/materials/auth-sessions/${value.sessionId}` || url.pathname === `/api/v1/materials/auth-sessions/${value.sessionId}/refresh`);
      if (!session) return fail('MATERIAL_NOT_FOUND', 404);
      session.state = authCase;
      if (authCase === 'completed') {
        const id = 'ece7a205-5942-4905-af69-ae7535fb6b5b';
        session.groupId = id; session.pollAfterMs = 0; delete session.launchUrl;
        if (!groups.some((value) => value.groupId === id)) groups.push({ ...initialGroup, groupId: id, type: 'real', name: '已认证真人组', authStatus: 'verified', materialCount: 0 });
      } else if (['expired','failed'].includes(authCase)) { session.pollAfterMs = 0; delete session.launchUrl; }
      else if (authCase === 'unknown') { session.errorCode = 'AUTH_QUERY_LIMITED'; session.pollAfterMs = 0; }
      return send(session);
    }
    if (url.pathname === '/api/v1/materials/groups') {
      if (req.method === 'GET') return send({ items: groups.filter((value) => !url.searchParams.get('type') || value.type === url.searchParams.get('type')), nextCursor: null });
      if (body.name === '结果未知') return send({ operation: { operationId, kind: 'create_group', state: 'unknown', errorCode: 'UPSTREAM_RESULT_UNKNOWN', pollAfterMs: 0, resultLocalId: null } }, 202);
      const group = { ...initialGroup, groupId: crypto.randomUUID(), name: body.name }; groups.push(group);
      return send({ group, operation: { operationId: crypto.randomUUID(), kind: 'create_group', state: 'succeeded', pollAfterMs: 0, resultLocalId: group.groupId } }, 201);
    }
    const deletion = url.pathname.match(/^\/api\/v1\/materials\/(groups|items)\/([^/]+)\/delete$/);
    if (deletion && req.method === 'POST') {
      const [, kind, id] = deletion;
      const isGroup = kind === 'groups';
      const cascade = isGroup && body.scope === 'upstream';
      if ((cascade && body.confirmCascade !== true) || (!cascade && Object.hasOwn(body, 'confirmCascade')) || (cascade && deleteCase === 'unsupported')) return fail('BODY_INVALID', 400);
      const old = deleteOperations.get(body.requestId);
      if (old) return send({ operation: old.operation }, old.operation.state === 'succeeded' ? 200 : 202);
      const resource = isGroup ? groups.find((group) => group.groupId === id) : items.find((item) => item.materialId === id);
      if (!resource) return fail('MATERIAL_NOT_FOUND', 404);
      if (body.revision !== resource.revision) return fail('REVISION_CONFLICT', 409);
      if (body.scope === 'local') {
        if (isGroup && resource.materialCount) return fail('RESOURCE_IN_USE', 409);
        if (deleteCase === 'invalid-local') return send({ [isGroup ? 'group' : 'material']: resource });
        return send({ [isGroup ? 'group' : 'material']: tombstone(resource) });
      }
      const operation = { operationId: crypto.randomUUID(), kind: isGroup ? 'delete_group_upstream' : 'delete_material_upstream', state: deleteCase,
        pollAfterMs: deleteCase === 'deleting' ? 1000 : 0,
        errorCode: deleteCase === 'failed' ? 'PROVIDER_RESOURCE_FORBIDDEN' : null, resultLocalId: deleteCase === 'succeeded' ? id : null };
      deleteOperations.set(body.requestId, { operation, resource, id });
      if (operation.state === 'succeeded') tombstone(resource);
      return send({ operation }, operation.state === 'succeeded' ? 200 : 202);
    }
    const group = groups.find((value) => url.pathname.startsWith(`/api/v1/materials/groups/${value.groupId}`));
    if (group) {
      if (url.pathname.endsWith('/sync')) { group.lastSyncedAt = new Date().toISOString(); group.lastSyncStatus = 'succeeded'; return send({ group, syncedCount: items.length, nextCursor: null }); }
      if (url.pathname.endsWith('/materials')) {
        if (req.method === 'GET') return send({ items: items.filter((value) => value.groupId === group.groupId), nextCursor: null });
        const material = { materialId, groupId: group.groupId, sourceAssetId: body.assetId, assetType: 'image', name: body.name || '参考图片', state: 'processing', revision: 1, lastSyncedAt: null, errorCode: null, pollAfterMs: 100 };
        items.push(material); group.materialCount++;
        return send({ material, operation: { operationId: crypto.randomUUID(), kind: 'register_material', state: 'succeeded', pollAfterMs: 0, resultLocalId: materialId } }, 201);
      }
      if (req.method === 'PATCH') { group.name = body.name; group.revision++; }
      return send(group);
    }
    if (url.pathname.startsWith('/api/v1/materials/items/')) {
      const item = items.find((value) => url.pathname.includes(value.materialId));
      if (!item) return fail('MATERIAL_NOT_FOUND', 404);
      if (url.pathname.endsWith('/refresh')) { refreshCount++; if (refreshCount >= 2) { item.state = 'active'; item.pollAfterMs = 0; } return send(item); }
    }
    if (url.pathname.startsWith('/api/v1/materials/operations/')) {
      const pending = [...deleteOperations.values()].find((entry) => url.pathname.endsWith(`/${entry.operation.operationId}`));
      if (pending) {
        if (['unknown', 'deleting'].includes(pending.operation.state) && deleteCase === 'succeeded') {
          tombstone(pending.resource);
          pending.operation.state = 'succeeded'; pending.operation.resultLocalId = pending.id; pending.operation.pollAfterMs = 0;
        }
        return send(pending.operation);
      }
      return send({ operationId, kind: 'create_group', state: 'unknown', errorCode: 'UPSTREAM_RESULT_UNKNOWN', pollAfterMs: 0, resultLocalId: null });
    }
    return fail('NOT_FOUND', 404);
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const child = spawn(process.execPath, ['server.mjs'], { cwd: root, env: { ...process.env, DEMO_MODE: 'dev', DEMO_PORT: '0', MIO_DEV_ORIGIN: `http://127.0.0.1:${upstream.address().port}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', stderr = '';
  child.stderr.on('data', (value) => { stderr = (stderr + value).slice(-2000); });
  let timer;
  const origin = await new Promise((resolveOrigin, reject) => {
    timer = setTimeout(() => reject(new Error(`Demo fixture startup timeout: ${stderr}`)), 10_000);
    child.once('exit', (code) => reject(new Error(`Demo fixture exited: ${code} ${stderr}`)));
    child.stdout.on('data', (value) => {
      output += value;
      let end; while ((end = output.indexOf('\n')) >= 0) {
        const line = output.slice(0, end); output = output.slice(end + 1);
        try { const data = JSON.parse(line); if (data.status === 'demo_ready') resolveOrigin(data.url); } catch {}
      }
    });
  }).finally(() => clearTimeout(timer));
  const close = async () => {
    if (child.exitCode === null) { const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited; }
    await new Promise((done) => upstream.close(done));
  };
  return { origin, requests, close };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const fixture = await startMaterialsFixture();
  console.log(JSON.stringify({ fixture: 'materials-offline-only', url: `${fixture.origin}/materials.html` }));
  const stop = () => { void fixture.close().then(() => process.exit(0)); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
}
