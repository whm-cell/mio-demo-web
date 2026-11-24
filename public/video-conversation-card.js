import { getAsset, getVideoJob } from './api.js';

const STATUS_LABELS = {
  accepted: '已受理',
  submitted: '已提交上游',
  processing: '生成处理中',
  materializing: '结果保存中',
  completed: '已完成',
  partial: '部分完成',
  materialization_failed: '结果保存失败',
  failed: '生成失败',
  rejected: '已拒绝',
  unknown: '状态未知',
  cancelled: '已取消',
};

function element(tag, className, text) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (text !== undefined) result.textContent = String(text);
  return result;
}

function normalizeJob(value) {
  if (!value || typeof value !== 'object') return null;
  const jobId = value.jobId || value.id;
  if (typeof jobId !== 'string') return null;
  return {
    jobId,
    status: value.status || value.state || 'unknown',
    mode: value.mode || '',
    modelRef: value.modelRef || '',
    createdAt: value.createdAt || '',
    errorCode: value.errorCode || value.error?.code || null,
    outputs: Array.isArray(value.outputs) ? value.outputs : [],
  };
}

function safeMediaUrl(value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value, window.location.origin);
    if (url.origin === window.location.origin || url.protocol === 'https:') return url.href;
  } catch {}
  return null;
}

async function appendVideoOutput(container, output) {
  const box = element('div', 'video-conversation-output');
  const id = typeof output.assetId === 'string' ? output.assetId : null;
  if (!id) {
    box.append(element('span', 'muted small', `输出 ${output.index ?? '—'}：${output.status || '处理中'}`));
    if (output.errorCode) box.append(element('span', 'error-text tiny', output.errorCode));
    container.append(box);
    return;
  }
  try {
    const asset = await getAsset(id);
    const url = safeMediaUrl(asset?.downloadUrl);
    if (!url || asset?.status !== 'ready' || !String(asset?.contentType || '').startsWith('video/')) {
      box.append(element('span', 'muted small', `视频资产 ${id.slice(0, 8)} 尚不可预览。`));
    } else {
      const video = element('video', 'video-conversation-player');
      video.controls = true;
      video.preload = 'metadata';
      video.src = url;
      video.setAttribute('aria-label', `视频生成结果 ${id.slice(0, 8)}`);
      box.append(video);
      const link = element('a', 'btn btn-secondary btn-xs', '打开视频原件');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      box.append(link);
    }
  } catch {
    box.append(element('span', 'muted small', `暂时无法读取视频资产 ${id.slice(0, 8)}。`));
  }
  const details = [
    output.durationSeconds ? `${output.durationSeconds}s` : '',
    output.width && output.height ? `${output.width}×${output.height}` : '',
    output.hasAudio === null || output.hasAudio === undefined ? '' : output.hasAudio ? '含音轨' : '无音轨',
  ].filter(Boolean);
  if (details.length) box.append(element('span', 'muted tiny', details.join(' · ')));
  container.append(box);
}

/** Render a bounded task card; video bytes remain in Asset/COS and load only on user playback. */
export function buildVideoConversationCard(toolName, rawJob, isLive = false) {
  let currentJob = normalizeJob(rawJob);
  const row = element('div', 'msg-row msg-tool');
  const card = element('article', 'tool-card video-conversation-card');
  const body = element('div', 'video-conversation-card-body');
  const render = async () => {
    body.replaceChildren();
    if (!currentJob) {
      body.append(element('p', 'error-text small', '视频任务回执格式无效。'));
      return;
    }
    const head = element('div', 'tool-card-head');
    const badges = element('div', 'badge-row');
    badges.append(element('span', 'pill pill-primary', toolName === 'get_video_job' ? '查询视频任务' : '提交视频任务'));
    badges.append(element('span', 'pill pill-muted', STATUS_LABELS[currentJob.status] || currentJob.status));
    if (isLive) badges.append(element('span', 'pill pill-accent', '实时事件'));
    head.append(badges, element('span', 'mono tiny muted', `jobId: ${currentJob.jobId}`));
    body.append(head);
    const meta = element('div', 'video-conversation-meta');
    meta.append(element('span', '', `模式：${currentJob.mode || 'text_to_video'}`));
    if (currentJob.modelRef) meta.append(element('span', 'mono tiny muted', currentJob.modelRef));
    if (currentJob.createdAt) meta.append(element('span', 'muted tiny', currentJob.createdAt));
    body.append(meta);
    if (currentJob.errorCode) body.append(element('p', 'error-text small', `错误码：${currentJob.errorCode}`));
    const outputs = element('div', 'video-conversation-outputs');
    const settled = currentJob.outputs.filter((output) => output && typeof output === 'object');
    for (const output of settled.slice(0, 16)) await appendVideoOutput(outputs, output);
    if (settled.length) body.append(outputs);
    if (['accepted', 'submitted', 'processing', 'materializing'].includes(currentJob.status)) {
      body.append(element('p', 'muted tiny', '任务在后台继续处理；可在后续对话询问状态，或手动刷新此卡片。'));
    }
  };
  const refresh = element('button', 'btn btn-secondary btn-xs', '刷新任务状态');
  refresh.type = 'button';
  refresh.addEventListener('click', async () => {
    if (!currentJob) return;
    refresh.disabled = true;
    try {
      currentJob = normalizeJob(await getVideoJob(currentJob.jobId)) || currentJob;
      await render();
    } catch (error) {
      body.append(element('p', 'error-text tiny', error?.code || '读取视频任务失败'));
    } finally {
      refresh.disabled = false;
    }
  });
  card.append(body, refresh);
  row.append(card);
  void render();
  return row;
}
