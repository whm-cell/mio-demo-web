import assert from 'node:assert/strict';
import test from 'node:test';
import { audioAssetUrl, mergeAudioJob, readAudioParameters } from '../public/audio-chat.js';
import {
  createConversation, listConversations, sendConversationMessage, listAudioOperationModels,
  createAudioJob, cloneAudioVoice, getAudioJob, cancelAudioJob, recoverAudioJob,
  getAudioRecord, listAudioRecords, uploadAudioSample,
} from '../public/api.js';

const jobId = '10000000-0000-4000-8000-000000000001';
const assetId = '20000000-0000-4000-8000-000000000001';
const parameters = {
  speed: { min: .5, max: 2, default: 1 }, volume: { min: .1, max: 10, default: 1 },
  pitch: { min: -12, max: 12, default: 0 }, formats: ['mp3', 'wav'], defaultFormat: 'mp3',
};

test('audio jobs merge duplicate events without losing output or regressing ready state', () => {
  let job = mergeAudioJob(null, { jobId, status: 'submitted', text: '你好', parameters: { speed: 1 } });
  job = mergeAudioJob(job, { jobId, status: 'materializing' });
  assert.equal(mergeAudioJob(job, { jobId, status: 'submitted' }).status, 'materializing');
  job = mergeAudioJob(job, { jobId, status: 'ready', outputs: [{ index: 0, assetId, format: 'wav', durationMs: 12000 }] });
  assert.equal(mergeAudioJob(job, { jobId, status: 'queued' }), job);
  const duplicate = mergeAudioJob(job, { jobId, status: 'ready', outputs: [] });
  assert.equal(duplicate.text, '你好');
  assert.deepEqual(duplicate.parameters, { speed: 1 });
  assert.equal(duplicate.outputs[0].assetId, assetId);
  assert.equal(mergeAudioJob(job, { jobId: 'invalid', status: 'ready' }), job);
});

test('model parameter constraints determine defaults and reject unsupported values', () => {
  assert.deepEqual(readAudioParameters({ parameters }), { speed: 1, volume: 1, pitch: 0, format: 'mp3' });
  assert.deepEqual(readAudioParameters({ parameters }, { speed: '1.5', volume: '.8', pitch: '-2', format: 'wav' }), { speed: 1.5, volume: .8, pitch: -2, format: 'wav' });
  for (const values of [{ speed: 3 }, { pitch: '-13' }, { pitch: '.5' }, { volume: 'abc' }, { format: 'exe' }]) {
    assert.throws(() => readAudioParameters({ parameters }, values));
  }
  assert.deepEqual(readAudioParameters({ parameters: {} }, { speed: 2, format: 'mp3' }), {});
});

test('audio players accept only browser HTTP media addresses', () => {
  assert.equal(audioAssetUrl('javascript:alert(1)'), null);
  assert.equal(audioAssetUrl('data:audio/wav;base64,dGVzdA=='), null);
  assert.equal(audioAssetUrl('file:///tmp/voice.mp3'), null);
  assert.equal(audioAssetUrl('https://media.example.test/audio.wav'), 'https://media.example.test/audio.wav');
});

