// Local deterministic HTTP fixture. No supplier credentials, models or business database are used.
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MODEL_REF = 'fixture-audio-model';
export const CHAT_REF = 'fixture-chat-model';
export const TTS_REF = 'fixture-tts-model';
export const CLONE_REF = 'fixture-clone-model';
export const FIXTURE_PARAMETERS = {
  speed: { min: .5, max: 2, default: 1 }, volume: { min: .1, max: 10, default: 1 },
  pitch: { min: -12, max: 12, default: 0 }, formats: ['wav', 'mp3'], defaultFormat: 'wav',
};
const names = ['清朗叙述', '温柔晚风', '故事讲述者', '明亮少年', '沉稳旁白', '轻快日常', '知性解说', '暖声陪伴', '晨间电台', '灵感之声', '自然独白', '清新短片', '午后阅读', '城市漫游', '柔和低语'];
// A real decodable 12-second PCM fixture, generated from a sine tone rather than a human sample.
export function fixtureWav(seconds = 12) {
  const frames = Math.round(16000 * seconds);
  const bytes = Buffer.alloc(44 + frames * 2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24); bytes.writeUInt32LE(32000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) bytes.writeInt16LE(Math.round(Math.sin(i / 16000 * Math.PI * 440 * 2) * 1800), 44 + i * 2);
  return bytes;
}
// Valid 1x1 RGBA PNG plus a legal textual chunk so regression downloads exceed 100 bytes.
export const fixturePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAMHRFWHRDb21tZW50AE1pbyBpc29sYXRlZCBsb2NhbCBmcm9udGVuZCB0ZXN0IGZpeHR1cmVqc9F8AAAADUlEQVR4nGNwXTLlPwAFLAJ9DuC1cwAAAABJRU5ErkJggg==', 'base64');

