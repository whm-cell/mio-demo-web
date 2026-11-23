# Mio Web Demo（对话 · 生图 · 音频）

零外部依赖的本地 Mio 交互式 Web 工作台（Node 24 内置模块 + 原生浏览器 ES Modules，无需 `npm install`），支持一键拉起零扣费 **Mio Sandbox** 或连接常驻 **Mio Dev** 环境。

## 目录结构

- `package.json`：脚本入口（`start` / `start:proxy` / `test`）
- `server.mjs`：绑定 `127.0.0.1`（默认 `4320`），提供静态页面、`/demo-api/config` 环境切换、`/api/*` 同源反向代理（自动重写 `Origin`、处理 `Set-Cookie`、无缓冲 SSE 实时流转发）、白名单受控的 `PUT /demo-api/cos-upload` 二进制中继，以及 `--with-sandbox` 子进程生命周期管理
- `public/index.html`、`public/styles.css`、`public/api.js`、`public/app.js`：纯前端响应式中文交互界面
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
- `DEMO_MODE`：初始目标模式 `sandbox` 或 `dev`（默认 `sandbox`）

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