test('audio API keeps workspace, trusted sample context and task identities explicit', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, method: init.method, json: init.body ? JSON.parse(init.body) : undefined });
    return new Response('{}', { status: 200 });
  };
  try {
    await listConversations(20, 'audio');
    assert.equal(calls.at(-1).url, '/api/v1/conversations?limit=20&workspace=audio');
    await createConversation('chat-ref', 'audio');
    assert.deepEqual(calls.at(-1).json, { modelRef: 'chat-ref', workspace: 'audio' });
    await createConversation('chat-ref');
    assert.deepEqual(calls.at(-1).json, { modelRef: 'chat-ref' });
    const audioContext = { modelRef: 'tts-ref', voiceRef: 'voice-ref', parameters: { speed: .8, format: 'wav' }, sample: { assetId, authorized: true, name: '我的声音', auditionText: '你好' } };
    await sendConversationMessage('conv', { requestId: 'req', text: '配音', audioContext });
    assert.deepEqual(calls.at(-1).json, { requestId: 'req', text: '配音', audioContext });
    await listAudioOperationModels('clone');
    assert.equal(calls.at(-1).url, '/api/v1/audio/models?operation=clone');
    const input = { requestId: jobId, modelRef: 'tts', voiceRef: 'voice', text: '你好', mode: 'standard', parameters: { speed: .8 } };
    await createAudioJob(input); assert.deepEqual(calls.at(-1).json, input);
    await cloneAudioVoice({ requestId: jobId, sampleAssetId: assetId, sampleAuthorization: true });
    assert.equal(calls.at(-1).url, '/api/v1/audio/voices/clone');
    for (const [operation, suffix] of [[getAudioJob, ''], [cancelAudioJob, '/cancel'], [recoverAudioJob, '/recover']]) {
      await operation(jobId); assert.equal(calls.at(-1).url, '/api/v1/audio/jobs/' + jobId + suffix);
    }
    await getAudioRecord(assetId); assert.equal(calls.at(-1).url, '/api/v1/audio/records/' + assetId);
    await listAudioRecords({ limit: 10, before: assetId });
    assert.equal(calls.at(-1).url, '/api/v1/audio/records?limit=10&before=' + assetId);
  } finally { globalThis.fetch = original; }
});

test('sample limits reject unsupported or oversized uploads before creating an asset', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('Unexpected request'); };
  try {
    for (const file of [{ name: 'voice.exe', size: 100 }, { name: 'voice.mp3', size: 21 * 1024 * 1024 }, { name: 'voice.wav', size: 0 }]) {
      await assert.rejects(uploadAudioSample(file), error => error.code === 'AUDIO_SAMPLE_INVALID');
    }
    assert.equal(calls, 0);
  } finally { globalThis.fetch = original; }
});

