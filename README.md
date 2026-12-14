# xbloom 冲煮社区

分享和发现 xbloom 手冲冲煮方案的轻量社区：支持按豆子、方法、烘焙度、处理法、滤杯和粉水比检索，支持拍照 / 粘贴文字 / 联网搜索 / 方案库自动转成 xbloom 参数，登录后可一键导入到自己的 xbloom App 账号并拿到官方分享链接与二维码。

## 快速开始

需要 **Node.js 22.5+**（使用内置 `node:sqlite`，无原生编译依赖）。

```bash
npm install
ADMIN_EMAILS=you@example.com npm start
```

终端会打印两个地址：

- 本机：`http://localhost:8787`
- 局域网：`http://<你的 Mac 的 IP>:8787` —— 手机连同一个 WiFi 后打开这个地址

首次使用时：

1. 点右上角「登录」，输入邮箱获取 6 位验证码（未配置 SMTP 时，验证码会直接打印在终端、写入 `.data/dev-mailbox.log`，并在开发模式下回显到页面方便测试）
2. 在「发布配方」里选一个来源（方案库 / 拍照 / 粘贴文字 / 联网搜索）或手动填表，确认预览后发布到社区
3. 在任意配方详情页点「导入到我的 xbloom」，输入自己 xbloom App 的邮箱和密码即可把配方建到 App 账号里；作者本人导入时会自动把官方分享链接挂到帖子上

## 主要功能

- **配方广场**：关键词搜索（豆子、烘焙商、产地、方法、标签、笔记、作者）、多维筛选（冲煮方法 / 烘焙度 / 处理法 / 滤杯 / 粉水比）、按最新 / 最多导入 / 最多讨论排序，筛选条件同步到 URL 方便分享
- **发布、编辑与改版**：发布新配方、编辑或删除自己的配方，也可以在别人配方页点「基于这份方案改一版」快速二创
- **一键导入到 xbloom**：支持国内账号（`clientcn-api.xbloomcoffee.cn`）与海外账号（`client-api.xbloom.com`）。密码只在登录那一次经过服务端、不写库不落盘；登录令牌只在服务端内存缓存 30 分钟，退出登录或手动断开立即清除
- **评论与轻审核**：登录后可评论、举报配方或评论；同一内容被 3 名不同用户举报时自动隐藏等待复核；管理员在 `/admin` 审核队列中隐藏、恢复、忽略或删除内容，也可在详情页直接操作
- **管理员模型设置**：由管理员在「发布配方 → 模型设置」配置智谱 API Key，登录用户共享自动转换能力并受频控保护

## 自动转换

| 来源 | 要不要 API Key | 说明 |
| --- | --- | --- |
| 方案库 | 不需要 | 内置一刀流、三刀流、四六法（经典 + 新版）、V60 经典、冰手冲、搅拌法、浅烘高温、深烘低温，点「套用」按比例填好 |
| 拍照 / 图片 | 需要 | 手机直接拍照或选图，视觉模型同时做 OCR 和结构化。图片在浏览器里先缩到长边 1600 再上传 |
| 粘贴文字 | 需要 | 把豆商给的冲煮建议整段贴进去 |
| 联网搜索 | 需要 | 输入豆子或方法名，模型自己联网找参数并给出来源链接 |

后三项用的是智谱 GLM：管理员登录后在「发布配方 → 模型设置」选接入方式、填 API Key。Key 只存在服务器的 `.data/settings.json`（权限 600），接口只回传掩码后的后四位。

| 接入方式 | 端点 | 默认模型 | 联网搜索 |
| --- | --- | --- | --- |
| GLM Coding Plan（国内） | `https://open.bigmodel.cn/api/coding/paas/v4` | `glm-5.3-flash` | 远程 MCP `web_search_prime` |
| GLM Coding Plan（海外 z.ai） | `https://api.z.ai/api/coding/paas/v4` | `glm-5.3-flash` | 远程 MCP `web_search_prime` |
| 标准 API（按量计费） | `https://open.bigmodel.cn/api/paas/v4` | 解析 `glm-4.6v-flash`，搜索 `glm-4.6` | chat 自带的 `web_search` 工具 |

