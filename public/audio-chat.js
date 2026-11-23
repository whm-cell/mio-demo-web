import {
  ApiError, cancelAudioJob, cancelConversationTurn, createConversation, getAsset,
  getAudioJob, getAudioRecord, getConversationHistory, listAudioOperationModels,
  listConversations, listOnelinkModels, openConversationEvents, recoverAudioJob,
  sendConversationMessage, setConversationAudioSelection, uploadAudioSample,
} from './api.js';
import { createAudioWorkspace } from './audio.js';

const POLL_MS = 1500;
const TERMINAL_TURNS = new Set(['completed', 'cancelled', 'failed', 'unknown']);
const ACTIVE_JOBS = new Set(['queued', 'accepted', 'submitted', 'processing', 'materializing']);
const AUDIO_TOOLS = new Set(['submit_audio_job', 'get_audio_job', 'clone_audio_voice']);
const STATUS_LABELS = {
  queued: '等待执行', accepted: '已受理', submitted: '已提交供应商', processing: '音频生成中',
  materializing: '正在验证并保存音频', ready: '音频已就绪', failed: '任务失败',
  unknown: '提交结果未知', cancelled: '已取消',
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEFAULT_AUDITION = '你好，这是我的专属声音。愿每一个想法，都能被听见。';

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(text, className, handler) {
  const node = element('button', className, text);
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}
function errorLabel(error) {
  const hints = {
    UNAUTHORIZED: '登录已失效，请重新登录。', AUDIO_UNAVAILABLE: '音频执行服务尚未就绪，请检查后端配置与迁移。',
    ADAPTER_PENDING: '当前模型尚无可执行的音频适配，请选择已开放模型。',
    PROVIDER_NOT_CONFIGURED: '请先配置并测试 OneLink Key。', REQUEST_CONFLICT: '这次请求与已受理的内容不同，请重新发送。',
    AUDIO_SAMPLE_INVALID: '样本须为 MP3、WAV 或 M4A，≤20 MiB，实测时长 10–300 秒。',
    AUDIO_AUTHORIZATION_REQUIRED: '请先确认有权使用这份样本，并授权本次复刻。',
    AUDIO_SAMPLE_AUTHORIZATION_REQUIRED: '请先确认有权使用这份样本，并授权本次复刻。',
    AUDIO_OPERATION_UNAVAILABLE: '当前模型的音频操作尚未开放，请选择后端已就绪的模型。',
    AUDIO_REQUEST_CONFLICT: '这次请求与已受理的内容不同，请重新发送。',
    AUDIO_SELECTION_CONFLICT: '音色设置已更新，请确认当前音色后重试。',
    CONVERSATION_BUSY: '回复期间暂不能切换音色，请等待回复结束。',
    VOICE_UNAVAILABLE: '该音色暂不能用于生成，请选择其他音色。',
    VOICE_NOT_FOUND: '该音色不可用或不属于当前账户。',
    NOT_FOUND: '当前后端尚未提供此音频接口，请检查运行环境和服务版本。',
  };
  return (hints[error?.code] || error?.message || '请求失败，请稍后重试。')
    + (error instanceof ApiError ? ` [${error.code}]` : '')
    + (error?.requestId ? ` · 请求 ID：${error.requestId}` : '');
}
export function audioAssetUrl(value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value, globalThis.location?.origin || 'http://localhost');
    return ['https:', 'http:'].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}
export function mergeAudioJob(previous, incoming) {
  if (!incoming?.jobId || !UUID.test(incoming.jobId)) return previous || null;
  if (previous && previous.jobId !== incoming.jobId) return previous;
  if (previous?.status === 'ready' && incoming.status !== 'ready') return previous;
  if (previous?.status === 'cancelled' && ACTIVE_JOBS.has(incoming.status)) return previous;
  const order = { queued: 0, accepted: 0, submitted: 1, processing: 2, materializing: 3 };
  if (previous && order[incoming.status] < order[previous.status]) return previous;
  if (previous?.updatedAt && incoming.updatedAt && new Date(previous.updatedAt) > new Date(incoming.updatedAt)) return previous;
  const merged = { ...previous, ...incoming };
  // Presentation metadata can omit these details; preserve them until GET supplies the frozen record.
  for (const key of ['text', 'parameters', 'voice', 'voiceRef', 'modelRef', 'recordId']) {
    if (incoming[key] === undefined && previous?.[key] !== undefined) merged[key] = previous[key];
  }
  if (!incoming.outputs?.length && previous?.outputs?.length) merged.outputs = previous.outputs;
  if (!incoming.assetIds?.length && previous?.assetIds?.length) merged.assetIds = previous.assetIds;
  return merged;
}
export function readAudioParameters(model, values = {}) {
  const constraints = model?.parameters || {};
  const parameters = {};
  for (const name of ['speed', 'volume', 'pitch']) {
    const rule = constraints[name];
    if (!rule) continue;
    const value = values[name] === '' || values[name] === undefined ? rule.default : Number(values[name]);
    if (!Number.isFinite(value) || value < rule.min || value > rule.max || (name === 'pitch' && !Number.isInteger(value))) throw new Error(`${{ speed: '语速', volume: '音量', pitch: '声调' }[name]}须在 ${rule.min}–${rule.max} 之间${name === 'pitch' ? '，且为整数' : ''}。`);
    parameters[name] = value;
  }
  const formats = constraints.formats || [];
  if (formats.length) {
    const format = values.format || constraints.defaultFormat;
    if (!formats.includes(format)) throw new Error('请选择当前模型支持的音频格式。');
    parameters.format = format;
  }
  return parameters;
}
function unwrapJob(value) { return value?.job || value; }
function displayDuration(durationMs) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return '时长等待验证';
  const seconds = durationMs / 1000;
  return seconds < 60 ? `${seconds.toFixed(1)} 秒` : `${Math.floor(seconds / 60)} 分 ${(seconds % 60).toFixed(0)} 秒`;
}
function boundedText(text, max, label, maxBytes = 80 * 1024) {
  if (typeof text !== 'string' || !text.trim() || !text.isWellFormed() || Array.from(text).length > max || new TextEncoder().encode(text).length > maxBytes) {
    throw new Error(`${label}不能为空，且最多 ${max} 个 Unicode 字符、${maxBytes / 1024} KiB。`);
  }
  return text.trim();
}

