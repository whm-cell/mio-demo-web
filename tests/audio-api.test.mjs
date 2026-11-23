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
  await t.test('local refresh sends an empty body through Origin and Cookie rewriting', async () => {
    assert.deepEqual(await refreshAudioVoices(), { status: 'connected', source: 'local', count: 15 });
    const request = fixture.requests.at(-1);
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.origin, upstream);
    assert.equal(request.headers.cookie, cookie);
    assert.deepEqual(request.body, {});
  });
  await t.test('cursor pagination has no duplicate or missing items', async () => {
    const first = await listAudioVoices({ limit: 12 });
    const second = await listAudioVoices({ limit: 12, cursor: first.nextCursor });
    assert.equal(first.total, 15); assert.equal(second.total, 15);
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
    await assert.rejects(refreshAudioVoices(), (error) => error.code === 'VOICE_TIMEOUT' && error.requestId === 'fixture-request');
    assert.equal((await listAudioVoices()).items.length, 15);
    fixture.state.refreshFailure = null;
  });
  await t.test('abort signals cancel reads and writes', async () => {
    const controller = new AbortController(); controller.abort();
    for (const operation of [() => listAudioModels({ signal: controller.signal }), () => listAudioVoices({}, { signal: controller.signal }), () => refreshAudioVoices({ signal: controller.signal }), () => getAudioVoice('voice', { signal: controller.signal }), () => setAudioVoiceFavorite('voice', true, { signal: controller.signal })]) {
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

// These checks use the same isolated HTTP fixture, exercising the new transport contract
// without replacing the original directory/proxy assertions above.
test('audio tasks, clone upload and workspace history travel through the same-origin proxy', async () => {
  const api = await import('../public/api.js');
  const { TTS_REF, CLONE_REF, CHAT_REF, fixtureWav } = await import('./fixtures/audio-backend.mjs');
  assert.equal((await api.listAudioOperationModels('tts')).items[0].modelRef, TTS_REF);
  assert.equal((await api.listAudioOperationModels('clone')).items[0].modelRef, CLONE_REF);
  const voice = (await listAudioVoices({ limit: 1 })).items[0];
  const input = { requestId: crypto.randomUUID(), modelRef: TTS_REF, voiceRef: voice.voiceRef, text: '你好，这是测试正文。', mode: 'standard', parameters: { speed: .8, volume: 1, pitch: -2, format: 'wav' } };
  const job = await api.createAudioJob(input);
  assert.equal(job.status, 'queued');
  assert.equal((await api.createAudioJob(input)).jobId, job.jobId);
  await assert.rejects(api.createAudioJob({ ...input, text: '不同正文' }), error => error.status === 409 && error.code === 'REQUEST_CONFLICT');
  assert.equal((await api.getAudioJob(job.jobId)).status, 'materializing');
  const ready = await api.getAudioJob(job.jobId);
  assert.equal(ready.status, 'ready');
  assert.notEqual(ready.recordId, ready.jobId);
  assert.notEqual(ready.assetIds[0], ready.jobId);
  const record = await api.getAudioRecord(ready.recordId);
  assert.equal(record.text, input.text); assert.deepEqual(record.parameters, input.parameters);
  const asset = await api.getAsset(ready.assetIds[0]);
  const bytes = Buffer.from(await (await fetch(asset.downloadUrl)).arrayBuffer());
  assert.equal(bytes.subarray(0, 4).toString(), 'RIFF');
  assert.equal(bytes.readUInt32LE(40) / bytes.readUInt32LE(28), 12);
  assert.equal(ready.outputs[0].durationMs, 12000);
  const sample = await api.uploadAudioSample(new File([fixtureWav()], 'synthetic-tone.wav', { type: 'audio/wav' }));
  assert.equal(sample.state, 'ready');
  const cloneInput = { requestId: crypto.randomUUID(), modelRef: CLONE_REF, sampleAssetId: sample.assetId, name: '合成测试音色', auditionText: '你好', sampleAuthorization: true };
  await assert.rejects(api.cloneAudioVoice({ ...cloneInput, sampleAuthorization: false }), error => error.code === 'AUDIO_AUTHORIZATION_REQUIRED');
  const cloned = await api.cloneAudioVoice(cloneInput);
  await api.getAudioJob(cloned.jobId);
  const cloneReady = await api.getAudioJob(cloned.jobId);
  assert.equal(cloneReady.status, 'ready'); assert.ok(cloneReady.voiceRef);
  assert.equal((await getAudioVoice(cloneReady.voiceRef)).previewAssetId, cloneReady.assetIds[0]);
  const reused = await api.createAudioJob({ ...input, requestId: crypto.randomUUID(), voiceRef: cloneReady.voiceRef });
  assert.equal(reused.voiceRef, cloneReady.voiceRef);
  assert.equal((await api.cancelAudioJob(reused.jobId)).status, 'cancelled');
  const imageConversation = await api.createConversation(CHAT_REF);
  const audioConversation = await api.createConversation(CHAT_REF, 'audio');
  assert.equal((await api.listConversations()).items.length, 1);
  assert.equal((await api.listConversations(50, 'audio')).items[0].id, audioConversation.id);
  assert.notEqual(imageConversation.id, audioConversation.id);
  await api.sendConversationMessage(audioConversation.id, { requestId: crypto.randomUUID(), text: '请为以下文字配音：你好。', audioContext: { modelRef: TTS_REF, voiceRef: voice.voiceRef, parameters: input.parameters } });
  await new Promise(resolve => setTimeout(resolve, 50));
  const history = await api.getConversationHistory(audioConversation.id);
  assert.equal(history.items.filter(item => item.tool === 'submit_audio_job').length, 1);
  const reload = await api.getConversationHistory(audioConversation.id);
  assert.equal(reload.items.find(item => item.role === 'tool').job.jobId, history.items.find(item => item.role === 'tool').job.jobId);
});

test('proxy forwards each fragment before commit and persists settings-only voice changes', { timeout: 10000 }, async () => {
  const api = await import('../public/api.js');
  const { CHAT_REF, TTS_REF } = await import('./fixtures/audio-backend.mjs');
  const voices = (await listAudioVoices({ limit: 2 })).items;
  const conversation = await api.createConversation(CHAT_REF, 'audio');
  const controller = new AbortController();
  const response = await fetch('/api/v1/conversations/' + conversation.id + '/events', { signal: controller.signal });
  assert.match(response.headers.get('cache-control'), /no-transform/);
  const reader = response.body.getReader();
  const decoder = new TextDecoder(); let buffer = '';
  async function event() {
    while (!buffer.includes('\n\n')) {
      const next = await reader.read(); assert.equal(next.done, false);
      buffer += decoder.decode(next.value, { stream: true });
    }
    const boundary = buffer.indexOf('\n\n'); const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
    return { type: /^event: (.+)$/m.exec(frame)?.[1], data: JSON.parse(/^data: (.+)$/m.exec(frame)[1]) };
  }
  let release;
  let releaseCommit;
  try {
    assert.equal((await event()).type, 'snapshot');
    assert.equal((await api.setConversationAudioSelection(conversation.id, voices[0].voiceRef, 0)).revision, 1);
    assert.equal((await event()).type, 'audio-selection');
    const jobsBefore = fixture.state.audioJobs.size;
    fixture.state.beforeFragment = () => new Promise(resolve => { release = resolve; });
    fixture.state.beforeCommit = () => new Promise(resolve => { releaseCommit = resolve; });
    const requestId = crypto.randomUUID();
    await api.sendConversationMessage(conversation.id, { requestId, text: '换成' + voices[1].name, audioContext: { modelRef: TTS_REF, voiceRef: voices[0].voiceRef } });
    const selectionEvent = await event();
    assert.equal(selectionEvent.type, 'audio-selection');
    assert.equal(selectionEvent.data.selection.voiceRef, voices[1].voiceRef);
    let text = ''; let attemptId;
    for (let index = 0; index < 3; index++) {
      while (!release) await new Promise(resolve => setTimeout(resolve, 1));
      const next = release; release = null; next();
      const fragment = await event();
      assert.equal(fragment.type, 'text'); assert.equal(fragment.data.index, index);
      attemptId ??= fragment.data.attemptId; assert.equal(fragment.data.attemptId, attemptId);
      text += fragment.data.text;
      assert.equal(fixture.state.conversations.get(conversation.id).receipt.status, 'accepted');
      assert.equal(fixture.state.audioJobs.size, jobsBefore);
    }
    assert.equal(text, '已切换为' + voices[1].name + '。');
    while (!releaseCommit) await new Promise(resolve => setTimeout(resolve, 1));
    releaseCommit();
    const committed = await event(); assert.equal(committed.type, 'message-committed'); assert.equal(committed.data.attemptId, attemptId);
    assert.equal((await event()).data.receipt.status, 'completed');
    await assert.rejects(api.setConversationAudioSelection(conversation.id, voices[0].voiceRef, 1), error => error.code === 'AUDIO_SELECTION_CONFLICT');
    assert.equal((await api.listConversations(50, 'audio')).items.find(c => c.id === conversation.id).audioSelection.voiceRef, voices[1].voiceRef);
    delete fixture.state.beforeFragment; delete fixture.state.beforeCommit;
    await api.sendConversationMessage(conversation.id, { requestId: crypto.randomUUID(), text: '请用当前音色重新配上一条：你好', audioContext: { modelRef: TTS_REF, voiceRef: voices[1].voiceRef } });
    let frame;
    do { frame = await event(); } while (frame.type !== 'state');
    assert.equal(fixture.state.audioJobs.size, jobsBefore + 1);
    const job = [...fixture.state.audioJobs.values()].at(-1);
    assert.equal(job.voiceRef, voices[1].voiceRef);
    const history = await api.getConversationHistory(conversation.id);
    assert.equal(history.items.filter(item => item.tool === 'submit_audio_job').length, 1);
    assert.ok(history.items.some(item => item.seq === committed.data.seq && item.text === text));
  } finally {
    delete fixture.state.beforeFragment; delete fixture.state.beforeCommit;
    release?.(); releaseCommit?.(); controller.abort(); await reader.cancel().catch(() => {});
  }
});
