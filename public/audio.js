import {
  ApiError, getAsset, getAudioVoice, listAudioOperationModels, listAudioVoices,
  refreshAudioVoices, setAudioVoiceFavorite,
} from './api.js';

const SOURCES = { system: '系统音色', voice_cloning: '复刻音色', voice_generation: '生成音色' };
const CATALOG_LABELS = { empty: '本地目录为空', running: '本地目录读取中', connected: '本地目录已载入', failed: '本地目录读取失败' };
const ERROR_HINTS = {
  UNAUTHORIZED: '登录已失效，请重新登录当前环境的账号。',
  NOT_FOUND: '当前后端未开放音色接口，请检查服务版本与音频模块配置。',
  UPSTREAM_UNAVAILABLE: '无法连接当前后端，请检查左侧运行环境是否就绪。',
  PROVIDER_NOT_CONFIGURED: '请先保存 OneLink Key，并测试发现模型目录。',
  VOICE_UNAVAILABLE: '音色服务暂时不可用，请检查后端 providers 配置与数据库迁移。',
  VOICE_REFRESH_BUSY: '当前账号已有音色刷新任务，请稍后重新读取目录。',
  VOICE_REFRESH_INTERRUPTED: '上一次本地目录读取已中断，请重新读取。',
};

function errorText(error) {
  const hint = ERROR_HINTS[error?.code] || error?.message || '请求失败，请稍后重试。';
  const code = error instanceof ApiError ? ' [' + error.code + ']' : '';
  return hint + code + (error?.requestId ? ' · 请求 ID：' + error.requestId : '');
}

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function dateLabel(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : '暂无记录';
}

