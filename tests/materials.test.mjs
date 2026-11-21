import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createMaterialsClient, MaterialClientError, putFileDirect, retryAfterMilliseconds } from '../public/materials-api.js';
import { createResourcePoller } from '../public/materials-poll.js';
import { startMaterialsFixture } from './materials-fixture.mjs';

const assetId = '43b7f6f6-8c83-42c6-9bcd-e46279bdd80b';
const groupId = '54204af1-5046-4323-86c0-e645184277a1';
const cosUrl = 'https://private-12345.cos.ap-shanghai.myqcloud.com/mio/staging/file?q-signature=private';
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const file = new File(['image-bytes'], 'material.png', { type: 'image/png' });

test('material upload sends file bytes only to the direct COS transport; complete is empty JSON', async () => {
  const requests = [], stages = [];
  const client = createMaterialsClient({
    fetcher: async (path, options) => {
      requests.push({ path, ...options });
      return path.endsWith('/uploads') ? json({ assetId, uploadUrl: cosUrl }) : json({ assetId, status: 'ready' });
    },
    putFile: async (url, body, options) => {
      requests.push({ path: url, body });
      assert.equal(body, file);
      assert.ok(options.signal instanceof AbortSignal);
    },
  });
  const result = await client.upload(file, { signal: new AbortController().signal, onStage: (stage) => stages.push(stage) });
  assert.equal(result.assetId, assetId);
  assert.deepEqual(stages, ['permission', 'uploading', 'completing', 'ready']);
  assert.deepEqual(requests.map((request) => request.path), ['/api/v1/assets/uploads', cosUrl, `/api/v1/assets/${assetId}/complete`]);
  assert.deepEqual(JSON.parse(requests[0].body), { filename: 'material.png', contentType: 'image/png', size: file.size });
  assert.equal(requests[2].body, '{}');
  assert.ok(requests.filter((request) => request.path.startsWith('/api/')).every((request) => typeof request.body === 'string' && !request.body.includes('image-bytes')));
  assert.ok(requests.every((request) => !request.path.includes('/demo-api/cos-upload')));
});

test('direct COS CORS/network failure stops before complete and never registers a material', async () => {
  const paths = [];
  const client = createMaterialsClient({
    fetcher: async (path) => { paths.push(path); return json({ assetId, uploadUrl: cosUrl }); },
    putFile: async () => { throw new MaterialClientError(0, 'COS_DIRECT_UPLOAD_CORS_OR_NETWORK'); },
  });
  await assert.rejects(client.upload(file), { code: 'COS_DIRECT_UPLOAD_CORS_OR_NETWORK' });
  assert.deepEqual(paths, ['/api/v1/assets/uploads']);
});

test('aborting after COS upload suppresses complete instead of confirming a stale account upload', async () => {
  const controller = new AbortController();
  const paths = [];
  const client = createMaterialsClient({
    fetcher: async (path) => { paths.push(path); return json({ assetId, uploadUrl: cosUrl }); },
    putFile: async () => controller.abort(),
  });
  await assert.rejects(client.upload(file, { signal: controller.signal }), { name: 'AbortError' });
  assert.deepEqual(paths, ['/api/v1/assets/uploads']);
});

test('complete must report ready before the upload workflow returns an asset', async () => {
  const client = createMaterialsClient({ fetcher: async (path) => path.endsWith('/uploads') ? json({ assetId, uploadUrl: cosUrl }) : json({ assetId, status: 'pending' }), putFile: async () => {} });
  await assert.rejects(client.upload(file), { code: 'ASSET_NOT_READY' });
});

test('direct PUT uses a COS HTTPS URL with no application cookies and supports cancellation', async () => {
  const original = globalThis.XMLHttpRequest;
  const calls = [];
  class FakeXHR {
    constructor() { this.upload = {}; calls.push(this); }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(name, value) { this.header = [name, value]; }
    send(body) { this.body = body; }
    abort() { this.aborted = true; }
  }
  globalThis.XMLHttpRequest = FakeXHR;
  try {
    let progress;
    const success = putFileDirect(cosUrl, file, { onProgress: (value) => { progress = value; } });
    assert.equal(calls[0].method, 'PUT'); assert.equal(calls[0].url, cosUrl);
    assert.equal(calls[0].withCredentials, false); assert.equal(calls[0].body, file);
    assert.deepEqual(calls[0].header, ['Content-Type', 'image/png']);
    calls[0].upload.onprogress({ lengthComputable: true, loaded: 3, total: 4 }); assert.equal(progress, 75);
    calls[0].status = 200; calls[0].onload(); await success;
    const controller = new AbortController();
    const cancelled = putFileDirect(cosUrl, file, { signal: controller.signal });
    controller.abort(); await assert.rejects(cancelled, { name: 'AbortError' }); assert.equal(calls[1].aborted, true);
    const failed = putFileDirect(cosUrl, file); calls[2].onerror();
    await assert.rejects(failed, { code: 'COS_DIRECT_UPLOAD_CORS_OR_NETWORK' });
  } finally { globalThis.XMLHttpRequest = original; }
});

