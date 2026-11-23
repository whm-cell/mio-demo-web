# Mio Web Demo（对话 · 生图 · 音频）

零外部依赖的本地 Mio 交互式 Web 工作台（Node 24 内置模块 + 原生浏览器 ES Modules，无需 `npm install`），支持一键拉起零扣费 **Mio Sandbox** 或连接常驻 **Mio Dev** 环境。

## 目录结构

- `package.json`：脚本入口（`start` / `start:proxy` / `test`）
- `server.mjs`：绑定 `127.0.0.1`（默认 `4320`），提供静态页面（含 `/auth/wechat/qr-complete` 微信授权完成页）、`/demo-api/config` 环境切换、`/api/*` 同源反向代理（支持 HTTPS/公网 `Origin` 透传与回环 `Origin` 重写、`Set-Cookie` 剥离 `Domain` 并保留 HTTPS/`__Secure-`/`__Host-` 的 `Secure` 属性、`/api/auth/callback/wechat` 脱敏边界日志 `wechat_callback_proxy`、无缓冲 SSE 实时流转发）、白名单受控的 `PUT /demo-api/cos-upload` 二进制中继，以及 `--with-sandbox` 子进程生命周期管理
- `public/index.html`、`public/qr-complete.html`、`public/styles.css`、`public/api.js`、`public/app.js`：纯前端响应式中文交互界面、内嵌 `WxLogin({ self_redirect: true })` 自定义 `<div>` 微信扫码标签页（零二次弹窗）与微信 QR Polling 诊断面板
- `tests/demo-e2e.test.mjs`：基于 `node:test` 的真实端到端测试套件

## 快速启动

### 方式一：一键拉起零扣费 Sandbox + Demo UI（推荐）

```bash
cd mio-demo-web
npm start
```

若 `http://127.0.0.1:4319/readyz` 尚未就绪，`server.mjs --with-sandbox` 会拉起 Sandbox。存在相邻 `mio-apifox` 时沿用其启动器；缺少时使用仓库内 `tests/fixtures/demo-sandbox.mjs`。内置夹具只提供本地测试数据，并用测试数据库中的唯一空 Schema 保留原有创建与清理验证，不调用供应商。随后在浏览器打开：

- **http://127.0.0.1:4320**

点击左侧 **「一键登录沙盒测试账号」** 即可开始体验多轮对话生图、看图追问与引用二次生图。按 `Ctrl+C`（`SIGINT`）或发送 `SIGTERM` 时会自动优雅关闭沙盒并清理临时 Schema。

### 方式二：仅启动代理并连接已有 Sandbox 或 Mio Dev

```bash
cd mio-demo-web
npm run start:proxy
```

在页面左上角可实时切换：
- **Mio Sandbox 零扣费模拟**（`http://127.0.0.1:4319`）
- **Mio Dev 常驻环境**（`http://localhost:4310`，需使用你在 Dev 环境注册的账号并在「配置 / 测试 Key」弹窗中保存已授权的 OneLink Key）

## 环境变量

- `DEMO_PORT`：Demo 服务端口（默认 `4320`，`0` 表示随机可用端口）
- `MIO_SANDBOX_PORT`：Sandbox 端口（默认 `4319`）
- `MIO_DEV_ORIGIN`：Dev 上游地址（默认 `http://localhost:4310`）
- `MIO_PUBLIC_ORIGIN`：可选，强制覆盖转发给上游的对外 `Origin`（如 `https://<callback-domain>`）；未设置时自动透传公网 / HTTPS 请求 `Origin`（仅本地回环 HTTP 重写为上游地址）
- `DEMO_MODE`：初始目标模式 `sandbox` 或 `dev`（默认 `sandbox`）

## 真实微信扫码登录（QR Polling）端到端测试

用于针对 `codex/auth-qr-polling` 分支开展真实微信网站应用 + 手机微信扫码验收。

### 1. 启动 `auth-qr-polling` 后端（`:4310`）

在 `/Users/coolm/.codex/worktrees/auth-qr-polling/mio` 的私有 `.env` 中配置微信网站应用凭据与公网 HTTPS 回调域：

- `MIO_AUTH_BASE_URL=https://<callback-domain>`（与微信开放平台登记的授权回调域一致，不含路径和末尾 `/`）
- `MIO_AUTH_WECHAT_ENABLED=true`
- `MIO_AUTH_WECHAT_APP_ID=...` 与 `MIO_AUTH_WECHAT_APP_SECRET=...`

执行显式迁移并启动常驻 Dev 服务（监听 `:4310`）：

