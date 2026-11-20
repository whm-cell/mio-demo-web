import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createMaterialsClient, MaterialClientError } from '../public/materials-api.js';
import { createMaterialAuthController, readAuthView } from '../public/materials-auth-state.js';
import { authQrSvg } from '../public/materials-auth-qr.js';

const sessionId = 'b3c5f638-f7eb-4efb-bcf2-7163b50ba321';
const otherSession = 'b2b62fdc-c84b-4ae9-9dab-7d94322c78ae';
const requestId = '2bd09f5f-142d-4f2a-972a-8ae014d119ea';
const nextRequest = '54c13ae2-81ef-41be-bf1f-5e1f3885e790';
const groupId = '3d2e95dc-b87a-42b2-876d-0e6cfd1a6ac3';
const launchUrl = `https://materials.example.test/api/v1/materials/auth-sessions/${sessionId}/launch`;
const pending = (patch = {}) => ({ sessionId, state: 'pending', launchUrl, expiresAt: new Date(Date.now() + 1_200_000).toISOString(), pollAfterMs: 0, errorCode: null, ...patch });
const complete = () => pending({ state: 'completed', groupId });
const memoryStorage = () => {
  const values = new Map();
  return { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value), values };
};
function setup(api, options = {}) {
  const snapshots = [], errors = [], completed = [], storage = options.storage || memoryStorage();
  const controller = createMaterialAuthController({ api, storage, onChange: (value) => snapshots.push(value),
    onError: (error) => errors.push(error.code), onCompleted: (value) => completed.push(value),
    randomUUID: () => requestId, isVisible: () => true, ...options });
  controller.setContext('dev:owner:login', 'dev:owner');
  return { controller, snapshots, errors, completed, storage };
}

test('auth client creates only the fixed source/returnTarget contract and polls the owned session view', async () => {
  const requests = [];
  const api = createMaterialsClient({ fetcher: async (url, options) => { requests.push({ url, ...options }); return new Response(JSON.stringify(pending()), { status: requests.length === 1 ? 201 : 200 }); } });
  await api.createAuthSession(requestId); await api.authSession(sessionId); await api.verifyAuthSession(sessionId);
  assert.deepEqual(requests.map((value) => value.url), ['/api/v1/materials/auth-sessions', `/api/v1/materials/auth-sessions/${sessionId}`, `/api/v1/materials/auth-sessions/${sessionId}/refresh`]);
  assert.deepEqual(JSON.parse(requests[0].body), { requestId, source: 'materials', returnTarget: 'materials' });
  assert.equal(requests[1].method, 'GET'); assert.equal(requests[1].body, undefined);
  assert.equal(requests[2].method, 'POST'); assert.equal(requests[2].body, '{}');
  assert.ok(requests.every((value) => !value.url.includes('/complete') && !value.url.includes('bytedToken')));
});

test('launch validation accepts only an HTTPS system launch path bound to this local session', () => {
  assert.equal(readAuthView(pending()).launchUrl, launchUrl);
  assert.equal(readAuthView(pending({ state: 'unknown' })).launchUrl, launchUrl);
  assert.equal(readAuthView(complete()).launchUrl, undefined);
  for (const bad of ['http://materials.example.test/api/v1/materials/auth-sessions/' + sessionId + '/launch', 'https://ark.volcengine.com/remote?token=secret', launchUrl + '?token=secret', launchUrl.replace(sessionId, otherSession), 'javascript:alert(1)']) {
    assert.throws(() => readAuthView(pending({ launchUrl: bad })), { code: 'AUTH_LAUNCH_INVALID' });
  }
  assert.throws(() => readAuthView(pending({ state: 'success' })), { code: 'AUTH_RESPONSE_INVALID' });
});

test('consent precedes explicit create; active session cannot recreate; storage has IDs only', async () => {
  let calls = 0;
  const state = setup({ createAuthSession: async (id) => { calls++; assert.equal(id, requestId); return pending(); } });
  await state.controller.create(false); assert.equal(calls, 0); assert.deepEqual(state.errors, ['AUTH_CONSENT_REQUIRED']);
  await state.controller.create(true); await state.controller.create(true); assert.equal(calls, 1);
  const saved = JSON.parse(state.storage.getItem('dev:owner'));
  assert.deepEqual(saved, { requestId, sessionId }); assert.equal(JSON.stringify(saved).includes('https:'), false);
  assert.equal(state.controller.snapshot().view.state, 'pending'); state.controller.close();
});