test('audio controller restores history, merges SSE job cards and preserves the playing audio node', async () => {
  const { createDomFixture } = await import('./fixtures/dom.mjs');
  const { createAudioChat } = await import('../public/audio-chat.js');
  const dom = createDomFixture();
  const previous = { document: globalThis.document, EventSource: globalThis.EventSource, fetch: globalThis.fetch };
  const calls = [];
  let selectionAvailable = true;
  const readyJob = { jobId, status: 'ready', kind: 'tts', voiceRef: 'voice-ref', text: '保存的正文', parameters: { speed: .8, volume: 1, pitch: 0, format: 'wav' }, recordId: 'record-ref', outputs: [{ index: 0, assetId, durationMs: 12000, format: 'wav' }] };
  const savedRecord = { ...readyJob, modelRef: 'tts-ref', voiceSnapshot: { name: '保存时的音色' } };
  globalThis.document = dom.document; globalThis.EventSource = dom.EventSource;
  globalThis.fetch = async (path, init) => {
    const url = new URL(path, 'http://fixture.local'); calls.push({ path: url.pathname, query: url.searchParams, body: init.body ? JSON.parse(init.body) : null });
    let body;
    if (url.pathname === '/api/v1/providers/onelink/models') body = { items: [{ modelRef: 'chat-ref', chat: { runnable: true }, name: '对话测试模型' }] };
    else if (url.pathname === '/api/v1/audio/models') body = { items: [{ modelRef: url.searchParams.get('operation') === 'clone' ? 'clone-ref' : 'tts-ref', name: '音频测试模型', parameters }] };
    else if (url.pathname === '/api/v1/conversations') body = { items: [{ id: 'conversation', createdAt: '2026-11-19T00:00:00Z', workspace: 'audio', modelRef: 'chat-ref' }] };
    else if (url.pathname.endsWith('/audio-selection')) {
      if (!selectionAvailable) return new Response(JSON.stringify({ error: { code: 'VOICE_UNAVAILABLE', message: 'fixture unavailable voice' } }), { status: 409 });
      body = { voiceRef: readyJob.voiceRef, name: '保存时的音色', revision: 1 };
    }
    else if (url.pathname.endsWith('/history')) body = url.searchParams.get('afterSeq') === '-1' ? { items: [{ seq: 0, role: 'user', text: '请配音' }, { seq: 1, role: 'tool', tool: 'submit_audio_job', job: readyJob }, { seq: 2, role: 'tool', tool: 'get_audio_job', job: readyJob }], nextAfterSeq: 2, hasMore: false } : { items: [], nextAfterSeq: 2, hasMore: false };
    else if (url.pathname.startsWith('/api/v1/audio/jobs/')) body = readyJob;
    else if (url.pathname.startsWith('/api/v1/assets/')) body = { assetId, filename: 'result.wav', downloadUrl: 'https://assets.example.test/audio.wav' };
    else if (url.pathname.startsWith('/api/v1/audio/records/')) body = savedRecord;
    else body = {};
    return new Response(JSON.stringify(body), { status: 200 });
  };
  let controller;
  try {
    controller = createAudioChat({ onLogin() {}, onConfigure() {} });
    controller.setContext({ mode: 'fixture', userId: 'user', providerRevision: 1, catalogVersion: 1 });
    controller.activate(true);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(calls.find(call => call.path === '/api/v1/conversations').query.get('workspace'), 'audio');
    const timeline = dom.document.getElementById('audioChatTimeline');
    assert.equal(timeline.querySelectorAll('.audio-result-card').length, 1);
    assert.ok(timeline.querySelector('.audio-result-meta').textContent.includes('保存时的音色'));
    const audio = timeline.querySelector('audio'); assert.ok(audio);
    audio.currentTime = 3;
    const source = dom.EventSource.instances.at(-1);
    source.emit('tool', { requestId: 'req', tool: 'get_audio_job', job: readyJob });
    source.emit('tool', { requestId: 'req', tool: 'submit_audio_job', job: readyJob });
    source.emit('text', { requestId: 'req', text: '音频已完成' });
    assert.equal(timeline.querySelectorAll('.audio-result-card').length, 1);
    assert.equal(timeline.querySelector('audio'), audio);
    assert.equal(audio.currentTime, 3);
    source.emit('state', { receipt: { requestId: 'req', status: 'completed' } });
    await until(() => dom.document.getElementById('audioChatStopBtn').classList.contains('hidden'));
    const reuse = timeline.querySelector('.audio-result-actions').children.find(node => node.textContent === '按这条继续修改');
    await reuse.click(); await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(dom.document.getElementById('audioChatInput').value, '保存的正文');
    assert.match(dom.document.getElementById('audioChatVoiceLabel').textContent, /保存时的音色/);
    assert.equal(dom.document.getElementById('audioChatSpeed').value, '.8'.replace(/^\./, '0.'));
    dom.document.getElementById('audioChatInput').value = '保留当前草稿'; selectionAvailable = false;
    await reuse.click();
    await until(() => dom.document.getElementById('audioChatFeedback').textContent.includes('VOICE_UNAVAILABLE'));
    assert.equal(dom.document.getElementById('audioChatInput').value, '保留当前草稿');
    assert.match(dom.document.getElementById('audioChatVoiceLabel').textContent, /保存时的音色/);
    await dom.document.getElementById('audioChatPresetSpeed').click();
    assert.equal(dom.document.getElementById('audioChatSpeed').value, '0.7');
    assert.ok(dom.document.getElementById('audioChatInput').value.includes('当前参数'));
    controller.activate(false); assert.equal(source.readyState, 2);
  } finally {
    controller?.reset();
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; }
  }
});