```bash
cd /Users/coolm/.codex/worktrees/auth-qr-polling/mio
pnpm migrate:dev --apply
pnpm build
pnpm start:dev
```

### 2. 启动 `mio-demo-web` Dev 代理（`:4320`）

```bash
cd /Volumes/ssd/gs_projects/p-mio/mio-demo-web
DEMO_MODE=dev npm run start:proxy
```

> 若上游非默认 `http://localhost:4310`，可附加 `MIO_DEV_ORIGIN=...`；若外层反代不传递标准 `Origin` / `X-Forwarded-Proto`，可显式设置 `MIO_PUBLIC_ORIGIN=https://<callback-domain>`。

### 3. 将公网 HTTPS 隧道 / 反向代理指向 `http://127.0.0.1:4320`

将 `https://<callback-domain>` 的全部流量（包含 `/`、`/auth/wechat/qr-complete`、`/api/auth/*`、`/api/v1/*`）反代或隧道转发至 `http://127.0.0.1:4320`（保持同源并建议透传 `X-Forwarded-Proto: https` 与原始 `Origin`）。

随后在桌面浏览器访问 **`https://<callback-domain>/`**，确认左上角环境为 **Mio Dev 常驻环境** 且 `/readyz` 就绪。

### 4. 内嵌 `WxLogin({ self_redirect: true })` 扫码验收与边界日志核对

本 Demo 在左侧「账号会话」卡片提供三标签切换：**邮箱登录 / 注册账号 / 微信扫码**。切换到 **「微信扫码」** 时不会调用 `window.open` 弹出二级窗口，而是：
- 调用 `POST /api/auth/wechat/qr-session`，严格校验 `authorization_url` 来自 `https://open.weixin.qq.com` 并解析 `appid`、`redirect_uri`、`state`、`scope`；
- 动态加载微信官方 `wxLogin.js` 并以 `new WxLogin({ self_redirect: true, id: 'wechatQrEmbedContainer', ... })` 在自定义 `248×248` `<div>` 容器内直接渲染缩放适配后的微信二维码；
- 扫码授权后，微信在同内嵌 iframe 内重定向至 `/api/auth/callback/wechat` 并落地 `/auth/wechat/qr-complete`（自动启用紧凑 iframe 视图并隐藏关闭按钮，仅向同源父页发送无凭据唤醒消息 `mio-wechat-qr-callback-landed`），主页面始终通过真实 `GET /api/auth/wechat/qr-session/{id}/poll` + `GET /api/v1/me` 建立登录态。

#### 五项 `real-wechat` 验收检查清单

1. **内嵌二维码渲染（零二次弹窗）**：在左侧账号卡片切换到 **「微信扫码」** 标签，确认 `POST /api/auth/wechat/qr-session` 返回 `201`（`qrcode_id`、`authorization_url`、`expire_seconds: 300`），写入 `__Secure-mio.state` 与限定 poll 路径的 `__Secure-mio.wechat_qr`，二维码直接显示在自定义 `248×248` 容器内，不弹出新窗口，页面持续 `pending` 轮询。
2. **手机扫码确认、UI 与 `wechat_callback_proxy` 边界日志核对**：使用手机微信扫码并确认授权，观察：
   - **正常收敛路径**：`server.mjs` stdout 输出单行脱敏 JSON 日志 `wechat_callback_proxy`（绝不打印 `code`/`state` 或 Cookie 明文），其中 `statusCode: 302`、`hasCookieHeader: true`、`hasStateCookieName: true`、`secFetchDest: "iframe"`、`setSessionCookie: true`；内嵌 iframe 落地 `/auth/wechat/qr-complete` 显示紧凑版「扫码授权已完成，正在确认登录...」并唤醒 `/poll`；左侧诊断面板状态流转依次出现 `created(201) -> pending -> iframe_cb(ok) -> confirmed`（容忍隧道瞬态 `401` 重试）并自动拉取 `/api/v1/me` 完成登录（新用户建号、已有微信用户复登不重复建号）。
   - **若浏览器拦截跨站触发的 iframe `SameSite=Lax` Cookie**：会清晰暴露为 `wechat_callback_proxy` 中 `statusCode: 400` 且 `hasStateCookieName: false`（`hasCookieHeader: false` 或未携带 `(__Secure-)mio.state`）、`setSessionCookie: false`，后端返回 `400 STATE_MISMATCH` 且不会错误标记 QR 为登录成功，便于第一时间确认是否触发浏览器 `SameSite=Lax` + `self_redirect` iframe 边界。
