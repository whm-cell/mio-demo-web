# 音频页面接入与后端走查

核验日期：2026-11-18。

## 已实现前端

原生 ES Modules 音色工作台默认从 `#audio` 进入，`#chat` 保留原有对话生图页面。音频模块复用现有 Cookie 认证、OneLink Key 配置与同源代理。支持模型选择、显式刷新、来源筛选、搜索、只看收藏、12 条游标分页、详情、收藏/取消收藏。显示可用性、最近同步、过期快照与服务错误。环境/账号/Key/目录版本变化会清空列表、关闭详情并取消旧请求。

空目录、无模型、未登录、加载、刷新失败和接口未装载均有独立反馈。详情不推断语言、性别等未知元数据。TTS、声音复刻执行与试听尚未实现于后端，因此未提供可提交的生成表单。

## 后端源码与现场

权威契约为 `../mio/docs/apis/audio.md`。`src/plugin.ts` 装载 `/api/v1/audio`，处理器位于 `src/audio/http.ts`。模型与音色读取来自本地 providers 存储；只有显式 POST refresh 才执行固定 OneLink 音色查询。收藏只写本人本地音色。响应中的 `generationAvailable=false`、`previewAssetId=null` 明确表示没有音频生成/试听结果。

本机实测：

| 路径 | Dev 4310 | Demo 4320 | 结论 |
| --- | --- | --- | --- |
| `/readyz` | 200 ready | 200 ready，同一实例 ID | 后端与代理连通 |
| `/api/v1/audio/models` | 401 UNAUTHORIZED | 401 UNAUTHORIZED | 音色模型路由已装载，执行用户认证 |
| `/api/v1/audio/voices` | 401 UNAUTHORIZED | 401 UNAUTHORIZED | 音色目录路由已装载，执行用户认证 |
| `GET /api/v1/audio/voices/refresh` | 405 METHOD_NOT_ALLOWED | 405 METHOD_NOT_ALLOWED | 刷新路由存在，仅接受正确写入方法 |

Sandbox 4319 没有监听；本机缺少 `../mio-apifox/scripts/start-mock-sandbox.mjs`，因此原 Sandbox 全流程测试不能启动。此限制不影响 Dev 代理或独立音频回归。

## 验证

- `cd ../mio && pnpm test tests/audio`：2 个文件、50 项测试通过；使用隔离数据库和供应商替身，覆盖协议、鉴权、目录发布、过滤分页、资源归属、稳定引用与收藏等。
- `npm run test:audio`：10 项通过，真实临时 HTTP 上游经 Demo 代理测试模型、空目录、显式刷新、Origin/Cookie、分页、详情、收藏幂等、过滤编码、错误请求 ID、取消请求和页面资源。
- 浏览器用独立回环服务与虚拟账号检查未登录、空目录、同步、分页、详情、收藏/取消收藏、筛选、模块切换及响应式布局。
- `node --check` 与 `git diff --check` 通过。
- 原 `npm test`：上传目标校验通过，Sandbox 全流程因上述相邻依赖缺失失败；没有跳过或弱化原测试。

真实账号登录后的可用目录、Key 权限、部署适配与供应商真实查询尚未实测。没有调用付费生成模型，测试目录内容全部为明确的本地 fixture。现有结果证明接口装载与隔离链路，不等同于供应商真实业务验收。