const tick = () => new Promise(resolve => setTimeout(resolve, 1));
async function until(check) {
  for (let i = 0; i < 1000; i++) { if (check()) return; await tick(); }
  assert.ok(check(), 'controller did not reach expected state');
}
async function controllerFixture(t, { empty = false } = {}) {
  const { createDomFixture } = await import('./fixtures/dom.mjs');
  const { createAudioChat } = await import('../public/audio-chat.js');
  const dom = createDomFixture();
  const previous = { document: globalThis.document, EventSource: globalThis.EventSource, fetch: globalThis.fetch };
  const voices = ['音色 A', '音色 B', '不可生成音色'].map((name, index) => ({ name, voiceRef: '30000000-0000-4000-8000-' + String(index + 1).padStart(12, '0'), available: true, generationAvailable: index < 2, descriptions: [] }));
  const selection = { voiceRef: voices[0].voiceRef, name: voices[0].name, revision: 1 };
  const conversations = empty ? [] : [
    { id: 'first', createdAt: '2026-11-23T01:00:00Z', audioSelection: selection },
    { id: 'second', createdAt: '2026-11-23T02:00:00Z', audioSelection: { voiceRef: null, name: null, revision: 0 } },
  ];
  const histories = new Map(conversations.map(c => [c.id, []]));
  const calls = [];
  let patch;
  let readHistory;
  let readRecord;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  globalThis.document = dom.document; globalThis.EventSource = dom.EventSource;
  globalThis.fetch = async (path, init = {}) => {
    const url = new URL(path, 'http://fixture.local'); const body = init.body && JSON.parse(init.body);
    calls.push({ path: url.pathname, body, method: init.method });
    if (url.pathname === '/api/v1/providers/onelink/models') return json({ items: [{ modelRef: 'chat-ref', chat: { runnable: true } }] });
    if (url.pathname === '/api/v1/audio/models') return json({ items: [{ modelRef: 'tts-ref', parameters }] });
    if (url.pathname === '/api/v1/audio/voices') return json({ items: voices, total: 3, catalog: { status: 'connected' } });
    if (url.pathname === '/api/v1/conversations') {
      if (init.method === 'POST') {
        const created = { id: 'created', createdAt: '2026-11-23T03:00:00Z', audioSelection: { voiceRef: null, name: null, revision: 0 } };
        conversations.unshift(created); histories.set(created.id, []); return json(created, 201);
      }
      return json({ items: conversations });
    }
    const id = url.pathname.split('/')[4];
    if (url.pathname.startsWith('/api/v1/audio/records/') && readRecord) return readRecord();
    if (url.pathname.endsWith('/audio-selection')) {
      if (patch) return patch(body);
      const voice = voices.find(v => v.voiceRef === body.voiceRef);
      const saved = conversations.find(c => c.id === id);
      saved.audioSelection = { voiceRef: voice.voiceRef, name: voice.name, revision: body.expectedRevision + 1 };
      return json(saved.audioSelection);
    }
    if (url.pathname.endsWith('/history')) {
      if (readHistory) return readHistory(id, url.searchParams);
      const items = (histories.get(id) || []).filter(item => item.seq > Number(url.searchParams.get('afterSeq')));
      return json({ items, nextAfterSeq: items.at(-1)?.seq ?? Number(url.searchParams.get('afterSeq')), hasMore: false });
    }
    if (url.pathname.endsWith('/messages')) { const items = histories.get(id); items.push({ seq: (items.at(-1)?.seq ?? -1) + 1, role: 'user', text: body.text }); return json({ requestId: body.requestId, status: 'accepted' }, 202); }
    return json({});
  };
  const controller = createAudioChat({ onLogin() {}, onConfigure() {} });
  t.after(() => { controller.reset(); for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; } });
  controller.setContext({ mode: 'fixture', userId: 'user', providerRevision: 1, catalogVersion: 1 }); controller.activate(true);
  const ui = name => dom.document.getElementById('audioChat' + name);
  await until(() => !ui('NewBtn').disabled);
  if (!empty) await until(() => dom.EventSource.instances.length);
  return { dom, controller, voices, conversations, histories, calls, ui, json, setPatch: handler => { patch = handler; }, setHistory: handler => { readHistory = handler; }, setRecord: handler => { readRecord = handler; }, source: () => dom.EventSource.instances.at(-1) };
}

