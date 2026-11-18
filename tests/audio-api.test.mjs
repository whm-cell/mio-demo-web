import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createAudioFixture, MODEL_REF } from './fixtures/audio-backend.mjs';
import { ApiError, listAudioModels, listAudioVoices, refreshAudioVoices, getAudioVoice, setAudioVoiceFavorite } from '../public/api.js';

const fixture = createAudioFixture();
const originalFetch = globalThis.fetch;
let upstream, base, child;
let cookie = '';
let stderr = '';
before(async () => {
  upstream = await fixture.listen();
  child = spawn(process.execPath, ['server.mjs', '--mode', 'dev'], {
    cwd: new URL('..', import.meta.url), env: { ...process.env, DEMO_PORT: '0', MIO_DEV_ORIGIN: upstream }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('Proxy startup timeout: ' + stderr)), 10000);
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error('Proxy exited: ' + code + stderr)); });
    child.stdout.on('data', (chunk) => {
      output += chunk;
      for (const line of output.split('\n')) {
        try { const parsed = JSON.parse(line); if (parsed.status === 'demo_ready') { base = parsed.url; clearTimeout(timer); resolve(); } } catch {}
      }
    });
  });
  globalThis.fetch = (path, options = {}) => originalFetch(new URL(path, base), { ...options, headers: new Headers({ ...Object.fromEntries(new Headers(options.headers)), ...(cookie ? { cookie } : {}), origin: base }) });
});
after(async () => {
  globalThis.fetch = originalFetch;
  if (child && child.exitCode === null) { const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited; }
  await fixture.close();
});

test('audio API and same-origin proxy contract', async (t) => {
  await t.test('returns authenticated errors with request IDs', async () => {
    await assert.rejects(listAudioModels(), (error) => error instanceof ApiError && error.status === 401 && error.code === 'UNAUTHORIZED' && error.requestId === 'fixture-request');
    const response = await fetch('/api/auth/sign-in/email', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'audio@example.test', password: 'synthetic-test-password' }) });
    cookie = response.headers.getSetCookie()[0].split(';')[0];
    assert.ok(cookie);
  });
  await t.test('local reads never refresh a provider', async () => {
    assert.equal((await listAudioModels()).items[0].modelRef, MODEL_REF);
    assert.equal((await listAudioVoices()).catalog.status, 'empty');
    assert.equal(fixture.state.refreshes, 0);
  });
  await t.test('explicit refresh sends the exact reference through Origin and Cookie rewriting', async () => {
    assert.deepEqual(await refreshAudioVoices(MODEL_REF), { status: 'connected', count: 15 });
    const request = fixture.requests.at(-1);
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.origin, upstream);
    assert.equal(request.headers.cookie, cookie);
    assert.deepEqual(request.body, { modelRef: MODEL_REF });
  });
  await t.test('cursor pagination has no duplicate or missing items', async () => {
    const first = await listAudioVoices({ limit: 12 });
    const second = await listAudioVoices({ limit: 12, cursor: first.nextCursor });
    assert.equal(first.items.length, 12); assert.equal(second.items.length, 3); assert.equal(second.nextCursor, null);
    assert.equal(new Set([...first.items, ...second.items].map((v) => v.voiceRef)).size, 15);
  });
  await t.test('details and idempotent favorites are persisted and filterable', async () => {
    const voice = (await listAudioVoices({ limit: 1 })).items[0];
    assert.equal((await getAudioVoice(voice.voiceRef)).voiceRef, voice.voiceRef);
    await setAudioVoiceFavorite(voice.voiceRef, true);
    assert.equal((await setAudioVoiceFavorite(voice.voiceRef, true)).favorite, true);
    assert.equal((await listAudioVoices({ favorite: true })).items.length, 1);
    assert.equal((await listAudioVoices({ favorite: false })).items.length, 14);
    assert.equal(fixture.requests.at(-1).query.favorite, 'false');
    await setAudioVoiceFavorite(voice.voiceRef, false);
    assert.equal((await listAudioVoices({ favorite: true })).items.length, 0);
  });
  await t.test('encodes search literally and composes source filters without unknown query keys', async () => {
    await listAudioVoices({ search: '中文 %_\\&?', source: 'system', limit: 12, ignored: 'drop' });
    assert.deepEqual(fixture.requests.at(-1).query, { search: '中文 %_\\&?', source: 'system', limit: '12' });
    const result = await listAudioVoices({ source: 'voice_cloning' });
    assert.ok(result.items.every((v) => v.source === 'voice_cloning'));
  });
  await t.test('preserves failed refresh error and previously saved voices', async () => {
    fixture.state.refreshFailure = 'VOICE_TIMEOUT';
    await assert.rejects(refreshAudioVoices(MODEL_REF), (error) => error.code === 'VOICE_TIMEOUT' && error.requestId === 'fixture-request');
    assert.equal((await listAudioVoices()).items.length, 15);
    fixture.state.refreshFailure = null;
  });
  await t.test('abort signals cancel reads and writes', async () => {
    const controller = new AbortController(); controller.abort();
    for (const operation of [() => listAudioModels({ signal: controller.signal }), () => listAudioVoices({}, { signal: controller.signal }), () => refreshAudioVoices(MODEL_REF, { signal: controller.signal }), () => getAudioVoice('voice', { signal: controller.signal }), () => setAudioVoiceFavorite('voice', true, { signal: controller.signal })]) {
      await assert.rejects(operation(), { name: 'AbortError' });
    }
  });
  await t.test('serves the audio module alongside existing chat assets', async () => {
    for (const path of ['/', '/audio.js', '/api.js', '/app.js', '/styles.css']) {
      const response = await fetch(path);
      assert.equal(response.status, 200, path);
      assert.ok((await response.text()).length > 100);
    }
  });
});