export function createAudioWorkspace({ onConfigure, onLogin, onSelect }) {
  const ids = ['ModelSelect', 'RefreshBtn', 'ReloadBtn', 'LoginHint', 'LoginBtn', 'SignedIn',
    'ModelHint', 'ModelHintText', 'ConfigureBtn', 'CatalogStatus', 'CatalogTime', 'CatalogWarning',
    'Feedback', 'FilterForm', 'Search', 'Source', 'FavoriteOnly', 'SearchBtn', 'ClearFiltersBtn',
    'Loading', 'Error', 'ErrorTitle', 'ErrorText', 'RetryBtn', 'Empty', 'EmptyTitle', 'EmptyText',
    'VoiceGrid', 'VoiceCount', 'ListSummary', 'LoadMoreBtn', 'VoiceDialog', 'CloseDetailBtn',
    'DetailTitle', 'DetailBody', 'DetailFavoriteBtn'];
  const ui = Object.fromEntries(ids.map((id) => [id, document.getElementById('audio' + id)]));
  let context = null;
  let contextKey = '';
  let active = false;
  let epoch = 0;
  let listSequence = 0;
  let detailSequence = 0;
  let requests = new AbortController();
  let models = [];
  let items = [];
  let total = 0;
  let catalog = null;
  let cursor = null;
  let loaded = false;
  let loading = false;
  let refreshing = false;
  let modelError = null;
  let listError = null;
  let selectedVoice = null;
  const pendingFavorites = new Set();
  let filters = {};

  function feedback(text = '', error = false) {
    ui.Feedback.textContent = text;
    ui.Feedback.className = 'audio-feedback' + (error ? ' error-text' : '') + (text ? '' : ' hidden');
  }

  function renderControls() {
    const signedIn = Boolean(context?.userId);
    const busy = loading || refreshing || pendingFavorites.size > 0;
    ui.LoginHint.hidden = signedIn;
    ui.SignedIn.classList.toggle('hidden', !signedIn);
    ui.ReloadBtn.disabled = !signedIn || busy;
    ui.ModelSelect.disabled = busy || !models.length;
    ui.RefreshBtn.disabled = !signedIn || busy || catalog?.status === 'running';
    ui.RefreshBtn.textContent = refreshing ? '正在读取本地音色…' : '重新读取本地音色';
    for (const field of [ui.Search, ui.Source, ui.FavoriteOnly, ui.SearchBtn, ui.ClearFiltersBtn]) {
      field.disabled = busy;
    }
    for (const button of ui.VoiceGrid.querySelectorAll('.voice-favorite')) button.disabled = busy;
    ui.Loading.classList.toggle('hidden', !loading);
    ui.VoiceGrid.setAttribute('aria-busy', String(loading));
    ui.LoadMoreBtn.disabled = busy;
    ui.LoadMoreBtn.classList.toggle('hidden', !cursor || Boolean(listError));
    ui.RetryBtn.disabled = loading;
    ui.ModelHint.classList.toggle('hidden', loading || (models.length > 0 && !modelError));
    ui.ModelHintText.textContent = modelError
      ? '音色模型读取失败：' + errorText(modelError)
      : '本地音色仍可浏览，但当前账号暂无可运行的配音模型。';
    const status = catalog?.status || 'empty';
    ui.CatalogStatus.textContent = CATALOG_LABELS[status] || status;
    ui.CatalogStatus.className = 'pill pill-' + (status === 'connected' && !catalog?.stale ? 'success' : status === 'failed' ? 'danger' : 'muted');
    ui.CatalogTime.textContent = catalog?.succeededAt ? '本地更新：' + dateLabel(catalog.succeededAt) : '本地暂无音色记录';
    const warning = [];
    if (catalog?.stale) warning.push('当前本地目录状态可能已过期。');
    if (catalog?.status === 'running') warning.push('本地目录读取中，稍后点击「重新读取」查看结果。');
    if (catalog?.errorCode) warning.push(ERROR_HINTS[catalog.errorCode] || catalog.errorCode);
    ui.CatalogWarning.textContent = warning.join(' ');
    ui.CatalogWarning.classList.toggle('hidden', !warning.length);
  }

  function renderModels() {
    const previous = ui.ModelSelect.value;
    ui.ModelSelect.replaceChildren();
    if (!models.length) {
      const option = node('option', '', '暂无可用配音模型');
      option.value = '';
      ui.ModelSelect.append(option);
    }
    for (const model of models) {
      const option = node('option', '', model.name || model.modelId);
      option.value = model.modelRef;
      ui.ModelSelect.append(option);
    }
    if (models.some((model) => model.modelRef === previous)) ui.ModelSelect.value = previous;
  }

  function favoriteButton(voice) {
    const button = node('button', 'voice-favorite' + (voice.favorite ? ' is-favorite' : ''), voice.favorite ? '♥' : '♡');
    button.type = 'button';
    button.setAttribute('aria-label', (voice.favorite ? '取消收藏 ' : '收藏 ') + voice.name);
    button.setAttribute('aria-pressed', String(voice.favorite));
    button.disabled = loading || refreshing || pendingFavorites.size > 0;
    button.addEventListener('click', () => void toggleFavorite(voice));
    return button;
  }

  function renderList() {
    renderControls();
    ui.VoiceCount.textContent = loaded && !listError ? ' / ' + total : '';
    ui.ListSummary.textContent = items.length ? '已显示 ' + items.length + ' / ' + total + ' 个音色' : '';
    ui.Error.classList.toggle('hidden', !listError);
    ui.ErrorText.textContent = listError ? errorText(listError) : '';
    ui.ErrorTitle.textContent = items.length ? '读取失败，已保留当前列表' : '音色目录暂时不可用';
    ui.Empty.classList.toggle('hidden', loading || Boolean(listError) || Boolean(items.length));
    const filtered = Boolean(filters.search || filters.source || filters.favorite);
    ui.EmptyTitle.textContent = filtered ? '没有找到符合条件的音色' : '你的音色库，等待第一种声音';
    ui.EmptyText.textContent = filtered ? '试试其他关键词、切换来源，或重置筛选条件。'
      : '本机数据库暂未保存音色。';
    ui.VoiceGrid.replaceChildren();
    for (const voice of items) {
      const card = node('article', 'voice-card' + (!voice.available ? ' voice-unavailable' : ''));
      const head = node('div', 'voice-card-head');
      head.append(node('span', 'voice-avatar source-' + voice.source, '∿'), favoriteButton(voice));
      const name = node('h4', '', voice.name || '未命名音色');
      const description = node('p', 'voice-description', voice.descriptions?.join(' · ') || '此音色暂未提供描述');
      const tags = node('div', 'badge-row');
      tags.append(node('span', 'pill pill-muted', SOURCES[voice.source] || voice.source));
      tags.append(node('span', 'pill ' + (voice.available ? 'pill-accent' : 'pill-warn'), voice.available && voice.generationAvailable ? '可用于生成' : '暂不能生成'));
      const footer = node('div', 'voice-card-footer');
      const detail = node('button', 'btn-link small', '查看详情 ↗');
      detail.type = 'button';
      detail.setAttribute('aria-label', '查看音色详情 ' + voice.name);
      detail.addEventListener('click', () => void openDetail(voice));
      const use = node('button', 'btn btn-accent btn-xs', '选择音色');
      use.type = 'button'; use.disabled = !voice.available || !voice.generationAvailable || !onSelect;
      use.addEventListener('click', () => onSelect?.(voice));
      const audition = node('button', 'btn btn-secondary btn-xs', voice.previewAssetId ? '播放预览' : '试读一段');
      audition.type = 'button'; audition.disabled = !voice.previewAssetId && (!voice.available || !voice.generationAvailable || !onSelect);
      audition.addEventListener('click', () => voice.previewAssetId ? void previewVoice(voice, card) : onSelect?.(voice, { readPreset: true }));
      footer.append(use, audition, detail);
      card.append(head, name, description, tags, footer);
      ui.VoiceGrid.append(card);
    }
  }

  async function previewVoice(voice, container) {
    const generation = epoch;
    if (!voice.previewAssetId) return;
    try {
      const asset = await getAsset(voice.previewAssetId);
      if (generation !== epoch) return;
      if (typeof asset.downloadUrl !== 'string' || !asset.downloadUrl) throw new Error('预览尚无可用下载地址');
      const url = new URL(asset.downloadUrl, window.location.origin);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('预览地址不可用');
      let audio = container.querySelector('audio');
      if (!audio) { audio = node('audio', 'audio-player voice-preview'); audio.controls = true; audio.preload = 'metadata'; container.append(audio); }
      audio.src = url.href;
      feedback('预览已加载，点击播放器试听。');
    } catch (error) { if (generation === epoch) feedback('读取预览失败：' + errorText(error), true); }
  }

  async function loadAll() {
    if (!context?.userId || loading || refreshing || pendingFavorites.size) return;
    const generation = epoch;
    const sequence = ++listSequence;
    loading = true;
    feedback();
    renderControls();
    const results = await Promise.allSettled([
      listAudioOperationModels('tts', { signal: requests.signal }),
      listAudioVoices({ ...filters, limit: 12 }, { signal: requests.signal }),
    ]);
    if (generation !== epoch || sequence !== listSequence) return;
    const [modelResult, voiceResult] = results;
    modelError = modelResult.status === 'rejected' ? modelResult.reason : null;
    models = modelResult.status === 'fulfilled' ? modelResult.value.items || [] : [];
    listError = voiceResult.status === 'rejected' ? voiceResult.reason : null;
    if (voiceResult.status === 'fulfilled') {
      items = voiceResult.value.items || [];
      total = voiceResult.value.total ?? items.length;
      catalog = voiceResult.value.catalog;
      cursor = voiceResult.value.nextCursor;
    }
    loading = false;
    loaded = true;
    renderModels();
    renderList();
  }

  async function loadList(append = false) {
    if (!context?.userId || loading || pendingFavorites.size) return;
    const generation = epoch;
    const sequence = ++listSequence;
    loading = true;
    listError = null;
    renderControls();
    try {
      const result = await listAudioVoices({ ...filters, limit: 12, ...(append && cursor ? { cursor } : {}) }, { signal: requests.signal });
      if (generation !== epoch || sequence !== listSequence) return;
      items = append ? [...items, ...result.items.filter((item) => !items.some((old) => old.voiceRef === item.voiceRef))] : result.items;
      total = result.total ?? items.length;
      catalog = result.catalog;
      cursor = result.nextCursor;
      loaded = true;
    } catch (error) {
      if (generation !== epoch || sequence !== listSequence) return;
      listError = error;
    } finally {
      if (generation === epoch && sequence === listSequence) {
        loading = false;
        renderList();
      }
    }
  }

  function renderDetail(voice) {
    ui.DetailTitle.textContent = voice.name || '音色详情';
    ui.DetailBody.replaceChildren(node('p', 'muted small', voice.descriptions?.join(' · ') || '暂无音色描述'));
    const data = node('dl', 'voice-detail-data');
    for (const [key, value] of [
      ['音色来源', SOURCES[voice.source] || voice.source],
      ['当前状态', voice.available ? '目录可用' : '当前不可用（保留历史信息）'],
      ['语言', voice.language], ['口音', voice.accent], ['性别', voice.gender], ['年龄', voice.age],
      ['音色引用', voice.voiceRef], ['收录时间', dateLabel(voice.createdAt)],
    ]) {
      data.append(node('dt', '', key), node('dd', key === '音色引用' ? 'mono' : '', value || '供应商未提供'));
    }
    const actions = node('div', 'audio-detail-actions');
    const use = node('button', 'btn btn-primary btn-sm', '使用这个音色');
    use.type = 'button'; use.disabled = !voice.available || !voice.generationAvailable || !onSelect;
    use.addEventListener('click', () => { ui.VoiceDialog.close(); onSelect?.(voice); });
    const audition = node('button', 'btn btn-secondary btn-sm', voice.previewAssetId ? '播放预览' : '试读一段');
    audition.type = 'button'; audition.disabled = !voice.previewAssetId && (!voice.available || !voice.generationAvailable || !onSelect);
    audition.addEventListener('click', () => {
      if (voice.previewAssetId) void previewVoice(voice, ui.DetailBody);
      else { ui.VoiceDialog.close(); onSelect?.(voice, { readPreset: true }); }
    });
    actions.append(use, audition);
    ui.DetailBody.append(data, actions, node('p', 'muted tiny', voice.previewAssetId ? '预览来自已登记的音频资产。' : '没有现成预览。点击试读将回填文字，确认发送后才会生成音频。'));
    ui.DetailFavoriteBtn.hidden = false;
    ui.DetailFavoriteBtn.disabled = pendingFavorites.has(voice.voiceRef);
    ui.DetailFavoriteBtn.textContent = voice.favorite ? '♥ 已收藏 · 取消收藏' : '♡ 收藏音色';
    ui.DetailFavoriteBtn.setAttribute('aria-pressed', String(voice.favorite));
  }

  async function openDetail(voice) {
    const generation = epoch;
    const sequence = ++detailSequence;
    selectedVoice = null;
    ui.DetailTitle.textContent = '音色详情';
    ui.DetailBody.replaceChildren(node('p', 'muted', '正在读取音色详情…'));
    ui.DetailFavoriteBtn.hidden = true;
    if (!ui.VoiceDialog.open) ui.VoiceDialog.showModal();
    try {
      const fresh = await getAudioVoice(voice.voiceRef, { signal: requests.signal });
      if (generation !== epoch || sequence !== detailSequence || !ui.VoiceDialog.open) return;
      selectedVoice = fresh;
      renderDetail(fresh);
    } catch (error) {
      if (generation !== epoch || sequence !== detailSequence || !ui.VoiceDialog.open) return;
      ui.DetailBody.replaceChildren(node('p', 'error-text', errorText(error)));
    }
  }

  async function toggleFavorite(voice) {
    if (loading || refreshing || pendingFavorites.size) return;
    const generation = epoch;
    pendingFavorites.add(voice.voiceRef);
    feedback();
    renderList();
    if (selectedVoice?.voiceRef === voice.voiceRef) renderDetail(selectedVoice);
    try {
      const updated = await setAudioVoiceFavorite(voice.voiceRef, !voice.favorite, { signal: requests.signal });
      if (generation !== epoch) return;
      items = items.map((item) => item.voiceRef === updated.voiceRef ? updated : item);
      if (selectedVoice?.voiceRef === updated.voiceRef) selectedVoice = updated;
      if (filters.favorite && !updated.favorite) {
        items = items.filter((item) => item.voiceRef !== updated.voiceRef);
        // Keep the existing cursor: it still points after the last loaded creation timestamp.
      }
      feedback(updated.favorite ? '已加入声音收藏。' : '已取消收藏。');
    } catch (error) {
      if (generation !== epoch) return;
      feedback('收藏更新失败：' + errorText(error), true);
    } finally {
      if (generation === epoch) {
        pendingFavorites.delete(voice.voiceRef);
        renderList();
        if (selectedVoice?.voiceRef === voice.voiceRef) renderDetail(selectedVoice);
      }
    }
  }

  async function refresh() {
    if (refreshing || loading || catalog?.status === 'running') return;
    const generation = epoch;
    refreshing = true;
    feedback('正在重新读取本机数据库音色…');
    renderControls();
    try {
      const result = await refreshAudioVoices({ signal: requests.signal });
      if (generation !== epoch) return;
      feedback('本地目录已更新，共读取 ' + result.count + ' 个音色。');
    } catch (error) {
      if (generation !== epoch) return;
      feedback('刷新失败：' + errorText(error), true);
    } finally {
      if (generation === epoch) {
        refreshing = false;
        await loadList();
      }
    }
  }

  function reset() {
    epoch++;
    listSequence++;
    detailSequence++;
    requests.abort();
    requests = new AbortController();
    models = []; items = []; total = 0; catalog = null; cursor = null;
    loaded = false; loading = false; refreshing = false;
    modelError = null; listError = null; selectedVoice = null;
    filters = {};
    pendingFavorites.clear();
    ui.FilterForm.reset();
    ui.VoiceDialog.close();
    feedback();
    renderModels();
    renderList();
  }

  ui.ReloadBtn.addEventListener('click', () => void loadAll());
  ui.RetryBtn.addEventListener('click', () => void loadAll());
  ui.RefreshBtn.addEventListener('click', () => void refresh());
  ui.LoadMoreBtn.addEventListener('click', () => void loadList(true));
  ui.ConfigureBtn.addEventListener('click', onConfigure);
  ui.LoginBtn.addEventListener('click', onLogin);
  ui.CloseDetailBtn.addEventListener('click', () => ui.VoiceDialog.close());
  ui.VoiceDialog.addEventListener('close', () => { selectedVoice = null; detailSequence++; });
  ui.DetailFavoriteBtn.addEventListener('click', () => { if (selectedVoice) void toggleFavorite(selectedVoice); });
  const applyFilters = () => {
    if (loading) return;
    const search = ui.Search.value.trim();
    if (Array.from(search).length > 100 || /[\x00-\x1f\x7f]/.test(search)) {
      feedback('搜索词最多 100 个字符，不能包含控制字符。', true);
      return;
    }
    filters = { search, source: ui.Source.value, ...(ui.FavoriteOnly.checked ? { favorite: true } : {}) };
    cursor = null;
    items = [];
    feedback();
    void loadList();
  };
  ui.FilterForm.addEventListener('submit', (event) => { event.preventDefault(); applyFilters(); });
  ui.Source.addEventListener('change', applyFilters);
  ui.FavoriteOnly.addEventListener('change', applyFilters);
  ui.ClearFiltersBtn.addEventListener('click', () => { ui.FilterForm.reset(); applyFilters(); });

  renderList();
  return {
    reset() { context = null; contextKey = ''; reset(); },
    setContext(next) {
      const key = [next.mode, next.userId, next.providerRevision, next.catalogVersion].join('|');
      if (key === contextKey) return;
      context = next;
      contextKey = key;
      reset();
      if (active && context.userId) void loadAll();
    },
    activate(value) {
      active = value;
      if (active && context?.userId && !loaded) void loadAll();
    },
  };
}