/** Each workspace owns its conversation, stream and timers; accepted jobs outlive the browser. */
export function createAudioChat({ getContext, onConfigure, onLogin }) {
  const names = ['Model', 'NewBtn', 'Conversations', 'EmptyConversations', 'StreamStatus', 'ConversationId',
    'LibraryBtn', 'CloseLibraryBtn', 'StopBtn', 'Feedback', 'Timeline', 'TtsBtn', 'CloneBtn', 'VoiceLabel',
    'Readiness', 'TtsControls', 'TtsModel', 'Speed', 'Volume', 'Pitch', 'Format', 'CloneControls', 'CloneModel',
    'CloneName', 'SampleFile', 'SampleLimits', 'SampleStatus', 'ClearSampleBtn', 'Audition', 'SampleAuthorized', 'Form', 'Input',
    'SendBtn', 'PresetNarration', 'PresetRewrite', 'PresetSpeed'];
  const ui = Object.fromEntries(names.map(name => [name, document.getElementById('audioChat' + name)]));
  const libraryDialog = document.getElementById('audioLibraryDialog');
  let context = null;
  let contextKey = '';
  let epoch = 0;
  let conversationEpoch = 0;
  let active = false;
  let loaded = false;
  let loading = false;
  let mode = 'tts';
  let selectedVoice = null;
  let selectionRevision = 0;
  let selectionSaving = false;
  let streamReady = false;
  const streamWaiters = new Set();
  const liveMessages = new Map();
  let sample = null;
  let sampleUploading = false;
  let sampleEpoch = 0;
  let chatModels = [];
  let ttsModels = [];
  let cloneModels = [];
  let conversations = [];
  let conversationId = null;
  let history = [];
  let afterSeq = -1;
  let reconciling = null;
  let reconcileAgain = false;
  let stream = null;
  let turn = null;
  let submitting = false;
  let completedTurns = new Set();
  const jobs = new Map();
  const jobNodes = new Map();
  const messageNodes = new Map();
  const timers = new Map();
  const pollInflight = new Set();
  const assets = new Map();
  const assetInflight = new Map();
  const records = new Map();
  const recordInflight = new Map();
  const library = createAudioWorkspace({ onConfigure, onLogin, onSelect: selectVoice });

  function feedback(text = '', level = 'info') {
    ui.Feedback.textContent = text;
    ui.Feedback.className = text ? 'notice notice-' + level : 'notice hidden';
  }
  function signedIn() { return Boolean(context?.userId); }
  function modelForCurrentMode() {
    return mode === 'clone' ? cloneModels.find(m => m.modelRef === ui.CloneModel.value) : ttsModels.find(m => m.modelRef === ui.TtsModel.value);
  }
  function renderControls() {
    const hasChat = Boolean(ui.Model.value || conversationId);
    const currentModel = modelForCurrentMode();
    const cloneLimits = cloneModels.find(m => m.modelRef === ui.CloneModel.value)?.parameters;
    const sampleTooLarge = sample && sample.size > Math.min(20 * 1024 * 1024, cloneLimits?.sampleMaxBytes || 20 * 1024 * 1024);
    const busy = submitting || selectionSaving || Boolean(turn);
    ui.Model.disabled = busy || loading || !chatModels.length;
    ui.NewBtn.disabled = !signedIn() || busy || loading || !ui.Model.value;
    ui.SendBtn.disabled = !signedIn() || busy || (conversationId && !streamReady) || !hasChat || sampleUploading || (mode === 'clone' && (!currentModel || !sample || sampleTooLarge || !ui.SampleAuthorized.checked));
    ui.SendBtn.textContent = submitting ? '正在发送…' : conversationId && !streamReady ? '连接中…' : turn ? '回复中…' : mode === 'clone' ? '发送复刻请求' : '发送';
    ui.StopBtn.classList.toggle('hidden', !turn);
    ui.TtsBtn.classList.toggle('active', mode === 'tts');
    ui.TtsBtn.setAttribute('aria-pressed', String(mode === 'tts'));
    ui.CloneBtn.classList.toggle('active', mode === 'clone');
    ui.CloneBtn.setAttribute('aria-pressed', String(mode === 'clone'));
    ui.TtsControls.classList.toggle('hidden', mode !== 'tts');
    ui.CloneControls.classList.toggle('hidden', mode !== 'clone');
    ui.VoiceLabel.textContent = selectedVoice ? '当前音色：' + selectedVoice.name : '尚未选择音色 · 可在音色面板选择';
    ui.Readiness.textContent = !signedIn() ? '登录后可使用音频对话。'
      : !chatModels.length && !conversationId ? '暂无可用对话模型，请配置 Key 并发现模型目录。'
      : !currentModel ? (mode === 'clone' ? '后端尚无可用复刻模型。' : '后端尚无可用配音模型，可以先对话编写文案。')
      : mode === 'clone' ? (sampleTooLarge ? '当前样本超过所选模型的限制，请重新上传。' : '上传样本并确认授权后，发送复刻请求。格式和时长由后端检测。')
      : '配音参数按模型能力设置；生成需要选定音色，也可以在对话中明确指定音色和参数。';
    ui.TtsModel.disabled = busy || loading || !ttsModels.length;
    ui.CloneModel.disabled = busy || loading || !cloneModels.length;
    ui.LibraryBtn.disabled = !signedIn() || busy;
    ui.SampleFile.disabled = !signedIn() || sampleUploading || busy;
    ui.ClearSampleBtn.classList.toggle('hidden', !sample && !sampleUploading);
    ui.ClearSampleBtn.disabled = busy;
    ui.SampleAuthorized.disabled = !sample || sampleUploading || busy;
    ui.SampleLimits.textContent = `声音样本 · MP3 / WAV / M4A，≤${Math.min(20 * 1024 * 1024, cloneLimits?.sampleMaxBytes || 20 * 1024 * 1024) / 1024 / 1024} MiB，${Math.max(10, cloneLimits?.sampleMinSeconds || 10)}–${Math.min(300, cloneLimits?.sampleMaxSeconds || 300)} 秒`;
    ui.ConversationId.textContent = conversationId ? '音频会话 · ' + conversationId : '把文字、想法变成可以听见的作品。';
  }
  function fillModels(select, models, placeholder) {
    const previous = select.value;
    select.replaceChildren();
    if (!models.length) {
      const option = element('option', '', placeholder); option.value = ''; select.append(option);
    } else {
      for (const model of models) {
        const option = element('option', '', model.name || model.modelId); option.value = model.modelRef; select.append(option);
      }
      if (models.some(m => m.modelRef === previous)) select.value = previous;
    }
  }
  function applyParameterModel(values = {}) {
    const model = ttsModels.find(m => m.modelRef === ui.TtsModel.value);
    const constraints = model?.parameters || {};
    for (const name of ['speed', 'volume', 'pitch']) {
      const input = ui[name[0].toUpperCase() + name.slice(1)];
      const rule = constraints[name];
      input.disabled = !rule;
      if (rule) {
        input.min = String(rule.min); input.max = String(rule.max);
        input.value = String(values[name] ?? rule.default);
        input.title = `${rule.min}–${rule.max}`;
      } else input.value = '';
    }
    ui.Format.replaceChildren();
    for (const format of constraints.formats || []) {
      const option = element('option', '', format.toUpperCase()); option.value = format; ui.Format.append(option);
    }
    ui.Format.value = values.format || constraints.defaultFormat || '';
    ui.Format.disabled = !(constraints.formats?.length);
  }
  function renderConversations() {
    ui.Conversations.replaceChildren();
    ui.EmptyConversations.classList.toggle('hidden', conversations.length > 0);
    for (const conversation of conversations) {
      const item = element('li', 'conv-item');
      const label = '音频会话 · ' + new Date(conversation.createdAt).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const choose = button(label, 'conv-item-btn' + (conversation.id === conversationId ? ' active' : ''), () => void selectConversation(conversation.id));
      choose.setAttribute('aria-current', conversation.id === conversationId ? 'true' : 'false');
      item.append(choose); ui.Conversations.append(item);
    }
  }
  function applySelection(selection) {
    if (!selection || !Number.isSafeInteger(selection.revision) || selection.revision < selectionRevision) return;
    selectionRevision = selection.revision;
    selectedVoice = selection.voiceRef ? { voiceRef: selection.voiceRef, name: selection.name } : null;
    const saved = conversations.find(item => item.id === conversationId);
    if (saved) saved.audioSelection = selection;
    renderControls();
  }
  async function selectVoice(voice, { readPreset = false } = {}) {
    if (turn || submitting || selectionSaving) { feedback('请等待当前回复结束后再切换音色。', 'warn'); return false; }
    if (voice.available === false || voice.generationAvailable === false) { feedback('该音色暂不能用于生成。', 'warn'); return false; }
    const id = conversationId; const generation = epoch; const view = conversationEpoch;
    selectionSaving = true; renderControls();
    try {
      if (id) {
        const selection = await setConversationAudioSelection(id, voice.voiceRef, selectionRevision);
        if (generation !== epoch || view !== conversationEpoch) return false;
        applySelection(selection);
      } else selectedVoice = { voiceRef: voice.voiceRef, name: voice.name, source: voice.source };
      mode = 'tts';
      if (readPreset) ui.Input.value = '请使用当前音色为以下文字配音：\n你好，欢迎来到 Mio。把每一个灵感，变成可以听见的故事。';
      libraryDialog.close(); ui.Input.focus();
      feedback(id ? '已切换为：' + selectedVoice.name : '已选择音色，创建会话时保存。');
      return true;
    } catch (error) {
      if (generation === epoch && view === conversationEpoch) {
        feedback('切换音色失败：' + errorLabel(error), 'error');
        if (error?.code === 'AUDIO_SELECTION_CONFLICT') connect();
      }
      return false;
    } finally { if (generation === epoch && view === conversationEpoch) { selectionSaving = false; renderControls(); } }
  }
  function setMode(next) { mode = next; feedback(); renderControls(); }

  async function load() {
    if (!signedIn() || loading) return;
    const generation = epoch;
    loading = true; renderControls();
    const results = await Promise.allSettled([
      listOnelinkModels(), listAudioOperationModels('tts'), listAudioOperationModels('clone'), listConversations(50, 'audio'),
    ]);
    if (generation !== epoch) return;
    const [chats, tts, clones, list] = results;
    chatModels = chats.status === 'fulfilled' ? (chats.value.items || []).filter(m => m.chat?.runnable || m.runnable) : [];
    ttsModels = tts.status === 'fulfilled' ? tts.value.items || [] : [];
    cloneModels = clones.status === 'fulfilled' ? clones.value.items || [] : [];
    conversations = list.status === 'fulfilled' ? list.value.items || [] : [];
    fillModels(ui.Model, chatModels, '暂无可用对话模型');
    fillModels(ui.TtsModel, ttsModels, '暂无可用配音模型');
    fillModels(ui.CloneModel, cloneModels, '暂无可用复刻模型');
    applyParameterModel();
    loading = false; loaded = true;
    renderConversations(); renderControls();
    if (list.status === 'rejected') feedback('读取音频会话失败：' + errorLabel(list.reason), 'error');
    else if (chats.status === 'rejected') feedback('读取对话模型失败：' + errorLabel(chats.reason), 'error');
    else if (tts.status === 'rejected' && clones.status === 'rejected') feedback('读取音频能力失败：' + errorLabel(tts.reason), 'warn');
    if (conversations.length && !conversationId && active) await selectConversation(conversations[0].id);
    else renderTimeline();
  }
  function closeResources() {
    stream?.close(); stream = null; streamReady = false;
    for (const waiter of streamWaiters) waiter.fail(new Error('会话连接已切换，请重试。'));
    streamWaiters.clear();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    pollInflight.clear();
  }
  async function selectConversation(id, creating = false) {
    conversationEpoch++;
    closeResources();
    conversationId = id; history = []; afterSeq = -1; turn = null; submitting = creating; reconciling = null; reconcileAgain = false;
    selectionRevision = 0; selectedVoice = null; selectionSaving = false;
    applySelection(conversations.find(item => item.id === id)?.audioSelection);
    jobs.clear(); jobNodes.clear(); messageNodes.clear(); liveMessages.clear(); completedTurns.clear();
    ui.Timeline.replaceChildren();
    renderConversations(); renderControls(); renderTimeline();
    if (id && active) {
      connect();
      await reconcile();
    }
  }
  async function newConversation() {
    if (!signedIn()) return onLogin();
    if (!ui.Model.value) { feedback('请选择可用对话模型。', 'warn'); return null; }
    const generation = epoch;
    let view = conversationEpoch;
    const previousId = conversationId;
    const pendingVoice = previousId ? null : selectedVoice;
    submitting = true; renderControls();
    try {
      const created = await createConversation(ui.Model.value, 'audio');
      if (generation !== epoch || conversationEpoch !== view) return null;
      conversations.unshift(created);
      const selecting = selectConversation(created.id, true);
      view = conversationEpoch;
      await selecting;
      if (generation !== epoch || conversationEpoch !== view) return null;
      if (pendingVoice) {
        const selection = await setConversationAudioSelection(created.id, pendingVoice.voiceRef, selectionRevision);
        if (generation !== epoch || conversationEpoch !== view) return null;
        applySelection(selection);
      }
      return created.id;
    } catch (error) {
      if (generation === epoch && conversationEpoch === view) feedback(errorLabel(error), 'error');
      return null;
    } finally { if (generation === epoch && conversationEpoch === view) { submitting = false; renderControls(); } }
  }
  function ensureTurn(requestId) {
    if (completedTurns.has(requestId)) return null;
    if (!turn || turn.requestId !== requestId) turn = { requestId, text: '', pendingText: null, status: 'accepted' };
    return turn;
  }
  async function reconcile() {
    const id = conversationId;
    const generation = epoch;
    const view = conversationEpoch;
    if (!id) return;
    if (reconciling) { reconcileAgain = true; return reconciling; }
    const pending = (async () => {
      do {
        reconcileAgain = false;
        let more = true;
        let pages = 0;
        while (more && pages++ < 100) {
          const page = await getConversationHistory(id, afterSeq, 100);
          if (generation !== epoch || conversationEpoch !== view) return;
          const known = new Set(history.map(m => m.seq));
          for (const item of page.items || []) {
            if (!known.has(item.seq)) { history.push(item); known.add(item.seq); }
            if (item.role === 'tool' && AUDIO_TOOLS.has(item.tool) && item.job) registerJob(item.job);
            if (item.role === 'user' && turn?.pendingText === item.text) turn.pendingText = null;
          }
          if (typeof page.nextAfterSeq === 'number' && page.nextAfterSeq > afterSeq) afterSeq = page.nextAfterSeq;
          else if (page.hasMore) throw new Error('历史游标未推进，请重新打开会话。');
          more = Boolean(page.hasMore);
        }
      } while (reconcileAgain && generation === epoch && conversationEpoch === view);
      renderTimeline();
      return true;
    })().catch(error => { if (generation === epoch && conversationEpoch === view) feedback('同步历史失败：' + errorLabel(error), 'error'); return false; })
      .finally(() => { if (reconciling === pending) reconciling = null; });
    reconciling = pending;
    return pending;
  }
  async function awaitStream(id) {
    if (streamReady && conversationId === id) return;
    await new Promise((resolve, reject) => {
      const waiter = { done: () => { clearTimeout(timer); streamWaiters.delete(waiter); resolve(); }, fail: error => { clearTimeout(timer); streamWaiters.delete(waiter); reject(error); } };
      const timer = setTimeout(() => waiter.fail(new Error('实时连接尚未就绪，请稍后重新发送。')), 10000);
      streamWaiters.add(waiter);
    });
    if (conversationId !== id || !streamReady) throw new Error('会话连接已切换，请重试。');
  }
  function connect() {
    if (!active || !conversationId) return;
    stream?.close(); streamReady = false;
    const id = conversationId;
    const generation = epoch;
    const source = openConversationEvents(id);
    stream = source;
    const current = () => active && generation === epoch && conversationId === id && stream === source;
    const parse = event => { try { return JSON.parse(event.data); } catch { return null; } };
    const terminal = receipt => {
      completedTurns.add(receipt.requestId);
      if (completedTurns.size > 100) completedTurns.delete(completedTurns.values().next().value);
      if (receipt.error) feedback(`对话已结束：${receipt.status} [${receipt.error}]`, 'warn');
      void reconcile().then(synced => {
        if (!current()) return;
        if (synced) for (const [key, message] of liveMessages) if (message.requestId === receipt.requestId && message.seq === undefined) liveMessages.delete(key);
        if (!receipt.requestId || turn?.requestId === receipt.requestId) turn = null;
        renderControls(); renderTimeline();
      });
    };
    source.onopen = () => {
      if (!current()) return;
      ui.StreamStatus.textContent = '正在同步会话…'; ui.StreamStatus.className = 'pill pill-muted';
      void reconcile();
    };
    source.addEventListener('snapshot', event => {
      if (!current()) return;
      const data = parse(event);
      if (!data || data.conversationId !== id) return;
      // Transient chunks are not replayed. Reconcile committed history after every reconnect.
      for (const [key, message] of liveMessages) if (message.seq === undefined) liveMessages.delete(key);
      applySelection(data.audioSelection);
      streamReady = true;
      ui.StreamStatus.textContent = '实时流已连接'; ui.StreamStatus.className = 'pill pill-success';
      for (const waiter of [...streamWaiters]) waiter.done();
      void reconcile();
      if (data?.activeRequestId) {
        const live = ensureTurn(data.activeRequestId); if (live) live.status = data.receipt?.status || 'accepted';
      } else if (data?.receipt && TERMINAL_TURNS.has(data.receipt.status)) terminal(data.receipt);
      renderControls();
    });
    const text = event => {
      if (!current()) return;
      const data = parse(event); if (!data?.requestId || typeof data.text !== 'string') return;
      const live = ensureTurn(data.requestId); if (!live) return;
      const key = data.requestId + ':' + (data.attemptId || 'legacy');
      let message = liveMessages.get(key);
      if (!message) { message = { requestId: data.requestId, text: '', index: -1 }; liveMessages.set(key, message); }
      if (message.seq !== undefined || (Number.isSafeInteger(data.index) && data.index <= message.index)) return;
      if (Number.isSafeInteger(data.index)) message.index = data.index;
      message.text += data.text; renderTimeline(); renderControls();
    };
    source.addEventListener('text', text); source.addEventListener('delta', text);
    source.addEventListener('message-discarded', event => {
      if (!current()) return;
      const data = parse(event); if (!data?.requestId || !data.attemptId) return;
      const key = data.requestId + ':' + data.attemptId;
      liveMessages.delete(key); messageNodes.delete('live:' + key); renderTimeline();
    });
    source.addEventListener('message-committed', event => {
      if (!current()) return;
      const data = parse(event);
      if (!data?.requestId || !data.attemptId || !Number.isSafeInteger(data.seq) || typeof data.text !== 'string') return;
      const key = data.requestId + ':' + data.attemptId;
      const live = liveMessages.get(key);
      if (live) {
        live.seq = data.seq;
        const node = messageNodes.get('live:' + key);
        if (node) messageNodes.set('history:' + data.seq, node);
      }
      if (data.text && !history.some(item => item.seq === data.seq)) history.push({ seq: data.seq, role: 'assistant', text: data.text, ...(data.interrupted ? { interrupted: true } : {}) });
      renderTimeline();
    });
    source.addEventListener('audio-selection', event => {
      if (!current()) return;
      const data = parse(event); if (data?.conversationId === id) applySelection(data.selection);
    });
    source.addEventListener('tool', event => {
      if (!current()) return;
      const data = parse(event);
      if (data && AUDIO_TOOLS.has(data.tool) && data.job) { registerJob(data.job); renderTimeline(); }
    });
    const state = event => {
      if (!current()) return;
      const data = parse(event); const receipt = data?.receipt || data;
      if (!receipt?.status) return;
      if (TERMINAL_TURNS.has(receipt.status)) terminal(receipt);
      else { const live = ensureTurn(receipt.requestId); if (live) live.status = receipt.status; renderControls(); }
    };
    source.addEventListener('state', state); source.addEventListener('end', state);
    source.addEventListener('error', event => {
      if (!current() || !event.data) return;
      const data = parse(event); if (data?.code) feedback('实时流错误：' + data.code, 'error');
      streamReady = false;
      for (const waiter of [...streamWaiters]) waiter.fail(new Error(data?.code || '实时连接不可用'));
      if (data?.code === 'UNAUTHORIZED') { source.close(); ui.StreamStatus.textContent = '登录已失效'; }
      renderControls();
    });
    source.onerror = () => {
      if (!current()) return;
      streamReady = false; renderControls();
      ui.StreamStatus.textContent = source.readyState === 2 ? '实时流已关闭' : '实时流重连中…';
      ui.StreamStatus.className = 'pill pill-warn';
    };
  }
  function messageNode(key, role, text) {
    let row = messageNodes.get(key);
    if (!row) {
      row = element('article', 'msg-row msg-' + role);
      row.append(element('div', 'msg-bubble audio-message-text'));
      messageNodes.set(key, row);
    }
    if (row.firstChild.textContent !== text) row.firstChild.textContent = text;
    return row;
  }
  function renderTimeline() {
    const desired = [];
    const shownJobs = new Set();
    for (const item of [...history].sort((a, b) => a.seq - b.seq)) {
      if (item.role === 'user' || item.role === 'assistant') desired.push(messageNode('history:' + item.seq, item.role, item.text || ''));
      else if (item.role === 'tool' && AUDIO_TOOLS.has(item.tool) && jobs.has(item.job?.jobId) && !shownJobs.has(item.job.jobId)) {
        shownJobs.add(item.job.jobId); desired.push(jobNode(item.job.jobId));
      }
    }
    if (turn?.pendingText) desired.push(messageNode('user:' + turn.requestId, 'user', turn.pendingText));
    for (const [key, message] of liveMessages) if (message.seq === undefined && message.text) desired.push(messageNode('live:' + key, 'assistant', message.text));
    for (const jobId of jobs.keys()) if (!shownJobs.has(jobId)) desired.push(jobNode(jobId));
    if (!desired.length) {
      let welcome = messageNodes.get('welcome');
      if (!welcome) {
        welcome = element('div', 'empty-state audio-chat-welcome');
        welcome.append(element('p', 'eyebrow', 'MIO AUDIO'), element('h3', '', '让创作，拥有声音。'), element('p', 'muted', '和 Mio 一起打磨文案，选择合适的声音，再把文字变成配音。也可以上传自己的样本，创建专属音色。'));
        const actions = element('div', 'row-actions');
        actions.append(button('♫ 选择一个声音', 'btn btn-accent', () => openLibrary()), button('◎ 创建专属音色', 'btn btn-secondary', () => { setMode('clone'); ui.CloneName.focus(); }));
        welcome.append(actions); messageNodes.set('welcome', welcome);
      }
      desired.push(welcome);
    }
    const stick = ui.Timeline.scrollHeight - ui.Timeline.scrollTop - ui.Timeline.clientHeight < 150;
    const wanted = new Set(desired);
    for (const node of [...ui.Timeline.children]) if (!wanted.has(node)) node.remove();
    desired.forEach((node, index) => { if (ui.Timeline.children[index] !== node) ui.Timeline.insertBefore(node, ui.Timeline.children[index] || null); });
    if (stick) ui.Timeline.scrollTop = ui.Timeline.scrollHeight;
  }
  function registerJob(raw) {
    const merged = mergeAudioJob(jobs.get(raw?.jobId), raw);
    if (!merged) return;
    jobs.set(merged.jobId, merged); updateJob(merged.jobId);
    if (merged.status === 'ready' && merged.recordId) void loadRecord(merged.jobId, merged.recordId);
    if (active && ACTIVE_JOBS.has(merged.status)) schedulePoll(merged.jobId);
    // GET supplies frozen text and measured output even when SSE carries only presentation fields.
    if (active && !pollInflight.has(merged.jobId) && !timers.has(merged.jobId) && !merged._detailRead) void poll(merged.jobId);
  }
  function schedulePoll(id) {
    if (!active || timers.has(id) || pollInflight.has(id)) return;
    timers.set(id, setTimeout(() => { timers.delete(id); void poll(id); }, POLL_MS));
  }
  async function poll(id) {
    if (!active || !jobs.has(id) || pollInflight.has(id)) return;
    const generation = epoch; const selected = conversationId;
    pollInflight.add(id);
    try {
      const fresh = unwrapJob(await getAudioJob(id));
      if (generation !== epoch || conversationId !== selected || !jobs.has(id)) return;
      const merged = mergeAudioJob(jobs.get(id), { ...fresh, _detailRead: true, _pollError: null });
      jobs.set(id, merged); updateJob(id);
      if (merged.status === 'ready' && merged.recordId) void loadRecord(id, merged.recordId);
    } catch (error) {
      if (generation !== epoch || conversationId !== selected || !jobs.has(id)) return;
      jobs.set(id, { ...jobs.get(id), _pollError: errorLabel(error) }); updateJob(id);
    } finally {
      if (generation === epoch && conversationId === selected) {
        pollInflight.delete(id);
        if (active && ACTIVE_JOBS.has(jobs.get(id)?.status)) schedulePoll(id);
      }
    }
  }
  async function loadRecord(id, recordId) {
    if (records.has(recordId) || recordInflight.has(recordId)) return;
    const generation = epoch; const selected = conversationId;
    const promise = getAudioRecord(recordId).then(record => {
      if (generation !== epoch) return;
      records.set(recordId, record);
      const job = jobs.get(id);
      if (!job || selected !== conversationId || job.recordId !== recordId) return;
      jobs.set(id, { ...job, modelRef: record.modelRef || job.modelRef, voiceSnapshot: record.voiceSnapshot || job.voiceSnapshot,
        voiceRef: record.voiceRef || job.voiceRef, text: record.text || job.text, parameters: record.parameters || job.parameters });
      updateJob(id);
    }).catch(() => {
      // The accepted task remains usable; record reuse retries its owner-scoped read when clicked.
    }).finally(() => { if (recordInflight.get(recordId) === promise) recordInflight.delete(recordId); });
    recordInflight.set(recordId, promise);
    await promise;
  }
  function jobNode(id) {
    let row = jobNodes.get(id);
    if (row) return row;
    row = element('article', 'msg-row msg-tool audio-result-row'); row.dataset.audioJobId = id;
    const card = element('div', 'tool-card audio-result-card');
    card.append(element('div', 'audio-result-heading'), element('div', 'audio-result-meta'), element('div', 'audio-result-media'), element('div', 'audio-result-description'), element('p', 'audio-result-error error-text hidden'), element('div', 'audio-result-actions'));
    row.append(card); jobNodes.set(id, row); updateJob(id); return row;
  }
  function updateJob(id) {
    const row = jobNodes.get(id); const job = jobs.get(id); if (!row || !job) return;
    const card = row.firstChild;
    const heading = card.querySelector('.audio-result-heading');
    heading.replaceChildren(element('strong', '', job.kind === 'clone' ? '◎ 专属音色复刻' : '♫ 配音作品'), element('span', 'pill ' + (job.status === 'ready' ? 'pill-success' : job.status === 'failed' ? 'pill-danger' : 'pill-muted'), STATUS_LABELS[job.status] || job.status));
    const output = job.outputs?.[0];
    const voiceName = job.voice?.name || job.voiceSnapshot?.name || job.voiceName || job.voiceRef || '待确认音色';
    const meta = [voiceName, output?.format?.toUpperCase(), output?.durationMs ? displayDuration(output.durationMs) : null].filter(Boolean).join(' · ');
    card.querySelector('.audio-result-meta').textContent = meta;
    const details = card.querySelector('.audio-result-description');
    const signature = JSON.stringify([job.text, job.parameters]);
    if (details.dataset.signature !== signature) {
      details.dataset.signature = signature; details.replaceChildren();
      if (job.text) { const body = element('details', 'audio-result-text'); body.append(element('summary', '', '朗读正文'), element('p', 'audio-message-text', job.text)); details.append(body); }
      if (job.parameters) details.append(element('p', 'muted tiny', Object.entries(job.parameters).map(([key, value]) => `${{ speed: '语速', volume: '音量', pitch: '声调', format: '格式' }[key] || key} ${value}`).join(' · ')));
      details.append(element('p', 'mono tiny muted', '任务 ' + id));
    }
    const error = card.querySelector('.audio-result-error');
    error.textContent = job._pollError || (job.errorCode ? '任务状态：' + job.errorCode : job.status === 'unknown' ? '供应商提交结果尚未确认。恢复只继续已知步骤，不会重新发送未知提交。' : '');
    error.classList.toggle('hidden', !error.textContent);
    const actions = card.querySelector('.audio-result-actions'); actions.replaceChildren();
    if (job.status === 'ready') {
      const assetId = output?.assetId || job.assetIds?.[0];
      if (assetId) {
        const media = card.querySelector('.audio-result-media');
        if (media.dataset.assetId !== assetId) {
          media.dataset.assetId = assetId;
          const audio = element('audio', 'audio-player'); audio.controls = true; audio.preload = 'metadata'; audio.setAttribute('aria-label', job.kind === 'clone' ? '复刻音色试听' : '配音结果');
          const status = element('span', 'muted tiny', '正在获取音频地址…'); media.replaceChildren(audio, status);
          audio.addEventListener('error', () => void loadAudioUrl(assetId, media, true));
          void loadAudioUrl(assetId, media);
        }
        actions.append(button('下载音频', 'btn btn-secondary btn-sm', () => void download(assetId, actions)));
      }
      if (job.kind === 'clone' && job.voiceRef) actions.append(button('使用该音色配音', 'btn btn-accent btn-sm', () => selectVoice({ voiceRef: job.voiceRef, name: job.voice?.name || job.name || '我的复刻音色', source: 'voice_cloning' })));
      actions.append(button('按这条继续修改', 'btn btn-primary btn-sm', () => void reuse(job)));
    }
    if (job.recoverable || job.status === 'unknown') actions.append(button('恢复后续步骤', 'btn btn-secondary btn-sm', () => void mutateJob(id, 'recover')));
    if (ACTIVE_JOBS.has(job.status)) actions.append(button('取消音频任务', 'btn btn-danger btn-sm', () => void mutateJob(id, 'cancel')));
    if (job._pollError || job.status === 'failed' || job.status === 'unknown') actions.append(button('重新查询', 'btn-link small', () => void poll(id)));
  }
  async function resolveAsset(id, force = false) {
    const cached = assets.get(id);
    if (!force && cached && cached.expiresAt > Date.now()) return cached.asset;
    if (!force && assetInflight.has(id)) return assetInflight.get(id);
    const generation = epoch;
    const promise = getAsset(id).then(asset => {
      if (generation === epoch) assets.set(id, { asset, expiresAt: Date.now() + 240000 });
      return asset;
    }).finally(() => { if (assetInflight.get(id) === promise) assetInflight.delete(id); });
    assetInflight.set(id, promise); return promise;
  }
  async function loadAudioUrl(id, media, force = false) {
    const generation = epoch;
    const audio = media.querySelector('audio'); const status = media.querySelector('span');
    if (force && audio.dataset.refreshed === 'true') { status.textContent = '播放失败，可点击下载音频重新获取地址。'; return; }
    if (force) audio.dataset.refreshed = 'true';
    try {
      const asset = await resolveAsset(id, force); const href = audioAssetUrl(asset.downloadUrl);
      if (generation !== epoch || media.dataset.assetId !== id || !href) return;
      audio.src = href; status.textContent = '';
    } catch (error) { if (generation === epoch) status.textContent = '音频地址读取失败：' + errorLabel(error); }
  }
  async function download(id, container) {
    try {
      // Obtain a fresh owner-scoped URL on every download; expired URLs never trigger generation.
      const asset = await resolveAsset(id, true); const href = audioAssetUrl(asset.downloadUrl);
      if (!href) throw new Error('资产未提供有效下载地址。');
      const link = element('a'); link.href = href; link.download = asset.filename || 'mio-audio'; link.target = '_blank'; link.rel = 'noopener noreferrer';
      container.append(link); link.click(); link.remove();
    } catch (error) { feedback('下载失败：' + errorLabel(error), 'error'); }
  }
  async function mutateJob(id, action) {
    const generation = epoch; const selected = conversationId;
    try {
      const value = unwrapJob(await (action === 'cancel' ? cancelAudioJob(id) : recoverAudioJob(id)));
      if (generation !== epoch || selected !== conversationId) return;
      registerJob(value);
      feedback(action === 'cancel' ? '已提交取消请求；已经发出的供应商请求不代表已撤回。' : '已请求恢复可继续的步骤。');
    } catch (error) { if (generation === epoch) feedback('任务操作失败：' + errorLabel(error), 'error'); }
  }
  async function reuse(job) {
    const generation = epoch;
    const view = conversationEpoch;
    try {
      const record = job.recordId ? records.get(job.recordId) || await getAudioRecord(job.recordId) : job;
      if (generation !== epoch || view !== conversationEpoch) return;
      if (!record.text) throw new Error('这条记录尚无可回填正文，请等待任务详情。');
      if ((record.voiceRef || job.voiceRef) && !(await selectVoice({ voiceRef: record.voiceRef || job.voiceRef, name: record.voice?.name || record.voiceSnapshot?.name || job.voice?.name || '沿用作品音色' }))) return;
      if (generation !== epoch || view !== conversationEpoch) return;
      mode = 'tts';
      const modelRef = record.modelRef || job.modelRef;
      if (ttsModels.some(m => m.modelRef === modelRef)) ui.TtsModel.value = modelRef;
      applyParameterModel(record.parameters || job.parameters);
      ui.Input.value = record.text; renderControls(); ui.Input.focus();
      feedback('已回填保存的朗读正文和参数，可直接修改后发送。');
    } catch (error) { if (generation === epoch && view === conversationEpoch) feedback('回填失败：' + errorLabel(error), 'error'); }
  }
  function openLibrary() {
    if (!signedIn()) return onLogin();
    if (turn || submitting || selectionSaving) { feedback('请等待当前回复结束后再切换音色。', 'warn'); return; }
    library.activate(true); if (!libraryDialog.open) libraryDialog.showModal();
  }
  function clearSample() {
    sampleEpoch++; sample = null; sampleUploading = false;
    ui.SampleFile.value = ''; ui.SampleAuthorized.checked = false;
    ui.SampleStatus.textContent = '还未上传样本'; renderControls();
  }
  async function uploadSample() {
    const file = ui.SampleFile.files?.[0]; if (!file) return;
    clearSample();
    const sequence = ++sampleEpoch; const generation = epoch;
    sampleUploading = true; renderControls();
    try {
      const maxBytes = Math.min(20 * 1024 * 1024, cloneModels.find(m => m.modelRef === ui.CloneModel.value)?.parameters?.sampleMaxBytes || 20 * 1024 * 1024);
      if (file.size > maxBytes) throw new Error(`所选模型的样本上限为 ${maxBytes / 1024 / 1024} MiB。`);
      const asset = await uploadAudioSample(file, stage => { if (sequence === sampleEpoch && generation === epoch) ui.SampleStatus.textContent = stage; });
      if (generation !== epoch || sequence !== sampleEpoch) return;
      if (!asset?.assetId && !asset?.id) throw new Error('上传未返回样本资产身份。');
      if ((asset.status || asset.state) !== 'ready') throw new Error('样本尚未登记完成，请重新上传。');
      sample = { assetId: asset.assetId || asset.id, filename: file.name, size: file.size };
      ui.SampleStatus.textContent = '已上传：' + file.name + ' · 发送后检测真实格式和时长';
    } catch (error) { if (generation === epoch && sequence === sampleEpoch) ui.SampleStatus.textContent = errorLabel(error); }
    finally { if (generation === epoch && sequence === sampleEpoch) { sampleUploading = false; renderControls(); } }
  }
  async function send(event) {
    event?.preventDefault();
    if (!signedIn()) return onLogin();
    if (turn || submitting || selectionSaving || sampleUploading) return;
    const generation = epoch;
    let view = conversationEpoch;
    let text; let audioContext;
    try {
      text = mode === 'clone' ? (ui.Input.value.trim() || '请使用我明确授权的样本创建专属音色，并生成试听音频。') : boundedText(ui.Input.value, 10000, '消息');
      const model = modelForCurrentMode();
      audioContext = { ...(model ? { modelRef: model.modelRef } : {}) };
      if (mode === 'clone') {
        if (!model || !sample || !ui.SampleAuthorized.checked) throw new Error('请先选择复刻模型、上传样本，并确认本次授权。');
        if (sample.size > Math.min(20 * 1024 * 1024, model.parameters?.sampleMaxBytes || 20 * 1024 * 1024)) throw new Error('样本超过当前模型的大小限制，请重新上传。');
        const name = boundedText(ui.CloneName.value, 100, '音色名称');
        const auditionText = boundedText(ui.Audition.value || DEFAULT_AUDITION, Math.min(1000, model.parameters?.textMaxCodePoints || 1000), '试听正文', Math.min(80 * 1024, model.parameters?.textMaxBytes || 80 * 1024));
        audioContext.sample = { assetId: sample.assetId, authorized: true, name, auditionText };
      } else {
        if (selectedVoice) audioContext.voiceRef = selectedVoice.voiceRef;
        if (model) audioContext.parameters = readAudioParameters(model, { speed: ui.Speed.value, volume: ui.Volume.value, pitch: ui.Pitch.value, format: ui.Format.value });
      }
      boundedText(text, 10000, '消息');
      submitting = true; feedback(); renderControls();
      const existing = conversationId;
      const id = existing || await newConversation();
      if (!id || generation !== epoch) return;
      if (existing && view !== conversationEpoch) return;
      view = conversationEpoch;
      submitting = true; renderControls();
      await awaitStream(id);
      if (generation !== epoch || view !== conversationEpoch) return;
      const requestId = globalThis.crypto.randomUUID();
      turn = { requestId, pendingText: text, text: '', status: 'accepted' }; renderTimeline(); renderControls();
      if (mode !== 'clone') {
        if (selectedVoice && audioContext.modelRef) audioContext.voiceRef = selectedVoice.voiceRef;
        else delete audioContext.voiceRef;
      }
      await sendConversationMessage(id, { requestId, text, audioContext });
      if (generation !== epoch || view !== conversationEpoch) return;
      ui.Input.value = '';
      if (audioContext.sample) clearSample();
      await reconcile();
    } catch (error) {
      if (generation !== epoch || view !== conversationEpoch) return;
      // A failed transport can follow an accepted message: reconcile instead of automatically resubmitting.
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) { turn = null; renderTimeline(); feedback(errorLabel(error), 'error'); }
      else if (turn) { feedback('发送结果待确认，请等待历史同步或重新打开会话：' + errorLabel(error), 'warn'); void reconcile(); }
      else feedback(errorLabel(error), 'error');
    } finally { if (generation === epoch && view === conversationEpoch) { submitting = false; renderControls(); } }
  }
  function resetState() {
    epoch++; conversationEpoch++; sampleEpoch++; closeResources();
    loaded = false; loading = false; conversations = []; conversationId = null; history = []; afterSeq = -1;
    reconciling = null; reconcileAgain = false; turn = null; submitting = false;
    chatModels = []; ttsModels = []; cloneModels = []; selectedVoice = null; selectionRevision = 0; selectionSaving = false; liveMessages.clear();
    jobs.clear(); jobNodes.clear(); messageNodes.clear(); assets.clear(); assetInflight.clear(); records.clear(); recordInflight.clear(); completedTurns = new Set();
    ui.Timeline.replaceChildren(); ui.Input.value = ''; clearSample();
    fillModels(ui.Model, [], '暂无可用对话模型'); fillModels(ui.TtsModel, [], '暂无可用配音模型'); fillModels(ui.CloneModel, [], '暂无可用复刻模型'); applyParameterModel();
    ui.StreamStatus.textContent = '选择会话开始'; ui.StreamStatus.className = 'pill pill-muted';
    feedback(); libraryDialog.close(); library.reset(); renderConversations(); renderControls(); renderTimeline();
  }
  ui.Form.addEventListener('submit', event => void send(event));
  ui.Input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); if (!ui.SendBtn.disabled) void send(); } });
  ui.NewBtn.addEventListener('click', () => void newConversation().catch(error => feedback(errorLabel(error), 'error')));
  ui.StopBtn.addEventListener('click', async () => {
    if (!conversationId) return;
    try { await cancelConversationTurn(conversationId); feedback('已请求停止回复；已受理音频任务继续执行，可在任务卡片单独取消。'); }
    catch (error) { feedback('停止回复失败：' + errorLabel(error), 'error'); }
  });
  ui.TtsBtn.addEventListener('click', () => setMode('tts')); ui.CloneBtn.addEventListener('click', () => setMode('clone'));
  ui.TtsModel.addEventListener('change', () => { applyParameterModel(); renderControls(); });
  ui.CloneModel.addEventListener('change', renderControls); ui.Model.addEventListener('change', renderControls);
  ui.LibraryBtn.addEventListener('click', openLibrary); ui.CloseLibraryBtn.addEventListener('click', () => libraryDialog.close());
  libraryDialog.addEventListener('close', () => library.activate(false));
  ui.SampleFile.addEventListener('change', () => void uploadSample()); ui.ClearSampleBtn.addEventListener('click', clearSample); ui.SampleAuthorized.addEventListener('change', renderControls);
  ui.PresetNarration.addEventListener('click', () => { mode = 'tts'; ui.Input.value = '请使用当前音色为以下文字配音：\n清晨的第一束光，落在窗边。新的一天，从一个小小的灵感开始。'; renderControls(); ui.Input.focus(); });
  ui.PresetRewrite.addEventListener('click', () => { ui.Input.value = '帮我写一段 30 秒的产品介绍口播稿，语气自然、有画面感。先给我文案，我确认后再配音。'; ui.Input.focus(); });
  ui.PresetSpeed.addEventListener('click', () => {
    mode = 'tts';
    const rule = modelForCurrentMode()?.parameters?.speed;
    if (rule) ui.Speed.value = String(Math.max(rule.min, Number((Number(ui.Speed.value || rule.default) - .1).toFixed(2))));
    ui.Input.value = '请沿用上一条配音的正文和音色，使用当前参数重新配音。';
    renderControls(); ui.Input.focus();
  });
  renderControls(); renderTimeline();
  return {
    activate(value) {
      active = value;
      if (!active) { closeResources(); libraryDialog.close(); library.activate(false); return; }
      const next = getContext?.(); if (next) this.setContext(next);
      if (signedIn() && !loaded) void load();
      else if (conversationId) { void reconcile(); connect(); for (const job of jobs.values()) if (ACTIVE_JOBS.has(job.status)) schedulePoll(job.jobId); }
    },
    setContext(next) {
      const key = [next.mode, next.userId, next.providerRevision, next.catalogVersion].join('|');
      if (key === contextKey) return;
      context = next; contextKey = key; resetState(); library.setContext(next);
      if (active && signedIn()) void load();
    },
    reset() { context = null; contextKey = ''; resetState(); },
  };
}