test('first send waits for snapshot; separate chunks render before completion and commit without duplicate bubbles', async t => {
  const f = await controllerFixture(t, { empty: true });
  let releaseHistory;
  const historyGate = new Promise(resolve => { releaseHistory = resolve; });
  f.setHistory(() => historyGate.then(() => f.json({ items: [], nextAfterSeq: -1, hasMore: false })));
  f.ui('Input').value = '先给我文案'; await f.ui('Form').dispatch('submit');
  await until(() => f.source());
  assert.equal(f.calls.filter(c => c.path.endsWith('/messages')).length, 0);
  f.source().emit('snapshot', { conversationId: 'created', activeRequestId: null, audioSelection: { voiceRef: null, name: null, revision: 0 } });
  await tick();
  assert.equal(f.ui('SendBtn').disabled, true);
  assert.equal(f.ui('NewBtn').disabled, true);
  assert.equal(f.calls.filter(c => c.path.endsWith('/messages')).length, 0);
  f.setHistory(null); releaseHistory();
  await until(() => f.calls.some(c => c.path.endsWith('/messages')));
  const requestId = f.calls.find(c => c.path.endsWith('/messages')).body.requestId;
  const source = f.source(); const attemptId = 'attempt-one';
  for (const [index, text] of ['第一段，', '第二段，', '第三段。'].entries()) {
    source.emit('text', { requestId, attemptId, index, text });
    assert.equal(f.ui('Timeline').querySelectorAll('.msg-assistant').length, 1);
    assert.equal(f.ui('Timeline').querySelector('.msg-assistant').textContent, ['第一段，', '第二段，', '第三段。'].slice(0, index + 1).join(''));
    assert.equal(f.ui('SendBtn').disabled, true);
  }
  const bubble = f.ui('Timeline').querySelector('.msg-assistant');
  source.emit('text', { requestId, attemptId, index: 2, text: '第三段。' });
  source.emit('message-committed', { requestId, attemptId, seq: 1, text: '第一段，第二段，第三段。' });
  source.emit('text', { requestId, attemptId: 'attempt-two', index: 0, text: '另一个步骤。' });
  source.emit('message-committed', { requestId, attemptId: 'attempt-two', seq: 2, text: '另一个步骤。' });
  f.histories.get('created').push({ seq: 1, role: 'assistant', text: '第一段，第二段，第三段。' }, { seq: 2, role: 'assistant', text: '另一个步骤。' });
  source.emit('state', { receipt: { requestId, status: 'completed' } });
  await until(() => !f.ui('SendBtn').disabled);
  assert.equal(f.ui('Timeline').querySelectorAll('.msg-assistant').length, 2);
  assert.equal(f.ui('Timeline').querySelector('.msg-assistant'), bubble);
  source.onerror(); assert.equal(f.ui('SendBtn').disabled, true);
  source.emit('snapshot', { conversationId: 'created', activeRequestId: null, receipt: { requestId, status: 'completed' } });
  await until(() => !f.ui('SendBtn').disabled);
  assert.equal(f.calls.filter(c => c.path.endsWith('/messages')).length, 1);
  f.ui('Input').value = '继续下一轮'; await f.ui('Form').dispatch('submit');
  await until(() => f.calls.filter(c => c.path.endsWith('/messages')).length === 2);
  const nextRequest = f.calls.filter(c => c.path.endsWith('/messages'))[1].body.requestId;
  assert.notEqual(nextRequest, requestId);
  // DSH restarts its attempt counter when resuming the same session for a new turn.
  source.emit('text', { requestId: nextRequest, attemptId, index: 0, text: '本轮临时草稿' });
  assert.equal(f.ui('Timeline').querySelectorAll('.msg-assistant').at(-1).textContent, '本轮临时草稿');
  source.emit('message-discarded', { requestId: nextRequest, attemptId });
  assert.equal(f.ui('Timeline').querySelectorAll('.msg-assistant').length, 2);
  assert.equal(f.ui('Timeline').querySelector('.msg-assistant'), bubble);
  source.emit('text', { requestId: nextRequest, attemptId: 'retry', index: 0, text: '重试成功正文' });
  const nextBubble = f.ui('Timeline').querySelectorAll('.msg-assistant').at(-1);
  source.emit('message-committed', { requestId: nextRequest, attemptId: 'retry', seq: 4, text: '重试成功正文' });
  f.histories.get('created').push({ seq: 4, role: 'assistant', text: '重试成功正文' });
  source.emit('state', { receipt: { requestId: nextRequest, status: 'completed' } });
  await until(() => !f.ui('SendBtn').disabled);
  assert.equal(f.ui('Timeline').querySelectorAll('.msg-assistant').length, 3);
  assert.equal(f.ui('Timeline').querySelectorAll('.msg-assistant').at(-1), nextBubble);
  assert.ok(!f.ui('Timeline').textContent.includes('本轮临时草稿'));
});