test('direct upload refuses a relay, HTTP, URL credentials, or a hostname suffix spoof', () => {
  for (const url of ['/demo-api/cos-upload?target=x', 'http://private-1.cos.ap-shanghai.myqcloud.com/x', 'https://user:pass@private-1.cos.ap-shanghai.myqcloud.com/x', 'https://private-1.cos.ap-shanghai.myqcloud.com.attacker.test/x']) {
    assert.throws(() => putFileDirect(url, file), { code: 'COS_UPLOAD_URL_INVALID' });
  }
});

test('resource deletion sends the confirmed group cascade to the explicit delete endpoint', async () => {
  let observed;
  const client = createMaterialsClient({ fetcher: async (path, options) => { observed = { path, options }; return json({ state: 'deleted' }); } });
  const payload = { requestId: assetId, revision: 3, scope: 'upstream', confirmCascade: true };
  await client.deleteResource('groups', groupId, payload);
  assert.equal(observed.path, `/api/v1/materials/groups/${groupId}/delete`);
  assert.equal(observed.options.method, 'POST'); assert.deepEqual(JSON.parse(observed.options.body), payload);
});

test('rate limit response retains Retry-After and requestId; network uncertainty is not auto retried', async () => {
  assert.equal(retryAfterMilliseconds('4'), 4000);
  assert.equal(retryAfterMilliseconds('Thu, 01 Jan 1970 00:00:05 GMT', 1000), 4000);
  let calls = 0;
  const client = createMaterialsClient({ fetcher: async () => { calls++; return json({ error: { code: 'MATERIAL_BUSY', requestId: assetId } }, 429, { 'retry-after': '3' }); } });
  await assert.rejects(client.refreshMaterial(assetId), (error) => error.status === 429 && error.retryAfterMs === 3000 && error.requestId === assetId);
  assert.equal(calls, 1);
  const uncertain = createMaterialsClient({ fetcher: async () => { calls++; throw new TypeError('fetch failed'); } });
  await assert.rejects(uncertain.createGroup({ requestId: assetId, type: 'aigc', name: 'test' }), { code: 'NETWORK_RESULT_UNKNOWN' });
  assert.equal(calls, 2);
});

test('poller keeps one query in flight and discards a late response after the resource is replaced', async () => {
  let finish, calls = 0, values = [];
  const poller = createResourcePoller({ isVisible: () => true });
  poller.watch('item', { pollAfterMs: 1, load: async () => { calls++; return new Promise((resolve) => { finish = resolve; }); }, onValue: (value) => values.push(value) });
  await delay(20); assert.equal(calls, 1);
  poller.watch('item', { pollAfterMs: 1, load: async () => ({ state: 'active', pollAfterMs: 0 }), onValue: (value) => values.push(value.state) });
  finish({ state: 'processing', pollAfterMs: 1 });
  await delay(20); assert.deepEqual(values, ['active']); poller.stopAll();
});

test('hidden page aborts its query, resumes safely, and never commits its old completion', async () => {
  let finishOld, calls = 0, oldSignal; const values = [];
  const poller = createResourcePoller({ isVisible: () => true });
  poller.watch('item', { pollAfterMs: 1,
    load: async (signal) => { calls++; if (calls === 1) { oldSignal = signal; return new Promise((resolve) => { finishOld = resolve; }); } return { state: 'active', pollAfterMs: 0 }; },
    onValue: (value) => values.push(value.state),
  });
  await delay(10); poller.setActive(false); assert.equal(oldSignal.aborted, true);
  await delay(10); assert.equal(calls, 1);
  poller.setActive(true); await delay(10); finishOld({ state: 'processing', pollAfterMs: 1 });
  await delay(10); assert.equal(calls, 2); assert.deepEqual(values, ['active']); poller.stopAll();
});

test('polling uses server delay and Retry-After, then stops on zero instead of resubmitting', async () => {
  let calls = 0; const times = [], errors = [];
  const poller = createResourcePoller({ isVisible: () => true, onError: (error) => errors.push(error.code) });
  poller.watch('op', { pollAfterMs: 15,
    load: async () => { times.push(Date.now()); calls++; if (calls === 1) throw new MaterialClientError(429, 'RATE_LIMITED', null, 25); return { state: 'succeeded', pollAfterMs: 0 }; }, onValue: () => {},
  });
  await delay(80); assert.equal(calls, 2); assert.ok(times[1] - times[0] >= 20); assert.deepEqual(errors, ['RATE_LIMITED']); poller.stopAll();
});

test('production static server exposes the independent material page and its modules through normal paths', async () => {
  const fixture = await startMaterialsFixture();
  try {
    const home = await fetch(fixture.origin).then((res) => res.text());
    assert.match(home, /href="\/materials.html"/);
    for (const path of ['/materials.html', '/materials.js', '/materials-api.js', '/materials-poll.js', '/materials.css', '/materials-auth.js', '/materials-auth-state.js', '/materials-auth-qr.js', '/vendor/qrcodegen.js']) {
      const response = await fetch(`${fixture.origin}${path}`);
      assert.equal(response.status, 200, path); assert.equal(response.headers.get('cache-control'), 'no-store');
      if (path.endsWith('.js')) assert.match(response.headers.get('content-type'), /javascript/);
    }
    const page = await fetch(`${fixture.origin}/materials.html`).then((res) => res.text());
    assert.match(page, /浏览器直传 COS/); assert.match(page, /仅从本地列表移除/); assert.match(page, /同时删除远端资源/);
  } finally { await fixture.close(); }
});