export function createAudioFixture() {
  const requests = [];
  const state = { voices: [], refreshes: 0, failure: null, modelFailure: null, refreshFailure: null, audioJobs: new Map(), records: new Map(), conversations: new Map(), assets: new Map(), imageJobs: new Map() };
  const streams = new Map();
  const identities = new Map();
  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-request-id': 'fixture-request' });
    res.end(JSON.stringify(body));
  };
  const fail = (res, code, status = 503) => send(res, status, { error: { code, message: code, requestId: 'fixture-request' } });
  const origin = () => 'http://127.0.0.1:' + server.address().port;
  function assetView(asset) {
    return { assetId: asset.id, id: asset.id, status: asset.status, state: asset.status, filename: asset.filename, contentType: asset.contentType, size: asset.bytes?.length || asset.size, downloadUrl: origin() + '/object/' + asset.id + '?signed=' + Date.now() };
  }
  function createReadyAsset(bytes, contentType, filename) {
    const asset = { id: randomUUID(), filename, contentType, bytes, status: 'ready' };
    state.assets.set(asset.id, asset); return asset;
  }
  function emit(id, type, data) {
    for (const res of streams.get(id) || []) res.write('event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n');
  }
  function historyItem(conversation, value) {
    const item = { seq: conversation.history.length, ...value }; conversation.history.push(item); return item;
  }
  function makeJob(input, kind = 'tts') {
    const identity = input.requestId;
    const digest = JSON.stringify(input);
    const existing = identities.get(identity);
    if (existing) return { conflict: existing.digest !== digest, job: state.audioJobs.get(existing.id) };
    const job = {
      jobId: randomUUID(), kind, status: 'queued', text: input.text || input.auditionText,
      parameters: input.parameters || { speed: 1, volume: 1, pitch: 0, format: 'wav' }, modelRef: input.modelRef,
      voiceRef: input.voiceRef || randomUUID(), voice: { name: input.name || '清朗叙述' },
      name: input.name, recordId: null, errorCode: null, recoverable: false, outputs: [], assetIds: [],
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), queries: 0,
    };
    state.audioJobs.set(job.jobId, job); identities.set(identity, { id: job.jobId, digest });
    return { job };
  }
  function finishJob(job) {
    if (job.status === 'ready' || job.status === 'cancelled' || job.status === 'unknown' || job.status === 'failed') return;
    const asset = createReadyAsset(fixtureWav(), 'audio/wav', 'mio-fixture.wav');
    job.status = 'ready'; job.recordId = randomUUID(); job.updatedAt = new Date().toISOString();
    job.outputs = [{ index: 0, assetId: asset.id, durationMs: 12000, format: 'wav' }]; job.assetIds = [asset.id];
    state.records.set(job.recordId, { ...job, recordId: job.recordId });
    if (job.kind === 'clone') state.voices.unshift({ voiceRef: job.voiceRef, name: job.name, source: 'voice_cloning', descriptions: ['由本地合成音频测试样本创建'], favorite: false, available: true, generationAvailable: true, previewAssetId: asset.id, createdAt: new Date().toISOString() });
  }
  function imageJob() {
    const asset = createReadyAsset(fixturePng, 'image/png', 'mio-fixture.png');
    const job = { jobId: randomUUID(), status: 'completed', requestedCount: 1, errorCode: null, assetIds: [asset.id], outputs: [{ index: 0, assetId: asset.id }] };
    state.imageJobs.set(job.jobId, job); return job;
  }
  async function completeTurn(id, body) {
    const conversation = state.conversations.get(id);
    if (!conversation || conversation.activeRequestId !== body.requestId) return;
    historyItem(conversation, { role: 'user', text: body.text, ...(body.imageAssetIds?.length ? { imageAssetIds: body.imageAssetIds } : {}) });
    const tool = (name, job) => { historyItem(conversation, { role: 'tool', tool: name, job }); emit(id, 'tool', { requestId: body.requestId, tool: name, job }); };
    let text;
    if (conversation.workspace === 'audio') {
      const namedVoice = state.voices.find(voice => body.text.includes(voice.name));
      if (namedVoice && /换成|换为|切换/.test(body.text)) {
        conversation.audioSelection = { voiceRef: namedVoice.voiceRef, name: namedVoice.name, revision: conversation.audioSelection.revision + 1 };
        emit(id, 'audio-selection', { conversationId: id, selection: conversation.audioSelection });
      }
      if (namedVoice && /换成|换为|切换/.test(body.text) && !/重新配|配音|生成/.test(body.text)) text = '已切换为' + namedVoice.name + '。';
      else if (/先给我文案|先.*文案|润色/.test(body.text) && !body.audioContext?.sample) text = '清晨的第一束光，照亮一个新的想法。让声音陪你，把灵感讲给世界听。确认文案后，选择音色再配音。';
      else {
        const audio = body.audioContext || {};
        const input = audio.sample ? { requestId: body.requestId, modelRef: audio.modelRef, name: audio.sample.name, auditionText: audio.sample.auditionText, sampleAssetId: audio.sample.assetId, sampleAuthorization: audio.sample.authorized } : { requestId: body.requestId, modelRef: audio.modelRef, voiceRef: conversation.audioSelection.voiceRef || audio.voiceRef || state.voices[0]?.voiceRef, text: body.text.replace(/^.*为以下文字配音：\s*/, ''), mode: 'standard', parameters: audio.parameters || { speed: 1, volume: 1, pitch: 0, format: 'wav' } };
        const { job } = makeJob(input, audio.sample ? 'clone' : 'tts');
        tool(audio.sample ? 'clone_audio_voice' : 'submit_audio_job', job);
        text = '音频任务已受理，可以在卡片中查看状态。';
      }
    } else {
      const previous = [...state.imageJobs.values()].at(-1);
      if (body.imageAssetIds?.length && previous) tool('get_image_job', previous);
      tool('submit_image_job', imageJob());
      text = body.imageAssetIds?.length ? '附图=true，已生成暖色变体。' : '已创建图片任务。';
    }
    const attemptId = randomUUID();
    const fragments = [text.slice(0, 3), text.slice(3, 6), text.slice(6)].filter(Boolean);
    for (const [index, fragment] of fragments.entries()) {
      if (state.beforeFragment) await state.beforeFragment({ id, index });
      else await new Promise(resolve => setTimeout(resolve, 5));
      if (conversation.activeRequestId !== body.requestId) return;
      emit(id, 'text', { requestId: body.requestId, attemptId, index, text: fragment });
    }
    if (state.beforeCommit) await state.beforeCommit();
    if (conversation.activeRequestId !== body.requestId) return;
    const committed = historyItem(conversation, { role: 'assistant', text });
    emit(id, 'message-committed', { requestId: body.requestId, attemptId, seq: committed.seq, text });
    conversation.receipt = { conversationId: id, requestId: body.requestId, status: 'completed' }; conversation.activeRequestId = null;
    emit(id, 'state', { receipt: conversation.receipt, audioSelection: conversation.audioSelection });
  }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fixture.invalid');
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    if (url.pathname.startsWith('/object/')) {
      const id = url.pathname.slice('/object/'.length); const asset = state.assets.get(id);
      if (!asset) return fail(res, 'ASSET_NOT_FOUND', 404);
      if (req.method === 'PUT') { asset.bytes = bytes; res.writeHead(200); res.end(); return; }
      if (!asset.bytes) return fail(res, 'ASSET_NOT_READY', 409);
      res.writeHead(200, { 'content-type': asset.contentType, 'content-length': asset.bytes.length, 'content-disposition': 'attachment; filename="' + asset.filename.replace(/["\r\n]/g, '') + '"', 'access-control-allow-origin': '*' }); res.end(asset.bytes); return;
    }
    let body = {}; try { if (bytes.length) body = JSON.parse(bytes.toString()); } catch { return fail(res, 'BODY_INVALID', 400); }
    requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), method: req.method, headers: req.headers, body });
    if (url.pathname === '/readyz') return send(res, 200, { status: 'ready', instanceId: 'audio-fixture' });
    if (url.pathname === '/api/auth/sign-in/email' || url.pathname === '/api/auth/sign-up/email') {
      res.setHeader('set-cookie', 'fixture-session=audio; Path=/; HttpOnly; SameSite=Lax');
      return send(res, 200, { user: { email: 'audio@example.test' } });
    }
    if (url.pathname === '/api/auth/sign-out') { res.setHeader('set-cookie', 'fixture-session=; Path=/; Max-Age=0'); return send(res, 200, { success: true }); }
    if (!req.headers.cookie?.includes('fixture-session=audio')) return fail(res, 'UNAUTHORIZED', 401);
    if (url.pathname === '/api/v1/me') return send(res, 200, { userId: 'fixture-user', sessionId: 'fixture-session' });
    if (url.pathname === '/api/auth/get-session') return send(res, 200, { user: { email: 'audio@example.test' } });
    const provider = { revision: 1, hasKey: true, masked: 'fixture', credentialAuthState: 'valid', catalog: { current: true, version: 1 } };
    if (url.pathname === '/api/v1/providers/onelink') return send(res, 200, provider);
    if (url.pathname === '/api/v1/providers/onelink/models') return send(res, 200, { provider, items: [
      { modelRef: CHAT_REF, modelId: 'fixture-chat', name: '本地对话测试模型', runnable: true, adaptation: { metadata: { inputModalities: ['text', 'image'] } } },
      ...['4.0', '4.5'].map(version => ({ modelRef: 'fixture-image-' + version, modelId: 'doubao-seedream-' + version, name: '本地生图测试 ' + version, runnable: false, image: { runnable: true } })),
    ] });
    if (url.pathname === '/api/v1/audio/models') {
      if (state.modelFailure) return fail(res, state.modelFailure);
      const operation = url.searchParams.get('operation');
      if (operation === 'tts' || operation === 'clone') return send(res, 200, { items: [{ modelRef: operation === 'tts' ? TTS_REF : CLONE_REF, modelId: 'fixture-' + operation, name: operation === 'tts' ? '本地配音测试模型' : '本地复刻测试模型', parameters: FIXTURE_PARAMETERS }] });
      return send(res, 200, { items: [{ modelRef: MODEL_REF, modelId: 'fixture-voice-directory', name: '本地音色测试模型', voice: { runnable: true, generationAvailable: false } }] });
    }
    if (url.pathname === '/api/v1/audio/voices/refresh') {
      if (req.method !== 'POST') return fail(res, 'METHOD_NOT_ALLOWED', 405);
      if (Object.keys(body).length !== 0) return fail(res, 'BODY_INVALID', 400);
      state.refreshes++; if (state.refreshFailure) return fail(res, state.refreshFailure);
      state.voices = names.map((name, index) => ({
        voiceRef: '00000000-0000-4000-8000-' + String(index + 1).padStart(12, '0'), name, source: ['system', 'voice_cloning', 'voice_generation'][index % 3],
        descriptions: index % 3 === 0 ? ['清晰自然的表达', '适合故事与日常叙述'] : ['本地测试音色，仅用于界面验证'],
        favorite: state.voices.find(voice => voice.name === name)?.favorite || false, available: index !== 14,
        language: null, accent: null, gender: null, age: null, tags: [], generationAvailable: true, previewAssetId: null,
        createdAt: new Date(1760000000000 - index * 1000).toISOString(),
      })); return send(res, 200, { status: 'connected', source: 'local', count: state.voices.length });
    }
    if (url.pathname === '/api/v1/audio/voices') {
      if (state.failure) return fail(res, state.failure);
      let voices = state.voices; const query = url.searchParams;
      if (query.has('search')) voices = voices.filter(v => (v.name + v.descriptions.join(' ')).includes(query.get('search')));
      if (query.has('source')) voices = voices.filter(v => v.source === query.get('source'));
      if (query.has('favorite')) voices = voices.filter(v => v.favorite === (query.get('favorite') === 'true'));
      const offset = Number(query.get('cursor') || 0); const limit = Number(query.get('limit') || 30);
      return send(res, 200, { catalog: { status: state.refreshes ? 'connected' : 'empty', errorCode: null, succeededAt: state.refreshes ? '2026-11-18T08:00:00Z' : null, current: true, stale: false }, total: voices.length, items: voices.slice(offset, offset + limit), nextCursor: offset + limit < voices.length ? String(offset + limit) : null });
    }
    if (url.pathname === '/api/v1/audio/jobs' || url.pathname === '/api/v1/audio/voices/clone') {
      const clone = url.pathname.endsWith('/clone');
      if (clone && (body.sampleAuthorization !== true || state.assets.get(body.sampleAssetId)?.status !== 'ready')) return fail(res, 'AUDIO_AUTHORIZATION_REQUIRED', 400);
      const result = makeJob(body, clone ? 'clone' : 'tts');
      return result.conflict ? fail(res, 'REQUEST_CONFLICT', 409) : send(res, 202, result.job);
    }
    const jobMatch = /^\/api\/v1\/audio\/jobs\/([^/]+)(?:\/(recover|cancel))?$/.exec(url.pathname);
    if (jobMatch) {
      const job = state.audioJobs.get(jobMatch[1]); if (!job) return fail(res, 'JOB_NOT_FOUND', 404);
      if (jobMatch[2] === 'cancel') job.status = 'cancelled';
      else if (jobMatch[2] === 'recover' && job.recoverable) { job.status = 'materializing'; job.recoverable = false; }
      else if (!jobMatch[2] && ++job.queries >= 2) finishJob(job);
      else if (!jobMatch[2] && job.status === 'queued') job.status = 'materializing';
      return send(res, 200, job);
    }
    if (url.pathname === '/api/v1/audio/records') return send(res, 200, { items: [...state.records.values()], nextCursor: null });
    const recordMatch = /^\/api\/v1\/audio\/records\/([^/]+)$/.exec(url.pathname);
    if (recordMatch) return state.records.has(recordMatch[1]) ? send(res, 200, state.records.get(recordMatch[1])) : fail(res, 'RECORD_NOT_FOUND', 404);
    const voiceMatch = /^\/api\/v1\/audio\/voices\/([^/]+)$/.exec(url.pathname);
    if (voiceMatch) {
      const voice = state.voices.find(v => v.voiceRef === decodeURIComponent(voiceMatch[1])); if (!voice) return fail(res, 'VOICE_NOT_FOUND', 404);
      if (req.method === 'PATCH') { if (typeof body.favorite !== 'boolean' || Object.keys(body).length !== 1) return fail(res, 'BODY_INVALID', 400); voice.favorite = body.favorite; }
      return send(res, 200, voice);
    }
    if (url.pathname === '/api/v1/assets/uploads') {
      const asset = { id: randomUUID(), filename: body.filename, contentType: body.contentType, size: body.size, status: 'pending' }; state.assets.set(asset.id, asset);
      return send(res, 201, { assetId: asset.id, uploadUrl: origin() + '/object/' + asset.id });
    }
    const assetMatch = /^\/api\/v1\/assets\/([^/]+)(\/complete)?$/.exec(url.pathname);
    if (assetMatch) {
      const asset = state.assets.get(assetMatch[1]); if (!asset) return fail(res, 'ASSET_NOT_FOUND', 404);
      if (assetMatch[2]) { if (asset.bytes?.length !== asset.size) return fail(res, 'ASSET_SIZE_MISMATCH', 409); asset.status = 'ready'; }
      return send(res, 200, assetView(asset));
    }
    const imageMatch = /^\/api\/v1\/compute\/images\/([^/]+)$/.exec(url.pathname);
    if (imageMatch) return state.imageJobs.has(imageMatch[1]) ? send(res, 200, state.imageJobs.get(imageMatch[1])) : fail(res, 'JOB_NOT_FOUND', 404);
    if (url.pathname === '/api/v1/conversations') {
      if (req.method === 'POST') {
        const conversation = { id: randomUUID(), createdAt: new Date().toISOString(), state: 'ready', modelRef: body.modelRef, workspace: body.workspace || 'image', history: [], activeRequestId: null, receipt: null, audioSelection: { voiceRef: null, name: null, revision: 0 } };
        state.conversations.set(conversation.id, conversation); return send(res, 201, conversation);
      }
      return send(res, 200, { items: [...state.conversations.values()].filter(c => c.workspace === (url.searchParams.get('workspace') || 'image')), nextAfter: null });
    }
    const conversationMatch = /^\/api\/v1\/conversations\/([^/]+)\/(history|events|messages|cancel|audio-selection)$/.exec(url.pathname);
    if (conversationMatch) {
      const id = conversationMatch[1]; const conversation = state.conversations.get(id); if (!conversation) return fail(res, 'CONVERSATION_NOT_FOUND', 404);
      const action = conversationMatch[2];
      if (action === 'audio-selection') {
        if (req.method !== 'PATCH') return fail(res, 'METHOD_NOT_ALLOWED', 405);
        if (conversation.workspace !== 'audio') return fail(res, 'AUDIO_CONTEXT_NOT_ALLOWED', 400);
        if (conversation.activeRequestId) return fail(res, 'CONVERSATION_BUSY', 409);
        if (body.expectedRevision !== conversation.audioSelection.revision) return fail(res, 'AUDIO_SELECTION_CONFLICT', 409);
        const voice = state.voices.find(voice => voice.voiceRef === body.voiceRef);
        if (!voice?.available || !voice.generationAvailable) return fail(res, 'VOICE_UNAVAILABLE', 409);
        conversation.audioSelection = { voiceRef: voice.voiceRef, name: voice.name, revision: body.expectedRevision + 1 };
        emit(id, 'audio-selection', { conversationId: id, selection: conversation.audioSelection });
        return send(res, 200, conversation.audioSelection);
      }
      if (action === 'history') {
        const after = Number(url.searchParams.get('afterSeq') || -1); const limit = Number(url.searchParams.get('limit') || 100); const all = conversation.history.filter(item => item.seq > after); const items = all.slice(0, limit);
        return send(res, 200, { items, nextAfterSeq: items.at(-1)?.seq ?? after, hasMore: all.length > items.length });
      }
      if (action === 'events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform' });
        res.write('event: snapshot\ndata: ' + JSON.stringify({ conversationId: id, activeRequestId: conversation.activeRequestId, receipt: conversation.receipt, audioSelection: conversation.audioSelection }) + '\n\n');
        if (!streams.has(id)) streams.set(id, new Set()); streams.get(id).add(res); res.once('close', () => streams.get(id)?.delete(res)); return;
      }
      if (action === 'cancel') { conversation.activeRequestId = null; emit(id, 'state', { receipt: { conversationId: id, requestId: conversation.receipt?.requestId, status: 'cancelled' } }); return send(res, 200, {}); }
      if (conversation.workspace !== 'audio' && body.audioContext) return fail(res, 'AUDIO_CONTEXT_INVALID', 400);
      conversation.activeRequestId = body.requestId; conversation.receipt = { conversationId: id, requestId: body.requestId, status: 'accepted' };
      send(res, 202, conversation.receipt); setTimeout(() => void completeTurn(id, body), 20); return;
    }
    return fail(res, 'NOT_FOUND', 404);
  });
  return { state, requests, server,
    async listen(port = 0) { server.listen(port, '127.0.0.1'); await once(server, 'listening'); return origin(); },
    async close() { server.closeAllConnections(); await new Promise(done => server.close(done)); },
  };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const fixture = createAudioFixture();
  console.log(await fixture.listen(Number(process.env.AUDIO_FIXTURE_PORT || 0)));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void fixture.close().then(() => process.exit(0)));
}