test('unknown create transport result is not auto retried and page refresh reuses its original requestId', async () => {
  const storage = memoryStorage(); const sent = [];
  const first = setup({ createAuthSession: async (id) => { sent.push(id); throw new MaterialClientError(0, 'NETWORK_RESULT_UNKNOWN'); } }, { storage });
  await first.controller.create(true); await delay(15); assert.deepEqual(sent, [requestId]); first.controller.close();
  const second = setup({ createAuthSession: async (id) => { sent.push(id); return pending({ state: 'unknown', launchUrl: undefined }); } }, { storage });
  await delay(15); assert.equal(sent.length, 1);
  await second.controller.create(true); assert.deepEqual(sent, [requestId, requestId]);
  assert.equal(second.controller.snapshot().canCreate, false); second.controller.close();
});

test('refresh restores a saved session through GET and emits verified group only from the server view', async () => {
  const storage = memoryStorage(); storage.setItem('dev:owner', JSON.stringify({ requestId, sessionId }));
  const gets = []; const state = setup({ authSession: async (id) => { gets.push(id); return complete(); }, createAuthSession: () => { throw new Error('UNEXPECTED_CREATE'); } }, { storage });
  await delay(10); assert.deepEqual(gets, [sessionId]); assert.equal(state.completed.length, 1);
  assert.equal(state.completed[0].groupId, groupId); assert.equal(state.controller.snapshot().view.launchUrl, undefined);
  await state.controller.refresh(); assert.equal(state.completed.length, 1); state.controller.close();
});

test('changing account/context cancels and discards an old creation response', async () => {
  let resolveCreate, createSignal;
  const state = setup({ createAuthSession: (_id, signal) => { createSignal = signal; return new Promise((resolve) => { resolveCreate = resolve; }); } });
  const creating = state.controller.create(true); state.controller.setContext('test:another-owner:new-login', 'test:another-owner');
  assert.equal(createSignal.aborted, true); resolveCreate(complete()); await creating;
  assert.equal(state.controller.snapshot().view, null); assert.equal(state.completed.length, 0);
  assert.equal(state.storage.getItem('test:another-owner'), undefined); state.controller.close();
});

test('hidden/pause cancels one in-flight poll and rejects its late completed response', async () => {
  let resolveGet, signal, gets = 0;
  const state = setup({ createAuthSession: async () => pending({ pollAfterMs: 5 }),
    authSession: async (_id, querySignal) => { gets++; signal = querySignal; if (gets === 1) return new Promise((resolve) => { resolveGet = resolve; }); return pending(); },
  });
  await state.controller.create(true); await delay(20); assert.equal(gets, 1);
  state.controller.setVisible(false); assert.equal(signal.aborted, true); resolveGet(complete()); await delay(5);
  assert.equal(state.completed.length, 0); assert.equal(state.controller.snapshot().view.state, 'pending');
  state.controller.setPaused(true); state.controller.setVisible(true); await delay(15); assert.equal(gets, 1);
  state.controller.setPaused(false); await delay(20); assert.equal(gets, 2); state.controller.close();
});

test('local deadline hides readiness but cannot claim server expiration or silently create a replacement', async () => {
  let now = Date.now(), creates = 0;
  const state = setup({ createAuthSession: async () => { creates++; return pending({ expiresAt: new Date(now + 20).toISOString() }); }, authSession: async () => pending({ state: 'expired' }) },
    { now: () => now, randomUUID: () => creates === 0 ? requestId : nextRequest });
  await state.controller.create(true); now += 30; state.controller.tick();
  assert.equal(state.controller.snapshot().locallyExpired, true); assert.equal(state.controller.snapshot().view.state, 'pending');
  await state.controller.create(true); assert.equal(creates, 1);
  await state.controller.refresh(); assert.equal(state.controller.snapshot().view.state, 'expired'); assert.equal(state.controller.snapshot().canCreate, true);
  await state.controller.create(true); assert.equal(creates, 2); assert.equal(state.controller.snapshot().requestId, nextRequest); state.controller.close();
});

