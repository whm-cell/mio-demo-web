# 音频对话接入与验证

核验日期：2026-11-23。本记录描述前端实现与隔离夹具结果；后端执行与真实供应商验收以 Mio 仓库的当前记录为准。

## 页面与接口

`#audio` 为独立「对话与音频」，`#chat` 保留「对话与生图」。原生 ES Modules 控制器 `public/audio-chat.js` 复用认证、Key 配置和同源代理。音频会话创建携带 `workspace:"audio"`，列表仅请求该工作区；旧图片调用保持默认行为。

音频模型通过 `GET /api/v1/audio/models?operation=tts|clone` 获取；原 `GET /api/v1/audio/models` 保持音色目录语义。语速、音量、声调范围和格式来自返回的模型参数，不在前端按型号猜测。发送消息时明确选择写入 `audioContext`，复刻样本授权只能由用户勾选产生。

音色库直接读取本机数据库，保留搜索、来源、收藏、分页及详情；列表展示已加载数量和完整匹配总数。“重新读取本地音色”以空对象 POST `/api/v1/audio/voices/refresh`，再重读当前筛选列表，不调用 OneLink 音色查询。音色面板的模型列表读取 TTS 操作。预览通过本人 Asset 查询获取短期地址；无预览时的「试读一段」仅回填，发送后才生成。样本通过现有三步上传完成后才能用于复刻；前端先限制文件类型及 20 MiB 大小，真实格式和时长由后端检测。

audioContext 提供本轮模型和参数默认值。会话持久保存 audioSelection={voiceRef,name,revision}；页面选色调用 PATCH /api/v1/conversations/:id/audio-selection，服务端确认后再更新标签。对话明确要求换音色时，模型先检索本人目录并调用 select_audio_voice，成功后通过 audio-selection 事件同步页面，后续轮次继续使用；仅换音色不生成，明确要求重新配音才提交一次。重名、缺失或不可生成须澄清。版本冲突重读 snapshot，回复期间禁用页面换音色。

会话选择后先建 SSE 再加载历史；首条发送必须等待 snapshot，连接重建期间禁用发送。正文按 requestId + attemptId 隔离消息、index 逐段显示和去重，避免后续轮次复用 attemptId 时吞字；message-committed 用持久 seq 接管同一气泡，多步助手消息分别保留；message-discarded 撤回未提交尝试的临时文字。重连以持久历史及回执恢复，不自动重发消息。服务端 15 秒 comment 心跳、no-transform；音频完成后播放，音频字节本身不流式。

提交任务后每 1.5 秒查询任务进度。历史、SSE 与查询结果按 jobId 合并；轮询更新保留同一个 `<audio>` 元素，避免播放被重绘打断。刷新恢复历史后查询任务详情。下载每次重新读取本人 Asset，失效地址不触发重新生成。继续修改从保存的正文、音色及参数回填，不让模型识别音频。

## 隔离验证

本次前端检查使用虚拟登录和本地 HTTP 夹具，没有读取供应商 Key 或提交真实样本。夹具的音频为完整 RIFF/WAV PCM、16000 Hz、单声道、16 bit、12 秒正弦波；它用来验证传输、播放器与资产下载，不是配音质量证据。

- `node --test tests/audio-api.test.mjs tests/audio-chat.test.mjs`：22 项通过，目录原断言及新增模型操作、任务幂等/冲突、合成样本上传、授权拒绝、复刻试听、音色复用、取消、记录回填和会话分区通过；控制器另验证首条等待 snapshot 与初始化完成、三段正文在终态前可见、重复 chunk/多步消息/持久历史归并、后续轮次复用 attemptId、失败尝试撤回、历史读取失败时保留已收文本、重连不重发、音色确认/版本/会话隔离、迟到选择及作品回填、回填换音色失败时保留草稿；代理用可控分片逐段放行，终态前收到三段，验证纯切换零任务、重配一次和持久选择。
- `node --test tests/demo-e2e.test.mjs`：原 5 项回归通过，包含图片上传、SSE、双轮生图、Asset 下载、工具卡去重和测试 Schema 清理；未删减原断言。
- `node --check`、`git diff --check`：通过。

原测试依赖缺失的相邻 `mio-apifox` 启动器已由内置夹具补足：存在旧启动器则沿用；缺少时启动 `tests/fixtures/demo-sandbox.mjs`，用测试数据库中的唯一空 Schema 验证生命周期，所有 API 业务状态在内存中隔离。独立音频夹具 `tests/fixtures/audio-backend.mjs` 不需要数据库。

上述结果证明前端与受控替身的交互契约。真实 OneLink TTS、真实声音复刻和部署环境的 A/B/COS 链路需分别报告，不能由这些测试推导为已验收。当前 CUA 没有可用浏览器，创建 `iab` 测试页返回 `Browser is not available: iab`；因此 390px 浏览器布局和浏览器内播放未据此宣称验收。实际后端联合验证由本轮主任务继续核对。