3. **单次消费校验（`confirmed -> consumed`）**：登录成功后在左侧「QR Polling 诊断」卡片点击「再轮询一次（验证 consumed / expired）」，观察状态流转追加 `consumed`（`200 { status: "consumed" }`），且当前登录态保持不变。
4. **取消 / 拒绝授权校验（`failed`）**：退出登录并重新加载微信二维码，在手机端取消/拒绝授权，确认内嵌完成页安全显示紧凑脱敏错误（如 `WECHAT_AUTH_FAILED`），主页面轮询收到 `failed` 后自动停止、遮罩提示「点击刷新二维码」且保持未登录。
5. **过期与跨浏览器隔离校验（`expired` / `400` / `401`）**：等待超过 5 分钟（300 秒）后观察轮询返回 `expired`、自动停止并显示刷新遮罩（或在登录后满 5 分钟手动再轮询观察 `expired` 覆盖 `consumed`）；确认跨浏览器/无匹配 Cookie 请求无法消费或窃取结果（缺/错 QR Cookie 返回 `400 STATE_MISMATCH`，缺/错匹配 Session Cookie 返回 `401 UNAUTHORIZED`）。

## 素材库独立验收页

启动 Demo 后打开 `/materials.html`，或点击工作台侧栏的「素材库验收台」。页面复用同源登录 Cookie，支持本人的 AIGC / 真人组本地分页、AIGC 建组、同步远端重命名、显式单批同步、素材审核复核及操作查询。本人真人认证使用独立模块；视频生成仍待对应后端单元接入，本页不提供正式产品 UI。

图片流程分为申请上传权限、**浏览器直接 PUT COS**、`complete` 确认 ready 原件、显式提交远程素材登记和审核。登记请求只传本地 `assetId`。素材页不会使用 `/demo-api/cos-upload` 中继，也不会在 CORS 失败后自动回退；必须在私有 COS 桶为浏览器实际访问 Demo 的精确 Origin 放行 PUT / OPTIONS 与所需请求头。既有对话页上传保持原行为。

本地图片提示沿素材 PRD：JPEG / PNG / WEBP，≤20 MiB，宽高均为 300–6000，宽高比 0.4–2.5；后端以真实内容校验为准。COS 上传成功不代表素材审核通过。素材图片登记需要后端 Unit 2 就绪；未开放的接口会显示实际错误，不伪造成功。

「移除素材组…」和单素材的「移除…」默认仅从本地列表移除。选择删除远程素材组后，点击「继续」会显示组名、当前本地计数和整组永久删除的范围，包括 Mio 尚未显示的远程素材。只有点击「永久删除整组」才会对该组提交 `scope: "upstream"` 与 `confirmCascade: true`。COS 原件保留。真人授权需通过第三方渠道另行撤销。仅本地移除组时，须先逐项移除组内本地素材。

删除失败或结果未知时，页面保留目标。服务器返回操作 ID 后可点击「查询原操作」；服务器明确成功后才移除对应列表项。手动重试需要重新选择范围并确认，同一目标、版本和范围沿用当前页面的 requestId。本页最近 20 个操作 ID 按环境和用户保存在 `sessionStorage`，刷新后需显式查询服务端事实。离开或隐藏页面时停止审核轮询，账号或后端变化时清空旧上下文。

真实验收应连接已核验候选的 Dev；Sandbox 不自动具备素材 API。下面的本地协议替身仅用于页面与错误分支验证，不访问业务库、COS 或外部供应商：

```bash
node tests/materials-fixture.mjs
# 打开输出的随机回环 URL；使用任意格式正确的邮箱和任意密码登录该离线夹具。
# 新建名称为「结果未知」的组可观察 unknown 分支。Ctrl+C 关闭夹具与其 Demo 子进程。
```

使用 `node --test tests/materials.test.mjs` 运行定向客户端与轮询回归。浏览器删除回归可在另一个终端用 Playwright CLI 运行，每次使用全新的离线夹具：

```bash
playwright-cli -s=materials-delete open '<夹具输出的 URL>' --browser=chrome
playwright-cli -s=materials-delete run-code --filename tests/materials-delete.browser.js
playwright-cli -s=materials-delete close
```

真实远程删除、COS 直传、手机认证和素材生成须以真实后端验收为准。

### 本人真人认证验收

认证面板展示待本人审阅的测试授权说明，须单独勾选后才能主动创建会话。POST 仅发送固定 `{requestId,source:"materials",returnTarget:"materials"}`；二维码在浏览器本地生成，内容是后端给出的本系统 HTTPS `/auth-sessions/{id}/launch` 链接。页面不获取远端 H5Link、BytedToken 或客户端认证成功证明，不加载第三方二维码图片服务。二维码编码器是本地收录的 Project Nayuki QR Code generator v1.8.0，保留 MIT 声明、固定版本来源和源文件 SHA-256，见 `public/vendor/qrcodegen-source.json`；未新增 npm 依赖。