test('history failures preserve streamed text until a successful reconnect restores durable history', async t => {
  const f = await controllerFixture(t); const source = f.source();
  source.emit('snapshot', { conversationId: 'first', audioSelection: f.conversations[0].audioSelection });
  f.ui('Input').value = '流式正文'; await f.ui('Form').dispatch('submit');
  await until(() => f.calls.some(c => c.path.endsWith('/messages')));
  const requestId = f.calls.find(c => c.path.endsWith('/messages')).body.requestId;
  source.emit('text', { requestId, attemptId: 'attempt', index: 0, text: '收到的正文' });
  await tick();
  f.setHistory(() => f.json({ error: { code: 'UNAVAILABLE', message: 'fixture history unavailable' } }, 503));
  source.emit('state', { receipt: { requestId, status: 'completed' } });
  await until(() => f.ui('Feedback').textContent.includes('同步历史失败'));
  await until(() => !f.ui('SendBtn').disabled);
  assert.equal(f.ui('Timeline').querySelectorAll('.msg-assistant').length, 1);
  assert.equal(f.ui('Timeline').querySelector('.msg-assistant').textContent, '收到的正文');
  f.histories.get('first').push({ seq: 1, role: 'assistant', text: '收到的正文' });
  f.setHistory(null); source.onerror();
  source.emit('snapshot', { conversationId: 'first', activeRequestId: null, receipt: { requestId, status: 'completed' } });
  await until(() => f.ui('Timeline').querySelector('.msg-assistant')?.textContent === '收到的正文');
  assert.equal(f.ui('Timeline').querySelectorAll('.msg-assistant').length, 1);
  assert.equal(f.calls.filter(c => c.path.endsWith('/messages')).length, 1);
});

test('late work reuse cannot persist an old voice or overwrite a draft in another conversation', async t => {
  const f = await controllerFixture(t);
  f.source().emit('snapshot', { conversationId: 'first', audioSelection: f.conversations[0].audioSelection });
  const recordId = '40000000-0000-4000-8000-000000000001';
  let releaseRecord; let resolved = 0;
  const gate = new Promise(resolve => { releaseRecord = resolve; });
  f.setRecord(() => gate.then(() => { resolved++; return f.json({ recordId, text: '旧作品正文', voiceRef: f.voices[1].voiceRef, voiceSnapshot: { name: '音色 B' } }); }));
  f.source().emit('tool', { requestId: 'previous-work', tool: 'get_audio_job', job: { jobId, recordId, kind: 'tts', status: 'ready', errorCode: null, voiceRef: f.voices[1].voiceRef, text: '旧作品正文', parameters: { speed: 1, volume: 1, pitch: 0, format: 'mp3' }, recoverable: false, cancelRequested: false, assetIds: [assetId], outputs: [{ index: 0, assetId, durationMs: 1000, format: 'mp3' }] } });
  const reuse = f.ui('Timeline').querySelector('.audio-result-actions').children.find(node => node.textContent === '按这条继续修改');
  await reuse.click();
  await until(() => f.calls.filter(c => c.path.endsWith('/records/' + recordId)).length === 2);
  await f.ui('Conversations').children[1].firstChild.click();
  f.source().emit('snapshot', { conversationId: 'second', audioSelection: { voiceRef: null, name: null, revision: 0 } });
  f.ui('Input').value = '新会话草稿';
  releaseRecord(); await until(() => resolved === 2); await tick();
  assert.equal(f.calls.filter(c => c.path.endsWith('/audio-selection')).length, 0);
  assert.equal(f.ui('Input').value, '新会话草稿');
  assert.match(f.ui('VoiceLabel').textContent, /尚未选择/);
});

