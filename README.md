# Mio Web Demo（多轮对话 · 视觉理解 · AI 生图）

零外部依赖的本地 Mio 交互式 Web 工作台（Node 24 内置模块 + 原生浏览器 ES Modules，无需 `npm install`），支持一键拉起零扣费 **Mio Sandbox** 或连接常驻 **Mio Dev** 环境。

## 目录结构

- `package.json`：脚本入口（`start` / `start:proxy` / `test`）
- `server.mjs`：绑定 `127.0.0.1`（默认 `4320`），提供静态页面、`/demo-api/config` 环境切换、`/api/*` 同源反向代理（自动重写 `Origin`、处理 `Set-Cookie`、无缓冲 SSE 实时流转发）、白名单受控的 `PUT /demo-api/cos-upload` 二进制中继，以及 `--with-sandbox` 子进程生命周期管理
- `public/index.html`、`public/styles.css`、`public/api.js`、`public/app.js`：纯前端响应式中文交互界面
- `tests/demo-e2e.test.mjs`：基于 `node:test` 的真实端到端测试套件

## 快速启动

### 方式一：一键拉起零扣费 Sandbox + Demo UI（推荐）

```bash
cd /Volumes/ssd/gs_projects/p-mio/mio-demo-web
npm start
```

若 `http://127.0.0.1:4319/readyz` 尚未就绪，`server.mjs --with-sandbox` 会自动拉起 `../mio-apifox/scripts/start-mock-sandbox.mjs`（使用 `mio_regression_test` 临时 Schema 与全本地拦截 Mock，零外网调用、零扣费），随后在浏览器打开：

- **http://127.0.0.1:4320**

点击左侧 **「一键登录沙盒测试账号」** 即可开始体验多轮对话生图、看图追问与引用二次生图。按 `Ctrl+C`（`SIGINT`）或发送 `SIGTERM` 时会自动优雅关闭沙盒并清理临时 Schema。

### 方式二：仅启动代理并连接已有 Sandbox 或 Mio Dev

```bash
cd /Volumes/ssd/gs_projects/p-mio/mio-demo-web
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
cd /Volumes/ssd/gs_projects/p-mio/mio-demo-web
npm test
```

## 音频工作台

打开 `http://127.0.0.1:4320/#audio`（默认页面），可通过侧栏切回 `#chat` 对话与生图。

当前依据后端 `../mio/docs/apis/audio.md` 接入以下能力：

- `GET /api/v1/audio/models`：加载本人可用音色目录模型。
- `GET /api/v1/audio/voices`：读取本地目录，支持搜索、来源、收藏筛选与游标分页。
- `POST /api/v1/audio/voices/refresh`：用户显式点击后，使用所选 `modelRef` 查询供应商音色。
- `GET /api/v1/audio/voices/{voiceRef}`：读取详情。
- `PATCH /api/v1/audio/voices/{voiceRef}`：显式设置收藏状态。

读取、搜索、查看详情不会触发供应商刷新。页面展示刷新时间、过期目录、错误代码与请求 ID；切换环境、账号、Key 或模型目录版本时清空音色状态并取消旧请求。供应商未提供的语言等信息保留未知值。当前后端没有配音、复刻执行或试听能力，对应功能显示「暂未开放」。

本机缺少 `../mio-apifox` 时，请使用 `npm run start:proxy -- --mode dev` 连接已经就绪的 Dev 服务。需登录本人账号，保存并测试 OneLink Key，且后端已迁移 providers 音色表并为目录模型导入启用 `audio.voices.list` 适配。前端不会自行制造或启用模型。

音频接口与同源代理回归使用独立本地 fixture，无需 Sandbox、供应商 Key 或数据库：

```sh
npm run test:audio
```

原 `npm test` 仍运行 Sandbox 聊天生图端到端套件，需要相邻 `mio-apifox`、样例文件与测试数据库。

本次走查结果与验证边界见 [音频接入记录](docs/audio-integration.md)。