会话展示 20 分钟倒计时，按服务端 `pollAfterMs` / `Retry-After` 用 GET 查询本地状态。停止轮询、隐藏或离开页面会停止本页查询，停止不代表远端撤销。「复核原会话」是独立的显式动作，仅点击时发送 `POST /auth-sessions/{id}/refresh {}` 让后端核对原认证结果，绝不由定时器调用；它不新建会话。403/429 后保留原会话和二维码，不自动重发。pending/unknown 的有效原二维码可继续使用；unknown 无二维码时需人工核对。`AUTH_QUERY_LIMITED` 同时可能表示频率或次数限制，页面不会把该码直接判成永久预算耗尽。未知创建响应的手动重试沿用原 requestId；过期/失败/完成后再次新建，需要重新勾选测试说明。仅服务端 completed 及本地 groupId 会刷新本人真人组列表，二维码同时清除。

浏览器仅按后端环境和 owner 在 `sessionStorage` 保存两个本地 UUID（requestId / sessionId），不保存 launchUrl、token 或 QR 图片。重新登录或切换环境会清空旧页面，并通过当前 owner 的 GET 重新核对保留的会话。公开手机入口和回调需对应后端候选的可达 HTTPS；测试说明仍是候选，不表示法律或合规评审已经完成。真实会话、扫码和回调验收须在界面、候选和公开路由经核对后由本人明确参与，不由普通测试自动触发。

认证定向回归：`node --test tests/materials-auth.test.mjs`。离线页面夹具的 `POST /api/fixture/auth-case` 接受 `{state:"pending"|"unknown"|"expired"|"completed"}` 来切换替身查询结果；该控制入口仅存在于本地测试夹具，不是 Mio API。它不联网、不采集人脸，也不能证明真实活体验证或手机回调成功。

## 运行端到端测试

```bash
cd mio-demo-web
npm test
```

## 对话与音频

默认打开 `#audio`，通过侧栏切回 `#chat` 对话与生图。两个模块分别读取 `workspace=audio` 与默认图片会话，音频任务提交后由前端每 1.5 秒查询，刷新后从持久会话历史恢复任务卡。

音频页支持：

- 对话模型与配音模型分别选择；语速、音量、声调、输出格式来自后端模型约束。
- 音色面板直接读取本地目录，支持重新读取、搜索、来源、收藏、详情及分页，并展示完整匹配总数；不调用供应商音色查询。已有预览读取本人音频资产；「试读一段」只回填正文，确认发送后才生成。
- 复刻上传一份 MP3/WAV/M4A 样本（≤20 MiB），由后端验证真实格式与 10–300 秒时长。用户确认样本使用权后才能发送复刻请求。
- 音频结果展示原生播放器、实测时长、正文及参数，支持重新签发下载地址、回填正文和参数继续修改、复刻音色用于配音。
- 停止对话回复与取消音频任务分别操作；切换模块、断开或关闭浏览器不取消已受理任务。未知和失败状态保留错误及恢复入口，不显示推测进度。

功能是否可提交由后端模型能力决定。登录本人账号并配置 OneLink Key 后，后端仍需先部署 B 音频检测、完成 A 迁移并导入有来源依据的 TTS/clone 模型路由。前端不会制造模型能力。

音频 API、界面控制器及代理验证不依赖相邻 `mio-apifox`、供应商 Key 或数据库：

```sh
npm run test:audio
```

原 `npm test` 保留图片上传、双轮对话、生图 SSE、工具卡去重以及隔离数据库 Schema 创建/清理断言；本机需有 `../mio` 的测试依赖和 `MIO_TEST_DATABASE_URL`（也可读取其 `.env` 中的同名值）。缺少 `mio-apifox` 时自动使用仓库内夹具和 PNG，测试断言不变。

仅查看本地音频交互可运行两个终端，全部响应均来自测试数据：

```sh
AUDIO_FIXTURE_PORT=4322 node tests/fixtures/audio-backend.mjs
DEMO_PORT=4321 MIO_DEV_ORIGIN=http://127.0.0.1:4322 node server.mjs --mode dev
```

登录虚拟账号 `audio@example.test` / `synthetic-test-password`。该夹具生成的结果是可解码的 12 秒正弦波 WAV，用于验证播放和下载；不代表真实供应商配音或复刻验收。

实际接入与验证边界见 [音频接入记录](docs/audio-integration.md)。