test('query limit or unknown without a launch remains original-session recovery, never a new create or auto verification', async () => {
  let creates = 0, gets = 0, verifies = 0;
  const state = setup({ createAuthSession: async () => { creates++; return pending({ state: 'unknown', launchUrl: undefined, errorCode: 'AUTH_QUERY_LIMITED', pollAfterMs: 5 }); }, authSession: async () => { gets++; return pending({ state: 'unknown', launchUrl: undefined, errorCode: 'AUTH_QUERY_LIMITED' }); }, verifyAuthSession: async () => { verifies++; return complete(); } });
  await state.controller.create(true); await delay(15); assert.equal(gets, 1);
  await state.controller.refresh(); await state.controller.create(true); await delay(15);
  assert.equal(gets, 2); assert.equal(verifies, 0); assert.equal(creates, 1); assert.equal(state.controller.snapshot().view.launchUrl, undefined);
  assert.equal(state.controller.snapshot().view.errorCode, 'AUTH_QUERY_LIMITED'); assert.equal(state.controller.snapshot().canCreate, false); state.controller.close();
});

test('remote result verification is explicit and preserves original session after 403/429 without retries', async () => {
  let verifies = 0, creates = 0, nextError = new MaterialClientError(403, 'PROVIDER_RESOURCE_FORBIDDEN');
  const state = setup({ createAuthSession: async () => { creates++; return pending(); }, authSession: async () => pending(),
    verifyAuthSession: async (id) => { verifies++; assert.equal(id, sessionId); if (nextError) throw nextError; return complete(); },
  });
  await state.controller.create(true); await delay(15); assert.equal(verifies, 0);
  await state.controller.verify(); assert.equal(verifies, 1); assert.equal(state.controller.snapshot().view.sessionId, sessionId);
  nextError = new MaterialClientError(429, 'AUTH_QUERY_LIMITED', null, 3000);
  await state.controller.verify(); await delay(15); assert.equal(verifies, 2); assert.equal(creates, 1);
  assert.equal(state.controller.snapshot().view.state, 'pending'); assert.equal(state.controller.snapshot().view.launchUrl, launchUrl);
  nextError = null; await state.controller.verify(); assert.equal(verifies, 3); assert.equal(state.completed.length, 1);
  await state.controller.verify(); assert.equal(verifies, 3); state.controller.close();
});

test('429 respects Retry-After without issuing a second create', async () => {
  let gets = 0, creates = 0; const times = [];
  const state = setup({ createAuthSession: async () => { creates++; return pending({ pollAfterMs: 5 }); },
    authSession: async () => { gets++; times.push(Date.now()); if (gets === 1) throw new MaterialClientError(429, 'AUTH_QUERY_LIMITED', null, 25); return complete(); },
  });
  await state.controller.create(true); await delay(90);
  assert.equal(creates, 1); assert.equal(gets, 2); assert.ok(times[1] - times[0] >= 20); assert.equal(state.completed.length, 1); state.controller.close();
});

test('another session response and a late nonterminal response cannot replace the current terminal result', async () => {
  let result = pending({ sessionId: otherSession, launchUrl: launchUrl.replace(sessionId, otherSession) });
  const state = setup({ createAuthSession: async () => pending(), authSession: async () => result });
  await state.controller.create(true); await state.controller.refresh(); assert.deepEqual(state.errors, ['AUTH_SESSION_MISMATCH']);
  result = complete(); await state.controller.refresh(); result = pending(); await state.controller.refresh();
  assert.equal(state.controller.snapshot().view.state, 'completed'); assert.equal(state.completed.length, 1); state.controller.close();
});

test('QR output is a local crisp module grid with a four-module quiet zone and no text URL payload', () => {
  const svg = authQrSvg(launchUrl);
  assert.match(svg, /^<svg /); assert.match(svg, /shape-rendering="crispEdges"/); assert.match(svg, /aria-label="真人认证二维码"/);
  assert.equal(svg.includes(launchUrl), false); assert.equal(svg.includes('<script'), false);
  assert.ok(svg.length > 1000); assert.equal(authQrSvg(launchUrl), svg);
});