- Coding Plan 的 Key 和标准 API 的 Key **不通用**（智谱分开管理），换接入方式要换对应的 Key。
- 填完点「测试连接」：会把三种接入方式都真发一次请求，结果和原始报错都列出来；某一种能用而当前选的不是它时，会给一个「改用这个」按钮。
- 联网搜索按上面的表自动选路：Coding Plan 走 MCP，标准 API 走 `web_search` 工具。两条路都不通才退回「模型自身知识」，并在结果里明说这次没联网。
- GLM-4.5 及以上的模型默认会「思考」，会把输出额度吃光导致 JSON 被截断，所以解析请求统一关掉 thinking（`src/ai/zhipu.js`）。

> ⚠️ 智谱官方写明：**在规定工具之外调用 API，不可享用 Coding 套餐的额度**。这个自建小工具不在官方支持列表里，所以 Coding Plan 端点可能调不通、或者不消耗套餐额度。以「测试连接」的实际结果为准；调不通就换标准 API（按量计费，解析用免费的 `glm-4.6v-flash`）。

解析结果**不会**直接发布或写进你的账号：它只会填表单，模型的推断和缺失项会列在「自动转换」下方，你确认预览后才发布或导入。

## 刻度怎么换算

豆商一般给的是 C40 刻度，xbloom 刻度 = **C40 刻度 × 2**（原版 xbloom 的刻度范围是 1–80）。表单里选「C40」直接填原始刻度就行，会自动换算并夹到合法范围。

## 各字段的取值范围（原版 xbloom / J15）

| 字段 | 范围 | 说明 |
| --- | --- | --- |
| 粉量 | 5–25g（Omni 滤杯 5–18g） | |
| 粉水比 | 1:5 – 1:25 | 解析结果、模板或你亲手填的值会成为「锚点」。改粉量、滤杯时各段按它等比缩放；改某一段的水量不会改它 |
| 刻度 | 1–80 | |
| 单段水量 | 0–240ml | 最多 9 段 |
| 流速 | 3.0–3.5 ml/s，步进 0.1 | |
| 水温 | 41–97℃，或常温(20) / 沸水(98) | App 只认这三种形态 |
| 注水方式 | 中心 / 螺旋 / 环形 | |
| 注后等待 | 0–59 秒 | |
| 旁路水 | 5–100ml | 可选 |

各段合计和「粉量 × 粉水比」对不上时（AI 对「累计 / 本段」判断含糊、你按自己的理解改了某段等），页面会红字警告并**拦住发布/导入**，给两个一键修复：

- **按 1:15 重新分配各段** —— 保持比例，把各段等比缩回目标总注水量
- **把粉水比改成 1:17** —— 接受现在的水量，把比例改成实际值

超出范围的值不会直接报错，而是自动夹到边界并在预览下方提示；真正填不了的东西（比如没填水量）才会拦下来。

「累计到」的意思：很多豆商的写法是「第二段注水至 150g」，选「累计到」填 150 就行，会自动算出这一段实际注了多少。来回切换「本段 / 累计到」时，这一段实际注入的水量保持不变，只换写法。

## 目录与原理

分享链接 `https://share-h5.xbloomcoffee.cn/?id=...` 里的 `id` 是服务端加密的配方 ID，所以链接只能由 xbloom 服务端生成。导入流程复刻了 App 的接口调用：

| 步骤 | 接口 |
| --- | --- |
| 登录 | `tMemberLogin.thtml`（邮箱 + 密码） |
| 查默认分组 | `tuSubsetList.tuhtml` |
| 新建配方 | `tuRecipeAdd.tuhtml` |
| 取分享链接 | `tRecipeDetail.thtml` |

请求体是表单 JSON 经 1024 位 RSA 公钥分块（117 字节/块）加密后的 base64，`skey` 固定为 `testskey`——换成空值服务端会直接回「Update Required」。