test('voice changes wait for acknowledgment, follow conversational revisions and stay isolated across views', async t => {
  const f = await controllerFixture(t); const source = f.source();
  source.emit('snapshot', { conversationId: 'first', audioSelection: f.conversations[0].audioSelection });
  await f.ui('LibraryBtn').click();
  await until(() => f.dom.document.getElementById('audioVoiceGrid').querySelectorAll('.voice-card').length === 3);
  const choose = index => f.dom.document.getElementById('audioVoiceGrid').querySelectorAll('.voice-card')[index].querySelectorAll('button').find(node => node.textContent === '选择音色');
  assert.equal(choose(2).disabled, true);
  let resolvePatch;
  f.setPatch(() => new Promise(resolve => { resolvePatch = resolve; }));
  const choosingB = choose(1).click();
  await until(() => resolvePatch);
  assert.match(f.ui('VoiceLabel').textContent, /音色 A/);
  assert.equal(f.ui('SendBtn').disabled, true);
  resolvePatch(f.json({ voiceRef: f.voices[1].voiceRef, name: '音色 B', revision: 2 }));
  await choosingB;
  await until(() => f.ui('VoiceLabel').textContent.includes('音色 B'));
  source.emit('audio-selection', { conversationId: 'first', selection: { voiceRef: f.voices[0].voiceRef, name: '音色 A', revision: 1 } });
  assert.match(f.ui('VoiceLabel').textContent, /音色 B/);
  source.emit('audio-selection', { conversationId: 'first', selection: { voiceRef: f.voices[0].voiceRef, name: '音色 A', revision: 3 } });
  source.emit('audio-selection', { conversationId: 'first', selection: { voiceRef: f.voices[1].voiceRef, name: '音色 B', revision: 4 } });
  f.ui('Input').value = '请配音'; await f.ui('Form').dispatch('submit');
  await until(() => f.calls.some(c => c.path.endsWith('/messages')));
  assert.equal(f.calls.find(c => c.path.endsWith('/messages')).body.audioContext.voiceRef, f.voices[1].voiceRef);
  await f.ui('StopBtn').click();
  assert.ok(f.calls.some(c => c.path.endsWith('/cancel')));
  source.emit('state', { receipt: { requestId: f.calls.find(c => c.path.endsWith('/messages')).body.requestId, status: 'cancelled' } });
  await until(() => !f.ui('SendBtn').disabled);
  await f.ui('LibraryBtn').click();
  const lateSelection = choose(0).click();
  await f.ui('Conversations').children[1].firstChild.click();
  await until(() => f.source() !== source);
  f.source().emit('snapshot', { conversationId: 'second', audioSelection: { voiceRef: null, name: null, revision: 0 } });
  resolvePatch(f.json({ voiceRef: f.voices[0].voiceRef, name: '音色 A', revision: 5 }));
  await lateSelection;
  source.emit('text', { requestId: 'old', attemptId: 'old', index: 0, text: '旧会话文本' });
  source.emit('audio-selection', { conversationId: 'first', selection: { voiceRef: f.voices[0].voiceRef, name: '音色 A', revision: 9 } });
  await tick();
  assert.match(f.ui('VoiceLabel').textContent, /尚未选择/);
  assert.ok(!f.ui('Timeline').textContent.includes('旧会话文本'));
  await f.ui('Conversations').children[0].firstChild.click();
  f.source().emit('snapshot', { conversationId: 'first', audioSelection: { voiceRef: f.voices[1].voiceRef, name: '音色 B', revision: 4 } });
  assert.match(f.ui('VoiceLabel').textContent, /音色 B/);
  f.setPatch(() => f.json({ error: { code: 'VOICE_UNAVAILABLE', message: 'unavailable' } }, 409));
  await f.ui('LibraryBtn').click(); await choose(0).click();
  await until(() => f.ui('Feedback').textContent.includes('VOICE_UNAVAILABLE'));
  assert.match(f.ui('VoiceLabel').textContent, /音色 B/);
});
