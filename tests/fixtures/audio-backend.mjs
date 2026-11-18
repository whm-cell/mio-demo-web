// Local deterministic fixture; never connects to a provider or a database.
import http from 'node:http';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MODEL_REF = 'fixture-audio-model';
const names = ['清朗叙述', '温柔晚风', '故事讲述者', '明亮少年', '沉稳旁白', '轻快日常', '知性解说', '暖声陪伴', '晨间电台', '灵感之声', '自然独白', '清新短片', '午后阅读', '城市漫游', '柔和低语'];
export function createAudioFixture() {
  const requests = [];
  const state = { voices: [], refreshes: 0, failure: null, modelFailure: null, refreshFailure: null };
  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-request-id': 'fixture-request' });
    res.end(JSON.stringify(body));
  };
  const fail = (res, code, status = 503) => send(res, status, { error: { code, message: code, requestId: 'fixture-request' } });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fixture.invalid');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let body = {};
    try { if (chunks.length) body = JSON.parse(Buffer.concat(chunks).toString()); } catch { return fail(res, 'BODY_INVALID', 400); }
    requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), method: req.method, headers: req.headers, body });
    if (url.pathname === '/readyz') return send(res, 200, { status: 'ready', instanceId: 'audio-fixture' });
    if (url.pathname === '/api/auth/sign-in/email') {
      res.setHeader('set-cookie', 'fixture-session=audio; Path=/; HttpOnly; SameSite=Lax');
      return send(res, 200, { user: { email: 'audio@example.test' } });
    }
    if (url.pathname === '/api/auth/sign-out') {
      res.setHeader('set-cookie', 'fixture-session=; Path=/; Max-Age=0');
      return send(res, 200, { success: true });
    }
    if (!req.headers.cookie?.includes('fixture-session=audio')) return fail(res, 'UNAUTHORIZED', 401);
    if (url.pathname === '/api/v1/me') return send(res, 200, { userId: 'fixture-user', sessionId: 'fixture-session' });
    if (url.pathname === '/api/auth/get-session') return send(res, 200, { user: { email: 'audio@example.test' } });
    const provider = { revision: 1, hasKey: true, masked: 'fixture', credentialAuthState: 'valid', catalog: { current: true, version: 1 } };
    if (url.pathname === '/api/v1/providers/onelink') return send(res, 200, provider);
    if (url.pathname === '/api/v1/providers/onelink/models') return send(res, 200, { provider, items: [] });
    if (url.pathname === '/api/v1/conversations') return send(res, 200, { items: [] });
    if (url.pathname === '/api/v1/audio/models') {
      if (state.modelFailure) return fail(res, state.modelFailure);
      return send(res, 200, { items: [{ modelRef: MODEL_REF, modelId: 'fixture-voice-directory', name: '本地音色测试模型', voice: { runnable: true, generationAvailable: false } }] });
    }
    if (url.pathname === '/api/v1/audio/voices/refresh') {
      if (req.method !== 'POST') return fail(res, 'METHOD_NOT_ALLOWED', 405);
      if (body.modelRef !== MODEL_REF || Object.keys(body).length !== 1) return fail(res, 'BODY_INVALID', 400);
      state.refreshes++;
      if (state.refreshFailure) return fail(res, state.refreshFailure);
      state.voices = names.map((name, index) => ({
        voiceRef: '00000000-0000-4000-8000-' + String(index + 1).padStart(12, '0'),
        name, source: ['system', 'voice_cloning', 'voice_generation'][index % 3],
        descriptions: index % 3 === 0 ? ['清晰自然的表达', '适合故事与日常叙述'] : ['本地测试音色，仅用于界面验证'],
        favorite: state.voices.find((voice) => voice.name === name)?.favorite || false,
        available: index !== 14, language: null, accent: null, gender: null, age: null, tags: [],
        generationAvailable: false, previewAssetId: null, createdAt: new Date(1760000000000 - index * 1000).toISOString(),
      }));
      return send(res, 200, { status: 'connected', count: state.voices.length });
    }
    if (url.pathname === '/api/v1/audio/voices') {
      if (state.failure) return fail(res, state.failure);
      let voices = state.voices;
      const query = url.searchParams;
      if (query.has('search')) voices = voices.filter((v) => (v.name + v.descriptions.join(' ')).includes(query.get('search')));
      if (query.has('source')) voices = voices.filter((v) => v.source === query.get('source'));
      if (query.has('favorite')) voices = voices.filter((v) => v.favorite === (query.get('favorite') === 'true'));
      const offset = Number(query.get('cursor') || 0);
      const limit = Number(query.get('limit') || 30);
      return send(res, 200, {
        catalog: { status: state.refreshes ? 'connected' : 'empty', errorCode: null, succeededAt: state.refreshes ? '2026-11-18T08:00:00Z' : null, current: true, stale: false },
        items: voices.slice(offset, offset + limit), nextCursor: offset + limit < voices.length ? String(offset + limit) : null,
      });
    }
    const match = /^\/api\/v1\/audio\/voices\/([^/]+)$/.exec(url.pathname);
    if (match) {
      const voice = state.voices.find((v) => v.voiceRef === decodeURIComponent(match[1]));
      if (!voice) return fail(res, 'VOICE_NOT_FOUND', 404);
      if (req.method === 'PATCH') {
        if (typeof body.favorite !== 'boolean' || Object.keys(body).length !== 1) return fail(res, 'BODY_INVALID', 400);
        voice.favorite = body.favorite;
      }
      return send(res, 200, voice);
    }
    return fail(res, 'NOT_FOUND', 404);
  });
  return {
    state, requests, server,
    async listen(port = 0) { server.listen(port, '127.0.0.1'); await once(server, 'listening'); return 'http://127.0.0.1:' + server.address().port; },
    async close() { server.closeAllConnections(); await new Promise((done) => server.close(done)); },
  };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const fixture = createAudioFixture();
  console.log(await fixture.listen(Number(process.env.AUDIO_FIXTURE_PORT || 0)));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void fixture.close().then(() => process.exit(0)));
}