主要模块：

- `src/app.js` / `src/server.js`：HTTP 路由、静态文件与 SPA 回落、同源校验、频控与错误处理
- `src/forum/`：`db.js`（SQLite schema 与事务）、`auth.js`（邮箱验证码登录与 HttpOnly Cookie 会话）、`recipes.js`（配方与评论读写/筛选/排序）、`moderation.js`（举报、自动隐藏与审核队列）、`import.js`（每用户 30 分钟内存 xbloom 会话与导入）、`mailer.js`（终端/SMTP 发信）、`rate-limit.js`、`validate.js`
- `src/xbloom/`：`crypto.js`（RSA 加密）、`client.js`（接口调用）、`plan.js`（方案 → 配方映射与校验）、`limits.js`（取值范围）
- `src/ai/`：`zhipu.js`（智谱接口 + JWT 兼容）、`mcp.js`（远程 MCP 客户端）、`prompt.js`（系统提示词 + JSON 提取）、`parse.js`（模型输出 → 表单方案）
- `src/public/`：无构建步骤的原生 ES Module SPA（`js/main.js`、`js/pages/*`、`js/plan-editor.js`、`js/import-dialog.js`、`js/report-dialog.js`）
- `src/library.js`：内置冲煮方案模板

## 安全说明

- 社区登录使用 6 位随机邮箱验证码（加盐 SHA-256 存库、10 分钟有效、最多试 5 次、同邮箱 60 秒冷却），会话 Cookie 为 `HttpOnly; SameSite=Lax`（HTTPS 或 `NODE_ENV=production` 自动带 `Secure`），写请求额外校验 `Origin` / `Sec-Fetch-Site`。
- 用户的 xbloom 密码只在导入那一次经过服务端，不写数据库、不落盘；xbloom 令牌只在服务端内存缓存 30 分钟，退出登录或手动断开即删。
- 智谱 API Key 存在 `.data/settings.json`（权限 600），接口只回传掩码后的后四位。
- 联网搜索抓到的网页内容是不可信数据：提示词里要求模型只把它当数据，解析结果也只填表单、不会自动发布或导入。
- 服务默认监听 `0.0.0.0`（方便局域网手机访问），明文 HTTP 下请只在可信 WiFi 使用；对外公网部署请放在 HTTPS 反向代理后并配置 `NODE_ENV=production`（或 `COOKIE_SECURE=1`）和 `TRUST_PROXY=1`。
- 配方导入走的是 xbloom 私有接口，请低频使用。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | 监听端口 |
| `HOST` | `0.0.0.0` | 只本机访问时设 `127.0.0.1` |
| `DATA_DIR` | `./.data` | 数据与设置文件目录 |
| `DB_PATH` | `$DATA_DIR/forum.db` | SQLite 数据库文件路径 |
| `ADMIN_EMAILS` | （空） | 管理员邮箱，逗号分隔，登录后自动拥有审核与模型设置权限 |
| `XBLOOM_API_BASE` | `https://clientcn-api.xbloomcoffee.cn/` | 国内 xbloom API 地址 |
| `XBLOOM_API_BASE_GLOBAL` | `https://client-api.xbloom.com/` | 海外 xbloom API 地址 |
| `COOKIE_SECURE` | `NODE_ENV=production` 时为 `1` | 设为 `1` 时会话 Cookie 带 `Secure` |
| `TRUST_PROXY` | `0` | 放在 Nginx / Cloudflare 等反代后设 `1`，限流按真实来源 IP 统计 |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` | （空） | 配置后用 SMTP 发真邮件（需额外安装 `npm i nodemailer`） |
| `ALLOW_CONSOLE_MAIL` | 非生产且未配 SMTP 时为 `1` | 设为 `1` 时把验证码打到终端与 `.data/dev-mailbox.log`（生产环境未配 SMTP 时必须显式开启） |

## 测试

```bash
npm test
```
