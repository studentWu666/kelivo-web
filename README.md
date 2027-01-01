# Kelivo WebUI

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2FstudentWu666%2Fkelivo-web)
[![Deploy to EdgeOne Makers](https://img.shields.io/badge/Deploy%20to-EdgeOne%20Makers-0052d9?logo=tencentcloud&logoColor=white)](https://edgeone.ai/makers/new?repository-url=https%3A%2F%2Fgithub.com%2FstudentWu666%2Fkelivo-web&project-name=kelivo-web)人工添加：目前worker和maker上部署暂无法使用

一个在浏览器里本地运行的 [Kelivo](https://github.com/Chevey339/kelivo) 网页复刻版——沿用同一套视觉语言（Material 3、默认靛蓝 `#4D5C92` 配色、三环 Logo、「深度思考」卡片、大圆角输入框），用零依赖的 Node.js + 原生前端实现，而且**真的能用**：填上你自己的 API Key 就能流式聊天。

> 独立项目，并非 Kelivo 官方界面。设计与产品灵感来自 [Chevey339/kelivo](https://github.com/Chevey339/kelivo)（AGPL-3.0）。

## 一键部署到云端

不想在本地开终端？点上面的按钮可以把这套 WebUI 直接部署到 Cloudflare Workers 或 EdgeOne Makers（两者都有免费额度），部署完用平台给的地址打开，填上自己的模型提供商即可使用：

| 平台 | 部署方式 | 数据存哪里 | 配置文件 |
| --- | --- | --- | --- |
| **Cloudflare Workers** | 点「Deploy to Cloudflare Workers」→ 授权 GitHub → 自动创建 Worker、静态资源与 KV | Workers KV（绑定 `KELIVO_KV`：键 `store` 存数据，`img:<id>` 存聊天图片） | `wrangler.jsonc`、`cloud/cloudflare.mjs` |
| **EdgeOne Makers** | 点「Deploy to EdgeOne Makers」→ 选仓库与站点后创建项目 | EdgeOne Blob（`kelivo-web` 命名空间：`store.json` 存数据，`img/<id>` 存聊天图片） | `edgeone.json`、`cloud-functions/api/*.js` |

- 两种云端部署共用同一套接口实现（`cloud/app.mjs`）：静态页面来自 `public/`，`/api/chat`、`/api/models`、`/api/websearch/test`、`/api/store`、`/api/uploads` 与本地版行为一致（包括三种协议的流式聊天、Web Search / Web Fetch 与原版记忆工具循环、图片发送）；EdgeOne 的路由文件（`cloud-functions/api/**`）覆盖全部接口，包括 `/api/auth/*` 访问密码接口
- **Base URL 容错**：OpenAI 兼容 / Anthropic / Gemini 提供商的 Base URL 只填了主机名（例如 `https://relay.example.com/`）时会自动补上 `/v1`（Gemini 为 `/v1beta`）；如果上游返回的是网页（HTML）、空响应或非流式内容，错误信息会明确说明（例如「Base URL 可能遗漏 `/v1`」），不再静默显示空回复；若中转站忽略 `stream: true` 直接返回普通 JSON，也会自动按非流式结果解析
- 云端版把数据存在平台存储里，换设备打开同一个地址即可继续使用；**设置页的「数据备份」会改为云端说明**——原版 Kelivo ZIP 备份的导入 / 导出与 WebDAV 备份依赖本机文件系统与 SQLite，只在本地 `node server.mjs` 运行时可用
- Cloudflare KV 在 `wrangler.jsonc` 里只写了绑定名，首次部署时 Wrangler 会自动创建命名空间（Beta 自动预置）；也可以自己在控制台创建后把 `id` 填进去
- **EdgeOne Makers 的函数超时（SSE 长连接）**：Cloud Functions 默认单次请求最长只能跑 **30 秒**，超时会被平台直接掐断 SSE 连接（表现为回复到一半停住或中断）。`edgeone.json` 里已设置 `cloudFunctions.nodejs.maxDuration: 120`（免费版上限 120 秒，专业版可到 900 秒），单次回复 / 多轮工具循环最长约 2 分钟；超过仍会被平台中断，此时前端会提示「连接提前中断」或显示错误，不再静默空白。需要更长回复时请用本地版、Cloudflare，或升级后调高 `maxDuration`
- SSE 流式本身在 EdgeOne Makers 上可用（实测逐块到达、40 秒静默不断线）；服务端每 10 秒发一条 `: keep-alive` SSE 注释心跳，避免模型长时间思考或抓取网页时被中间代理误判为空闲连接
- EdgeOne Makers 的云函数请求体上限 6 MB：对话历史特别大时可能触到限制
- ⚠️ 云端版是给个人自用的：没有多用户隔离，**所有能打开这个地址的人都共用同一份数据**（包括你填的 API 密钥，平台存储里是明文）。可以在部署平台设置环境变量 `KELIVO_PASSWORD` 开启访问密码（输入一次后每台设备长期有效）；请勿把公开地址发给不信任的人，或在里面保存敏感信息

也可以在本地验证云端适配：

```bash
npm install            # 开发工具：wrangler、@edgeone/pages-blob、@lobehub/icons-static-svg（仅同步品牌图标时用）
npm run dev:cf         # 用 wrangler dev 本地跑 Worker（KV 使用本地模拟）
```

## 快速开始

需要 Node.js 18+，本地运行无需 `npm install`。

```bash
cd kelivo-web
node server.mjs          # 或：npm start
# → http://localhost:4173
```

打开后点左下角**齿轮图标 → 提供商 → 添加提供商**，可以选预设（DeepSeek、OpenAI、Anthropic、Gemini、OpenRouter、SiliconFlow、Moonshot、智谱 GLM、通义千问、Ollama、xAI、Groq），也可以自己填：

1. 填 **API 地址（Base URL）**，如 `https://api.deepseek.com/v1`
2. 粘贴 **API 密钥**（本地服务如 Ollama 可留空）
3. 点 **获取模型** 从提供商直接拉取模型列表（或手动填写模型 ID）
4. 点 **保存提供商** → 在输入框左下角选模型 → 开聊

### 部署到自己的服务器（Nginx 反向代理 / 宝塔）

如果不想把服务直接监听公网，可以按「Nginx 对外 → Node 只监听 127.0.0.1」的方式部署：

```bash
git clone https://github.com/studentWu666/kelivo-web.git && cd kelivo-web
mkdir -p data && printf 'PORT=4174\n' > data/server.env   # data/ 被 .gitignore 忽略，需在服务器上单独创建
npm run start:prod      # = node --env-file-if-exists=data/server.env server.mjs（需要 Node.js 22.9+ / 20.19+）
```

- `PORT` 默认是 `4173`：一旦前面还有 Nginx 占着 4173，Node 必须换端口（如上面的 4174），否则两边抢同一端口会 reload 失败；`HOST` 默认 `127.0.0.1`，保持即可，只让 Nginx 对外
- 较旧的 Node 不支持 `--env-file-if-exists` 时，改用 `PORT=4174 node server.mjs` 或在进程管理器里直接配环境变量
- Nginx 反代最小示例（流式聊天需要长超时；建议关掉响应缓冲）：

```nginx
server {
    listen 4173;
    server_name your.domain;
    location / {
        proxy_pass http://127.0.0.1:4174;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 86400s;   # SSE 流式回复
        proxy_buffering off;         # 逐 token 立即下发
    }
}
```

> ⚠️ **暴露到局域网 / 公网前必须加访问控制**：默认没有任何登录，`GET /api/store` 会返回全部对话、提供商与 API 密钥、WebDAV 凭据；`/api/chat` 与 `/api/webdav/*` 还会让服务端访问你传入的任意 URL（可被当作 SSRF / 代理跳板）。打开 WebUI 后可在「设置 → 访问密码」中设置一个访问密码（单用户共享密码；输入一次后每台设备长期有效），或设置环境变量 `KELIVO_PASSWORD`；部署在反向代理后仍建议再加一层 Nginx Basic Auth / IP 白名单或只通过 VPN / 内网访问，公网访问请务必套 HTTPS，不要把明文端口直接映射到公网。
>
> 简易 Basic Auth：`htpasswd -c /www/server/panel/vhost/nginx/kelivo_web.htpasswd 用户名`，再在 `location /` 里加 `auth_basic "Kelivo WebUI"; auth_basic_user_file .../kelivo_web.htpasswd;`（`/.well-known/` 留给证书验证，不要继承认证）。
>
> 数据目录 `data/` 含明文密钥与备份，建议权限收紧为 `chmod 700 data && chmod 600 data/*.json data/kelivo-source.zip data/server.env`。

## 功能

**对话**
- 流式回复（SSE），同时支持 OpenAI 兼容、Anthropic、Google Gemini 三种 API；全部由本地服务代理，没有 CORS 问题
- 「深度思考」卡片展示 `reasoning_content` / Claude thinking / Gemini thoughts：模型思考时自动展开，正文区最多显示 8 行、超出后内部滚动并自动跟随最新内容；思考结束开始输出回答后自动收起，完成后的消息默认折叠，点击标题可随时手动展开 / 折叠
- Markdown 渲染（GFM 常用语法全覆盖）：标题（含 Setext）、列表 / 任务列表、嵌套引用、GitHub Alerts、表格对齐、链接 / 引用式链接 / 自动链接、图片（加载失败有占位提示）、分隔线、`~~删除线~~`、`==高亮==`、转义字符与实体、安全内联 HTML（`<kbd>` `<sup>` `<sub>` `<mark>` `<br>`）、`<details>` 折叠块、行内代码与带语法高亮的代码块（支持嵌套围栏）
- 数学公式：行内 `$…$` 与块级 `$$…$$` / `\[…\]` 用本地内置的 KaTeX（`public/katex`，MIT 协议，无需联网）渲染
- 消息操作：复制、编辑并重新发送、重新生成、删除、朗读（浏览器语音合成）
- 生成中途可停止，已输出的内容会保留
- **Token 与上下文统计**：
  - 输入栏右侧的「上下文」用量环显示当前占用百分比（≥80% 变黄、≥95% 变红），点开是上下文窗口浮层：显示「已用 X / 窗口 (Z%)」、分布条与图例，逐项列出 **系统提示词、工具（时间信息）、记忆（用户画像 / 长期记忆）、用户消息、助手回复、预设消息、草稿、剩余空间** 的 token 数与占比；同时显示模型、窗口来源、上次实际输入与缓存命中、上次回复用量，以及因「上下文消息数量」限制被忽略的较早消息条数
  - 估算按字符数（中文约 1.6 字/token，英文约 4 字符/token）；每次回复拿到提供商返回的 `prompt_tokens` 后会自动校准总量，分项按比例重算；草稿实时计入估算
  - 每条助手回复底部显示 `↑ 输入 ↓ 输出` 用量按钮（无 usage 时显示 `≈ 估算`），点开是 Token 用量详情：合计、输入（缓存命中 / 缓存写入 / 未缓存）、输出（思考 / 回答）、首响应 / 首输出 / 总耗时 / 速度，以及当前话题累计（合计、输入、输出、缓存命中率、回复条数）；OpenAI 兼容、Anthropic、Gemini 三种协议的缓存与思考 token 都会归一化
  - 上下文窗口按模型名推断（DeepSeek / GPT / Claude / Gemini / Kimi / Qwen / GLM 等），可在浮层里「设置上下文窗口…」为当前模型指定或恢复默认（保存在该提供商的 `modelContextWindows` 中）
  - 偏好设置里可关闭「显示 Token 和上下文统计」，或关闭详情里的「话题累计 Token」
- 多话题：每个助手拥有独立的话题空间（提示词、模型、权限互不影响），话题列表只显示当前助手的话题；自动生成标题、置顶、重命名、删除、全文搜索、记住上次打开的话题
- 模型切换浮层，每个话题可以单独指定模型
- **模型与对话** 里可设置系统提示词、温度和默认模型

**AI 品牌图标（Lobe Icons）**
- 使用 [Lobe Icons](https://icons.lobehub.com/) 官方静态 SVG 包 `@lobehub/icons-static-svg`（MIT）：`tools/sync-lobe-icons.mjs`（`npm run icons:sync`）筛选常用品牌并内置为 `public/icons/lobehub/` 下的本地静态资源，运行时不依赖外网 CDN，离线 / 局域网均可用
- 解析顺序与 `@lobehub/icons` 的 `ModelIcon` / `ProviderIcon` 关键字表对齐（模型名优先、提供商兜底，匹配 Base URL、名称与模型 ID）：输入栏模型胶囊、模型选择浮层（提供商分组与每个模型）、设置里的提供商卡片、助手详情的聊天模型、助手消息头、上下文浮层、Token 用量弹层、压缩对话框的压缩模型行都会显示对应品牌标识；识别不到的品牌保留原来的首字母圆形徽标
- 彩色品牌标（DeepSeek、Claude、Gemini、Qwen、Kimi、豆包、智谱、百炼、SiliconFlow 等）直接显示原色 SVG；只有单色标的品牌（OpenAI、Anthropic、Grok、Ollama、LM Studio 等）用 CSS `mask` 跟随 `currentColor`，浅色 / 深色主题都清晰
- 新增品牌：在 `tools/sync-lobe-icons.mjs` 的 `SLUGS` 列表里加上对应 slug，本地 `npm install` 后运行 `npm run icons:sync` 即可（`public/lobe-icons-manifest.js` 会同步更新）

**访问密码（登录保护）**
- 打开 WebUI 后进入「设置 → 访问密码」，设置一个密码并「开启登录保护」后，任何设备打开本 WebUI 都会先看到密码输入页，输入正确密码后才加载对话数据
- **输一次密码永久可用**：登录成功后服务端下发 `HttpOnly`、`SameSite=Lax` 的 Cookie（10 年有效期），同一台设备以后打开无需再次输入，服务重启后也继续有效；换设备 / 换浏览器（例如电脑和平板）各自需要输入一次密码
- 密码在服务端用 `scrypt` 加盐哈希保存在 `data/auth.json`，不保存明文；登录 Cookie 是用随机密钥签名的 HMAC 令牌，修改密码会轮换密钥，因此其它设备的旧 Cookie 自动失效、需要重新输入新密码（当前设备会同步拿到新 Cookie，无需重新登录）
- 支持修改密码、「关闭登录保护」、「退出当前设备」；忘记密码时可在服务器删除 `data/auth.json` 后重启即可恢复无密码状态
- 也可用环境变量 `KELIVO_PASSWORD=你的密码` 指定访问密码（优先级高于网页内设置，设置后网页中不可修改）；云端版（Workers / EdgeOne）仅支持通过该环境变量开启
- 开启后除登录接口外的所有 `/api/*` 都会校验 Cookie（未登录返回 `401`），`/api/health` 与静态页面仍放行以便健康检查和加载登录页；这是**单用户共享密码**，不是多用户账号系统

**网页搜索（Web Search / Web Fetch）**
- 这两个工具统一列在「设置 → 网页搜索」里管理，不放入助手的「本地工具」列表；每个工具（Web Search、Web Fetch）各有一个总开关，并可分别选择执行方式：**本地**或**云端处理**
- **Web Search · 本地搜索**：WebUI 服务端调用搜索 API，把结果以 function calling（`search_web`）交给模型，要求模型用 `[cite:id]` 标注来源
  - 已接入 **Brave Search API**（`api.search.brave.com/res/v1/web/search`，使用 Brave API Key）与 **DeepSeek 官方 Search API**（`api.deepseek.com/v1/tools/search`，使用 DeepSeek API Key；留空时自动尝试供应商列表里的 DeepSeek 供应商密钥）
  - 可选每次返回的结果条数（1–20，默认 10）；设置页内置「测试本地搜索」，可直接试搜并查看结果或错误详情
- **Web Fetch · 本地抓取**：工具名、schema、返回文本与错误格式对齐原版 APP 的 `@kelivo/fetch`（`kelivo_fetch`）：
  - 参数 `url`（必须是带 `http://` / `https://` 的完整地址）、`method`（`GET` / `POST`）、`headers`、`body`（字符串或 JSON 值，仅 POST；UTF-8，缺省 `Content-Type: application/json; charset=utf-8`）、`max_length`（默认 5,000，范围 1–20,000）、`start_index`（仅 GET 可续读）、`raw`（返回原始源码）
  - 返回的是纯文本而不是 JSON 包装：HTML 会移除脚本 / 样式 / 导航 / 页脚并优先取 `main` / `article` / `[role=main]` 转成压缩 Markdown；JSON 响应会规范化；超长时返回原版格式的 `[Content truncated: showing characters … Call kelivo_fetch with start_index=… to continue.]`（POST 则提示提高 `max_length`，不能续读）
  - 非 2xx 响应按原版返回 `HTTP <status>` 加响应正文（同样受 `max_length` 限制），参数错误文本也与原版一致；不支持登录 / 付费墙页面
- **云端处理**：请求里附带供应商原生的搜索 / 抓取工具，由模型在云端直接完成——
  - Gemini：`google_search`（搜索）、`url_context`（抓取）
  - Claude（仅 Anthropic 官方接口 `api.anthropic.com`；兼容中转会提示不支持）：`web_search_20250305`、`web_fetch_20250910` 服务端工具
  - OpenRouter：`openrouter:web_search`、`openrouter:web_fetch`；通义千问 DashScope：`enable_search`；智谱、Vercel、MiMo：内置 `web_search`
  - **DeepSeek**：声明 DeepSeek 官方服务端工具 `deepseek_web_search`（搜索）与 `deepseek_read_url`（阅读消息中的链接），由 DeepSeek 服务端完成搜索、抓取和引用；**WebUI 不实际发起搜索请求**。官方 API 以及上游为 DeepSeek 官方 API 的中转站都可用（Base URL / 名称 / ID 含 deepseek，或当前模型名含 `deepseek` 即会识别，例如通过 New API 使用 `deepseek-v4.1-flash`）。流式返回的 `server_tool_event` 会显示为「联网搜索 / 打开网页 / 页内查找 / 阅读链接」工具卡片并列出 `sources` 来源；最终 `annotations` 会渲染为正文内可点击的编号引用角标；`server_tool_calls` 随消息保存并在下一轮原样回传（保留 `deepseek_read_url` 的 `signature`）。受 DeepSeek 官方限制，声明这些服务端工具时不能同时携带记忆工具、`view_image` 或其它函数工具（会给出明确报错提示）；此时请改用本地搜索或关闭该助手的记忆工具 / 图片回读
  - 其它普通 OpenAI 兼容中转 / 模型不支持云端模式，选中时会给出明确提示并建议改用本地模式
- 工具调用支持三种协议（OpenAI 兼容流式 / 非流式 tool_calls 多轮循环、Anthropic `tool_use` + `tool_result`、Gemini `functionCall` + `functionResponse`，并保留 thoughtSignature）；最多 8 轮；`search_web`、`kelivo_fetch` 与原版记忆工具共用同一工具循环
- 回复中会显示工具活动卡片（「网页搜索 · 关键词 · N 条结果」「网页抓取 · 地址 · 字符数」「联网搜索 / 打开网页 / 页内查找 / 阅读链接」「记忆读取 / 记忆搜索 / 记忆更新 / 记忆修改 / 记忆归档 / 用户画像 / 历史对话搜索」），可展开查看来源列表、抓取卡片带原文链接；`[cite:id]` 或 DeepSeek `annotations` 会渲染为可点击的编号来源角标；工具记录（含 DeepSeek `server_tool_calls` 与引用）随消息保存在本地，刷新后仍可查看；多轮请求的 Token 用量会累计汇总
- 修改设置后立即作用于下一次回复；本地 / 云端模式会体现在上下文的「工具」分项估算中

**图片输入（视觉模型）**
- 输入框新增图片按钮（也可以直接粘贴剪贴板里的图片，或把图片拖进输入框区域），一次最多 8 张 PNG / JPEG / WebP / GIF
- 大于 2048px 或超过 2.5 MB 的图片会自动用 Canvas 压缩为 JPEG（最长边 2048、逐级降低画质），保证单张上传不触碰云端 6 MB 请求体上限；小图与 GIF 原样发送
- 图片上传后保存在本地 `data/uploads/`（云端版存到平台存储：Cloudflare KV 的 `img:<id>` / EdgeOne Blob 的 `img/<id>`），消息里只记录 `{ id, mime, name, width, height, size }` 元数据；后续轮次由服务端按 id 重新读取并内联为 base64，前端无需重复上传
- 按协议转换为各自的多模态格式：OpenAI 兼容 `content: [{type:'text'}, {type:'image_url', image_url:{url:'data:...'}}]`；Anthropic `{type:'image', source:{type:'base64', media_type, data}}` + 文本块；Gemini `inlineData: { mimeType, data }` + 文本 part；纯文字消息保持原来的字符串格式不变
- 聊天里显示图片缩略图（点击查看大图，Esc 关闭），刷新后仍可查看；纯图片消息可不带文字发送；上下文用量估算会计入图片的粗略 token（面积 / 750，单张 120–1600）
- 需要模型本身支持视觉（多模态）：现在 DeepSeek、OpenAI、Claude、Gemini 等都有支持看图（或可切换为支持视觉推理）的模型 / 接口，请按所选模型是否接受图片来判断；若模型不支持，由上游返回报错提示（Web Search / Web Fetch 的工具循环同样会携带历史图片）
- **图片会写入 Kelivo ZIP 备份**：导出时图片以原版 Kelivo 的格式保存为 `upload/kw-<图片id>` 文件，并在数据库中写入 `image` 消息分段、`asset_rows` 与 `message_asset_rows`（同时收录进 `manifest.json` 的 `entries`，`scope.files` / `includeFiles` 置为 `true`），原版 Kelivo 可以正常恢复带图消息；导入含图片的 Kelivo ZIP 时，`upload/` 里的图片会自动还原到本地 `data/uploads/` 并挂回对应消息（纯图片消息不再显示占位文本）；无原版归档时的投影导出同样会打包 WebUI 发送的图片
- 合并导出会保留原版归档里已有的图片与附件，只把 WebUI 新增消息中的图片以新文件追加；图片字节缺失的旧消息回退为 `[图片]` 占位文本。云端版仍不支持 ZIP 备份（见云端说明）

- 上下文用量估算会计入实际发送的图片（被自动收起或排除的图片不计入）；开启「允许模型回读历史图片」后，模型可通过 `view_image` 按需回看当前对话中的任意历史图片

**上下文压缩与图片上下文（与原版 APP 对齐）**
- 顶栏右侧「…」对话菜单提供：**本对话自动压缩**开关、**立即压缩**、**压缩与清空记录**、**图片上下文**、**清空上下文（N 条消息）**
- **自定义压缩**对话框与 APP 的布局与选项对齐：
  - 压缩范围：保留最近原文（可调保留最近用户轮数）/ 全部历史 / 较早历史 / 较近历史；对话框实时显示「压缩 N 条消息」
  - 压缩方式：文本摘要 / OpenAI 原生压缩（见下方差异说明）；摘要模板（内置通用 / 代码 / 写作 / 研究 / 角色扮演，可自定义）；压缩模型（可选任意提供商 / 模型）；在新对话中继续
  - 压缩重点（可选）、原文与附件（附件文字与工具结果、保留我的原话）、背景与工具（参考系统提示、世界书与记忆、包含指令注入、已读工具结果转为引用、用摘要匹配世界书关键词）
  - 「本地预览」不调用模型，直接展示完整提示词与预计压缩条数；「开始压缩」调用所选模型生成摘要（长内容自动按 24,000 字符分块、携带上一段摘要逐步合并）
  - 压缩后原消息仍保留在聊天记录中，但不再发送给模型；系统提示词中注入 `[Earlier conversation summary]` 摘要块，聊天中在压缩与未压缩消息之间显示分界分隔线（标注已压缩条数，以下继续正常发送）和压缩标记，上下文浮层显示折叠条数与摘要 tokens，支持折叠/撤销
  - 重新生成 / 编辑消息 / 删除消息时，压缩与清空状态同步回退：压缩边界之后的消息被删除时对应压缩记录撤销，摘要自动回退到更早的压缩记录（没有则恢复原始消息直发）；编辑已压缩消息会撤销覆盖它的过期摘要；单独删除边界消息时自动改挂到最后一条仍在的已压缩消息
  - 「在新对话中继续」会创建新话题，沿用压缩摘要并复制未压缩的保留消息；「压缩与清空记录」可查看/撤销每条压缩或清空记录（撤销后对应消息恢复发送），也可清空全部记录
- **自动压缩**：开启「本对话自动压缩」后，每次发送前若估算上下文占用达到触发比例（默认 0.8），会按「保留最近原文」策略自动摘要更早内容并提示；设置保存在该话题的 `compression` 字段
- **摘要模板**：模板管理支持搜索、导入 JSON（上传图标）、新建、更多菜单（编辑模板 / 复制并修改 / 设为全局默认 / 导出 JSON / 复制 JSON）；模板编辑器支持名称、输出语言（跟随对话 / 简体中文 / English）、摘要提示词（变量 `{content}` `{previous_summary}` `{background}` `{focus}` `{target_tokens}` `{locale}`，提示词未包含历史内容时会自动附上）与「预览发送内容 · 不调用模型」；自定义模板保存在 `settings.summaryTemplates`
- **图片上下文**：管理本轮使用的图片，原图仍保留在聊天中——
  - 「自动管理历史图片」默认开启：超过保留张数（6 张）或图片预算（8 MiB）时，按「固定优先 → 新的优先」收起旧图；被收起的图片在消息中变成 `[图片 img_xxx 未随本轮发送…]` 占位文本
  - 「允许模型回读历史图片」开启后注册原版同名工具 `view_image`（参数 `image_id` / `path`，只允许读取本对话中的图片 id），模型可随时重新查看历史图片；工具结果按三家协议附带图片内容（OpenAI 额外图片 user 消息、Anthropic `tool_result` 图片块、Gemini `inlineData`）
  - 「本轮发送 X / Y 张」实时显示可发送数量；每一张图片可**排除**本轮发送、**固定**以优先保留，或**再次添加到输入框**
- 上下文压缩与图片上下文数据保存在 WebUI 话题对象（`contextOps` / `compression` / `imageContext`）中；云端版无需额外接口即可使用（压缩模型调用复用 `/api/chat` 非流式请求）

**外观与设置**
- 浅色 / 深色 / 跟随系统，配色取自 Kelivo 默认的 Material 3 主题
- 桌面布局：64px 导航栏 + 300px 侧边栏 + 聊天区（侧边栏可收起）
- 响应式：平板 / 手机上侧边栏变成抽屉
- 空状态带建议卡片，未配置提供商时有引导提示
- 设置弹窗采用 Kelivo 风格：桌面端是左侧「搜索设置」+ 分类列表（偏好设置、供应商、助手、默认模型、网页搜索、MCP、工作区、技能、快捷短语、指令注入、世界书、记忆、语音服务、网络代理、数据备份、关于）+ 右侧内容
- **手机宽度（≤720px）下的设置**与原版 App 一致，是整屏分组列表：顶部返回箭头 + 「设置」、圆角搜索框、按「通用设置 / 模型与服务 / 数据设置 / 关于」分组的白色圆角卡片（图标 + 名称 + 右侧箭头，「颜色模式」一行显示当前值并可点开底部弹层切换跟随系统 / 浅色 / 深色）；点任意一行进入全屏子页（顶部返回 + 标题），右下设置入口在欢迎页或顶栏齿轮

**助手（Assistant）**
- 设置 → 助手：助手列表（头像、名称、系统提示词预览、复制、删除），点右上角 `+` 新建
- 助手详情复刻 Kelivo 的十个分页，左侧切换、右侧卡片式设置：
  - **基础设置**：名称、温度 / Top-p / 上下文消息数量 / 最大 Token 数（各自带独立开关与滑块）、使用助手头像、使用助手名字、流式输出、聊天模型、聊天背景
  - **提示词**：系统提示词（支持 `{date}` `{time}` `{cur_datetime}` `{model_id}` `{model_name}` `{locale}` `{timezone}` `{nickname}` `{assistant_name}` 变量，可从文件导入）、独立对话系统提示 / 指令注入开关、追加当前时间（含 ISO 8601 选项）、聊天内容模板（`{{ message }}` 等变量与预览）、预设对话信息
  - **记忆**：使用长期记忆 / 允许回忆过去对话开关、记忆列表（添加、编辑、删除、去重整理）；开启长期记忆后，记忆会随系统提示词发送
  - **本地工具**：图像生成、浏览器控制、时间信息、剪切板、文字转语音、询问用户、计算器、应用控制；其中「时间信息」会实际把当前时间注入系统提示词
  - **快捷短语**：按助手维护常用短语列表
  - **自定义请求**：自定义请求头（`Name: Value` 每行一个，合并进请求头）与自定义请求体（JSON，合并进请求体，仅 OpenAI 兼容接口）
  - **正则替换**：按 JavaScript 正则规则在渲染前处理助手回复
  - 技能 / MCP / 委派分页暂为占位说明
- **切换助手（位于话题栏）**：侧边栏话题列表上方是当前助手卡片（头像、名称、话题数量），点开即可在弹出菜单里切换助手，菜单显示每个助手的话题数与提示词预览，当前项带勾选；底部还有「管理助手…」「新建助手」入口
  - 与原版一致，切换助手会同时切换整个话题空间：话题列表只列出该助手的话题，并自动打开它上次打开的话题（没有则打开最近的话题）；各助手分别记住上次停留的话题
  - 新建话题自动归属于当前助手；助手配有自己的聊天模型时，模型胶囊与顶栏副标题会同步显示；话题的回复使用该助手的系统提示词与参数
  - 当前助手与打开的话题会保存下来，刷新或重启后保持；顶栏副标题显示「助手名 · 模型名（供应商）」
- 也可在设置 → 助手详情右上角「设为当前助手」切换到该助手的话题空间；删除助手时它的话题会并入默认助手
- 助手的模型参数、系统提示词、模板、预设消息、时间追加、正则规则都会实际用于发送请求；用量、上下文条数、流式开关同样生效

**记忆（长期记忆）**
- 设置 → 记忆：复刻原版 Kelivo 的记忆设置页，包含「记忆模式（使用旧版记忆）」「记忆模型（处理模型 / 启用思考）」「记忆注入（每类注入条数 1–100）」「提示词语言（自动 / 中文 / English）」「提示词模板（记忆规则、Gatekeeper、Extract、Smart Add、Profile Distiller、旧版记忆迁移，支持编辑 / 恢复默认）」「全部记忆（记忆列表、用户画像、旧版记忆、流程追踪、记忆说明）」
- **全部记忆**：搜索、按范围（全部 / 仅全局 / 助手）、类型（身份 / 工作流 / 语气 / 指令）、状态（活跃 / 已归档）筛选；多选后批量归档 / 恢复 / 删除；「添加记忆」可新建，编辑 / 删除单条
- **新建 / 编辑记忆**：内容、类型、范围（全局 / 仅本助手）；选择「仅本助手」时可指定所属助手
- **用户画像**：希望怎么称呼我、性别、代词、偏好语言、时区、职业、所在地七个内置字段，以及可添加 / 编辑 / 清除的自定义字段
- 记忆注入：在助手「记忆」分页开启「使用长期记忆」后，注入原版 APP 的记忆规则（`## 长期记忆`），再把生效的全局记忆与该助手范围内的记忆、以及用户画像整理成 `<user_profile>` / `<user_memory>` 区块附在系统提示词中，并受「每类注入条数」限制；会话级记忆只在创建它的会话里注入；开启「使用旧版记忆」时使用助手的旧版记忆列表与原版旧版记忆规则
- **原生记忆工具（与原版 APP 同名同协议）**：开启长期记忆后注册 `memory_read`、`memory_search_profile`、`memory_update`、`memory_edit`、`memory_delete`、`update_user_profile`；开启「允许回忆过去对话」额外注册 `chat_search`；使用旧版记忆模式时注册 `create_memory`、`edit_memory`、`delete_memory`
  - 工具描述与参数 schema 逐项对齐原版；`memory_update` 按助手的「记忆写入范围」决定全局 / 本助手 / 会话内，只有策略为「模型自选」时才暴露 `scope` 参数
  - 返回 JSON 与原版一致：`memory_read` 的分页字段与条目摘要、`memory_search_profile` 的 `matched` / `related`、`memory_update` 的 `NEW / MERGE / CONFLICT / SKIP`（含 `archivedId`）、`memory_edit` 的 `EDIT`、`memory_delete` 的软归档 `ARCHIVE`、`update_user_profile` 的 `PROFILE_UPDATE`（`updated / cleared / rejected`）、`chat_search` 的 `results`（会话 id / 标题 / 摘要 / 角色 / 日期 / 片段）；错误统一为 `{type:"tool_error",error,message,tool,instruction?}`
  - `memory_update` 会像原版一样调用「记忆处理模型」执行 Smart Add 去重合并（`NEW / MERGE / CONFLICT / SKIP`）；未配置处理模型或模型返回异常时退化为精确重复 SKIP / 新增 NEW
  - 删除是软归档，可在记忆设置中恢复；关联记忆（`relatedIds`）互链、归档时清理反向引用、`memory_search_profile` 返回关联条目都与原版一致
  - 工具执行成功后会通过 SSE `memory_changed` 实时同步记忆列表、用户画像与旧版记忆；该事件不写入聊天消息正文
- 与原版一致，记忆属于具体助手或全局范围；原版备份中的记忆与用户画像可完整导入，导出备份时也会一并写入（包含 `conversationId`）

**与原版 APP 的工具同步范围与差异**
- 已对齐（同一套工具名 / 参数 / 返回 / 使用说明）：`search_web`、`kelivo_fetch`、`memory_read`、`memory_search_profile`、`memory_update`、`memory_edit`、`memory_delete`、`update_user_profile`、`chat_search`，以及旧版模式下的 `create_memory` / `edit_memory` / `delete_memory`；助手字段 `memoryWriteScope`、`allowPastConversationRecall` 会随原版备份导入 / 合并导出
- **不在同步范围**：原版的设备本地工具（时间 / 剪贴板 / 日历 / 位置 / 通知等）、工作区工具（`shell` / `read_file` / `write_file` / 编辑 / 目录 / glob / grep）、第三方 MCP 服务器、子代理工具、供应商云端原生搜索 / 抓取（由各供应商自己的协议定义，不是 APP 注册给模型的函数工具）；`view_image` 以「回读本对话历史图片」的形式单独接入（见「上下文压缩与图片上下文」）
- **已知差异**：
  1. `search_web` 的本地搜索服务由 WebUI 的 Brave / DeepSeek Search 配置驱动，原版 APP 可按设备选择更多搜索后端；工具名、参数与 `items[]` 结构一致，但结果来源和条数由 WebUI 设置决定（没有预合成 `answer` 时不输出该字段）
  2. `kelivo_fetch` 的本地实现是 Node 侧等价实现：参数校验、截断提示、错误格式与输出文本结构对齐原版，但 HTML→Markdown 转换器与原版 `html2md` 并非逐字节相同，复杂页面排版可能有细微差异；`fetch` 请求由 WebUI 服务端发出，受服务器网络与部署平台限制（云端平台可能限制内网 / 部分出网），且默认不再额外拦截本机 / 内网地址以保持原版行为，公网部署请自行加访问控制
  3. DeepSeek「云端处理」现在使用官方服务端工具 `deepseek_web_search` / `deepseek_read_url`（不是在客户端调用 `/v1/tools/search`），需要模型支持该能力（官方文档推荐 `deepseek-flash` 等 DeepSeek 模型）；它不能与记忆工具、`view_image` 等函数工具同时启用。原版 APP 的 DeepSeek 云端抓取走 `kelivo_fetch`；WebUI 仍保留「本地搜索 · DeepSeek Search API」方式（需要 DeepSeek 官方 API Key 直接调用 `api.deepseek.com/v1/tools/search`）
  4. 原版的对话临时模式（temporary conversation）与自动后台记忆整理 / Gatekeeper / Extract / Profile Distiller / 流程追踪尚未接入；WebUI 只实现了 `memory_update` 的 Smart Add 判定，不自动从对话中提取记忆
  5. 原版工作区 / 设备工具对应的助手开关在 WebUI 中仍只是占位设置
  6. **上下文压缩**：`自定义压缩` / 自动压缩 / 摘要模板 / 新对话继续 / 压缩记录均按原版交互实现，但「OpenAI 原生压缩」（`/responses/compact` 加密压缩）尚未接入——WebUI 的聊天走 Chat Completions 接口，无法消费加密压缩载荷，选择该项会提示改用「文本摘要」；「包含指令注入」「用摘要匹配世界书关键词」因 WebUI 未接入指令注入 / 世界书，仅保存开关；内置模板中「通用」提示词来自原版数据，代码 / 写作 / 研究 / 角色扮演为依据原版描述编写的等价提示词
  7. **图片上下文**：自动管理阈值（6 张 / 8 MiB）是 WebUI 设定的默认值（原版阈值未公开）；`view_image` 参数为 `image_id`（WebUI 上传 id，兼容包含 id 的 `path` 字符串，例如 `kelivo-file:///upload/kw-img_xxx.png`），只能访问当前对话中的图片，而不是原版工作区的任意文件路径；压缩与图片上下文状态不会写进原版 Kelivo ZIP 备份（导出时被压缩消息仍按原文保留）

**数据**
- 全部保存在本机 `data/store.json`（设置、供应商、助手、话题、记忆、用户画像）；启用访问密码后另有 `data/auth.json` 保存密码哈希与签名密钥（不含明文密码）
- **多设备 / 多标签页同步（本地版：生成占用锁 + 实时推送）**：每个标签页 / 设备有独立 `deviceId`。一方点击发送时先向 `POST /api/lock` 申请生成锁，成功后立即把用户消息与「生成中」占位消息写入 store 并流式生成；服务端通过 `GET /api/events`（SSE）把锁状态与 store 变更实时推给其它设备，所以另一方会**立刻看到消息与生成中的打字动画，同时发送按钮被锁住、无法抢发**，从源头避免同一条消息被顶掉。生成结束（或停止生成）后先保存最终回复，再调用 `POST /api/unlock` 释放锁，另一方随即解锁并可继续发送。锁带 10 分钟过期兜底，防止浏览器崩溃导致死锁；非持锁设备的 `/api/store` 写入会被拒绝（`423`）。`/api/store` 同时保留 `_rev` 乐观锁与前端三方合并作为兜底（以及云端 KV 部署的同步方式）。页面另有 4 秒（云端 15 秒）轮询与切回前台检查作为 SSE 断开时的补偿
- 无多用户账号、无遥测；可选的单用户访问密码（设置 → 访问密码，或环境变量 `KELIVO_PASSWORD`）用于防止他人直接打开 WebUI；除了你配置的模型提供商，不会访问任何外部服务
- 设置 → 数据备份：可导出与原版 Kelivo 相同格式的备份（ZIP：`manifest.json` + `settings.json` + `database/kelivo.db` + 聊天图片 `upload/`，记忆与用户画像也在其中），原版 Kelivo 可直接恢复；也可从本机文件恢复（支持原版 Kelivo `.zip` 与旧 JSON 备份，ZIP 中的聊天图片会还原到 `data/uploads/` 并重新挂回消息）
- **WebDAV 备份恢复**：在同一个页面填写服务器地址、用户名与密码后，可以「测试连接」「立即备份」（上传 `kelivo_backup_<时间>.zip`，原版 Kelivo 可直接恢复）、查看云端备份列表并一键恢复。备份通过服务端转发，不受浏览器 CORS 限制
  - 云端列表会同时识别本 WebUI 的 `.json` 旧备份和原版 Kelivo 客户端的 `.zip` 备份（文件名形如 `kelivo_backup_<时间>.zip`）
  - 原版 Kelivo 的 ZIP 备份可直接「恢复」导入：解析其中的 `database/kelivo.db`，把对话、消息（含深度思考内容）、供应商、助手、记忆条目与用户画像迁移到 WebUI；加密 `.kbackup` 备份会显示为不可恢复（需先在原版 Kelivo 中解密）
  - **导入原版 ZIP 后会在 `data/kelivo-source.zip` 保留原始归档，导出时以它为底做差异合并**（见 `kelivo-merge.mjs`）：只把 WebUI 里实际改过的供应商 / 助手 / 话题 / 消息 / 记忆 / 画像写回原版数据库与 `settings.json`，附件（`upload/`、`images/`、`skills/` 等）、tool_call / 图片 / 文件消息分段、message_prompt_rows、extension_entity_rows、技能 / MCP / 世界书等原版专属载荷逐字节保留，所以导出包大小与原版备份一致，且原版 Kelivo 能直接恢复
  - 没导入过原版 ZIP 时退回「投影导出」：按原版 schema v9 从零生成数据库（不含原版附件，但 WebUI 发送的聊天图片会一并写入 `upload/`、`image` 分段与 `asset_rows` / `message_asset_rows`）；两套导出都会写入原版校验器认可的字段类型与 `businessEntityRowIds`，仅 WebUI 自有的记忆偏好不会写进原版设置
  - 导入 Kelivo ZIP 与导出 Kelivo 备份都依赖 Node.js 22.5+ 内置的 `node:sqlite`；更旧的 Node 版本会给出明确提示
  - 恢复前会自动把当前数据存到 `data/auto-backups/before-restore-时间.json`（保留最近 10 份）
  - 若数据目录里存在 `data/webdav.json`（格式 `{"url":"…","username":"…","password":"…"}`），首次打开备份页会自动预填这份配置；也可以直接在界面里修改并保存
- 用 `KELIVO_DATA=/某个目录` 可以换数据目录
- 用 `PORT` / `HOST` 可以改监听地址（默认 `127.0.0.1:4173`）

> ⚠️ API 密钥以明文形式存在 `data/store.json` 里，只适合本机单人使用——不要把服务暴露到公网。

## 没有 API Key 也能试

项目自带一个极小的 OpenAI 兼容模拟上游：

```bash
node tools/mock-upstream.mjs          # → http://127.0.0.1:4999/v1
PORT=4180 KELIVO_DATA=./dev-data node server.mjs
```

在设置里添加一个 Base URL 为 `http://127.0.0.1:4999/v1`、密钥留空的提供商，点**获取模型**（`kelivo-demo`、`kelivo-demo-mini`）并保存，就能离线体验完整的流式链路（带思考过程和 Markdown）。

## 目录结构

```
kelivo-web/
├─ server.mjs              # 零依赖 HTTP 服务：静态文件、本地存储、聊天代理（SSE）、Kelivo 格式备份读写（也被云端适配复用）
├─ cloud/app.mjs           # 云端共用的 /api 处理器：复刻 server.mjs 的聊天/模型/搜索测试，存储层换成 KV/Blob
├─ cloud/cloudflare.mjs    # Cloudflare Workers 入口（KV 绑定 + Static Assets）
├─ cloud/edgeone.mjs       # EdgeOne 云函数共用封装（路由 handler + Blob 存储）
├─ cloud/edgeone-fetch.mjs # EdgeOne Node 运行时的 fetch 兼容层（基于 node:https，绕开平台出网代理占位符问题）
├─ cloud-functions/        # EdgeOne Makers 云函数目录（每个接口一个文件：api/chat.js、api/store.js、api/models.js、api/uploads.js、api/uploads/[id].js…，使用 Blob 存储）
├─ wrangler.jsonc          # Cloudflare Workers 配置（静态资源 public/、nodejs_compat、KELIVO_KV 自动预置）
├─ edgeone.json            # EdgeOne Makers 配置（静态目录 public/、Node 20 云函数、maxDuration 120 秒）
├─ kelivo-merge.mjs        # 以 data/kelivo-source.zip 为底的差异合并导出（保留附件与原版专属数据）
├─ web-tools.mjs           # Web Search / Web Fetch：Brave & DeepSeek 搜索、云端原生工具（含 DeepSeek 服务端工具）与三家协议工具注册
├─ kelivo-fetch.mjs        # 原版 @kelivo/fetch（kelivo_fetch）协议：参数校验、GET/POST、HTML→Markdown、截断与错误文本
├─ memory-tools.mjs        # 原版记忆工具：memory_read/search_profile/update/edit/delete、update_user_profile、chat_search 与旧版工具、Smart Add
├─ image-tools.mjs         # 原版 view_image 工具：按图片 id 回读本对话历史图片（限本对话 id，三家协议附带图片结果）
├─ kelivo-schema.sql       # 原版 Kelivo 数据库（schema v9）的建表/索引/触发器语句，导出 ZIP 时用于建库
├─ tools/mock-upstream.mjs # 用于离线测试的 OpenAI 兼容模拟上游
├─ tools/mock-webdav.mjs   # 用于离线测试的模拟 WebDAV 服务（PROPFIND/GET/PUT）
├─ tools/sync-lobe-icons.mjs # 从 @lobehub/icons-static-svg 同步筛选后的 AI 品牌图标与清单
├─ public/
│  ├─ index.html           # 应用外壳
│  ├─ styles.css           # 设计变量（浅色/深色）+ 全部界面样式
│  ├─ icons.js             # 内联 SVG 图标集 + Kelivo 三环 Logo
│  ├─ brand-icons.js       # AI 品牌图标解析（模型 / 提供商 → Lobe 图标）与渲染
│  ├─ lobe-icons-manifest.js # 自动生成的已内置品牌清单（slug 与彩色变体）
│  ├─ icons/lobehub/       # 内置的 Lobe 品牌 SVG（彩色 -color.svg + 单色 .svg）
│  ├─ markdown.js          # Markdown 渲染器 + 代码高亮 + 数学公式接入
│  ├─ memory-prompts.js    # 原版中文默认记忆提示词模板
│  ├─ katex/               # 本地内置的 KaTeX（CSS/JS/字体，约 600 KB）
│  └─ app.js               # 状态、渲染、流式对话、设置、记忆、持久化
└─ data/store.json         # 运行时生成（设置 / 提供商 / 助手 / 话题 / 记忆 / 画像），已在 .gitignore 中忽略
```

### HTTP 接口

| 接口 | 方法 | 用途 |
| --- | --- | --- |
| `/api/auth/status` | GET | 查询是否启用访问密码以及当前设备是否已登录：`{ enabled, authenticated, source }`（`source`: `none` / `settings` / `env`） |
| `/api/auth/login` | POST | 校验访问密码（`{ password }`），成功后下发 10 年有效的 `HttpOnly` Cookie `kelivo_auth` |
| `/api/auth/set-password` | POST | 设置 / 修改 / 关闭访问密码（`{ newPassword }`，空字符串表示关闭；本地版需已登录，首次未设密码时可直接设置；修改会轮换签名密钥并重新下发当前设备 Cookie）；环境变量模式下返回 403 |
| `/api/auth/logout` | POST | 清除当前设备的登录 Cookie |
| `/api/store` | GET / PUT | 读取 / 保存本地数据（设置、提供商、助手、话题、记忆、用户画像）；PUT 可带 `_rev` 做乐观锁，版本过期返回 `409` + 最新 `store` / `_rev`；本地版有设备持有生成锁时，非持锁设备写入返回 `423` |
| `/api/events` | GET | SSE 实时推送通道（`lock` 锁状态变更、`store` 数据变更、`ping` 心跳），供多设备即时同步 |
| `/api/lock` | POST | 申请生成占用锁（传 `deviceId`、`convId`）；已被其它设备占用返回 `423` + 当前 `lock` |
| `/api/unlock` | POST | 释放生成占用锁（传 `deviceId`） |
| `/api/locks` | GET | 查询当前生成占用锁 |
| `/api/models` | POST | 按提供商配置拉取模型列表 |
| `/api/websearch/test` | POST | 用当前本地搜索配置（Brave / DeepSeek）执行一次测试搜索 |
| `/api/uploads` | POST | 上传聊天图片（PNG / JPEG / WebP / GIF，单张 ≤ 5 MB），返回 `{ ok, image: { id, mime, name, width, height, size } }` |
| `/api/uploads/:id` | GET | 读取已上传的聊天图片（`message.images[].id` 引用；本地读 `data/uploads/`，云端读 KV / Blob） |
| `/api/chat` | POST | 流式聊天补全（统一 SSE：`delta`、`reasoning`、`usage`、`tool_start`、`tool_end`、`memory_changed`、`error`、`done`）；启用 Web Search / Web Fetch / 记忆工具 / view_image 时自动处理 function calling 工具循环 |
| `/api/backup/export-kelivo` | POST | 按原版 Kelivo 备份格式（ZIP，含 `database/kelivo.db`、聊天图片 `upload/`、`image` 消息分段与 `asset_rows`）导出当前数据 |
| `/api/backup/import-kelivo` | POST | 上传原版 Kelivo ZIP 备份并转换为本地数据（含记忆、用户画像与聊天图片），同时保留原始 ZIP 供合并导出 |
| `/api/backup/drop-source` | POST | 丢弃 `kelivo-source.zip`（从旧 JSON 备份恢复时调用，之后导出退回投影导出） |
| `/api/webdav/test` | POST | 测试 WebDAV 目录是否可访问 |
| `/api/webdav/list` | POST | 列出 WebDAV 目录下的备份（`PROPFIND Depth: 1`） |
| `/api/webdav/backup` | POST | 上传当前数据到 WebDAV（`PUT kelivo_backup_<时间>.zip`，Kelivo 格式） |
| `/api/webdav/restore` | POST | 下载指定备份并覆盖本地数据（先写本地安全备份） |
| `/api/health` | GET | 健康检查 |

## 已知限制

- 已支持给模型发图片（多模态视觉输入，见上面「图片输入」）；没有 PDF / 其它文件附件、MCP、工作区/终端（数学公式由 KaTeX 渲染，但 Mermaid 图表仍按代码块显示）；函数工具已实现 Web Search / Web Fetch 与原版记忆工具组，多轮工具调用的中间结果不写回话题历史（只保留最终回复与工具卡片）
- 助手的「本地工具」里只有「时间信息」实际生效（注入当前时间，不是原版的 `get_time_info` 函数工具）；其余设备类开关、`独立对话指令注入` 等会被保存但暂未实现对应能力；`允许回忆过去对话` 已通过 `chat_search` 实际生效
- 记忆：WebUI 不运行原版的后台自动整理流程（Gatekeeper / Extract / Profile Distiller 只是可编辑的提示词模板，不会自动调用模型生成记忆），也不支持流程追踪记录；`memory_update` 的 Smart Add 会调用已配置的处理模型；新建、编辑、导入导出、用户画像、记忆注入与原生记忆工具均已实现
- 设置中的 MCP、工作区、技能、快捷短语（全局）、指令注入、世界书、语音服务、网络代理为占位页；助手的技能 / MCP / 委派分页同样暂未接入
- **本地版**多设备同步采用「生成占用锁 + SSE 实时推送」：同一时刻只允许一台设备生成，另一方实时看到消息与生成中状态且无法抢发；**云端版**（Workers / EdgeOne，KV / Blob 无 SSE 与内存锁）仍为最终一致，靠 `_rev` 乐观锁与前端三方合并，冲突按「本地优先」，同一字段被两台设备同时改成不同值时保留本地那次；云端存储没有原子 CAS，并发极高时仍需自行避免同时编辑同一话题
- 历史记录保存方式为整份快照写入（本地版有生成锁仲裁，云端带 `_rev` 乐观锁与前端三方合并）；请在同步完成前不要两台设备同时删除/重命名同一个话题
- WebDAV 凭据和 API 密钥一样明文保存在本机 `data/store.json` / `data/webdav.json` 中，请勿把服务暴露到公网；备份文件（Kelivo 格式 ZIP 与旧 JSON）同样包含这些设置与密钥，请放在可信的目录

## 协议

本仓库的 WebUI 代码按现状提供，供个人使用。Kelivo 本身采用 AGPL-3.0 协议；本项目仅借鉴其设计与产品思路。
