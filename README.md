# Personal KB — 本地优先 AI 个人知识库

双端（PC + 手机 PWA）个人知识库系统，支持多平台链接采集（博客 / 知乎 / X / 小红书 / 微信公众号）、本地文本与文档上传（Markdown / TXT / HTML / PDF / DOCX），通过可配置大模型 Provider 自动提炼摘要、生成统一格式 Markdown 文档并进行受控标签整理。

## 核心架构特性

- **Local-First（文件优先）**：所有文档以统一 `Markdown + YAML Frontmatter` 存放在 `vault/docs/`，图片与原件本地化至 `vault/assets/`；SQLite（WAL + FTS5 中文预分词）作为高速可重建索引。
- **异步状态机 + SSE 实时进度**：`QUEUED -> NORMALIZED -> FETCHING -> ASSET_LOCALIZING -> AI_ENRICHING -> INDEXING -> READY`，支持断点重试与换模型重解析（严格保留个人批注区）。
- **多平台采集兜底**：
  - 自动从小红书 / 知乎 / X 分享文案提取链接、跟踪短链 302 还原并清洗追踪参数（`utm_*`、`xsec_token` 等）。
  - 配套 Chrome 剪藏插件（`apps/extension`），直接读取浏览器已登录 DOM 回传后端，绕过反爬与登录墙。
  - 自动下载外链图片并伪造合规 Referer 防止防盗链失效。
- **模块化大模型路由**：支持 `openai-compatible`（OpenAI / DeepSeek / OpenRouter / 硅基流动等）、`gemini`、`anthropic`、`ollama`，支持在线拉取模型列表及按任务分派（摘要模型 / 打标模型 / 视觉模型）。
- **受控标签治理**：内置固定大类 + Top 100 已有标签上下文注入，支持同义词归一化与标签合并。
- **双端体验与开放接口**：PC 三栏阅读器 + 手机单栏 PWA（支持 Android Share Target 与 iOS 快捷指令直传）+ 内置 MCP Server (`/mcp`)。

## 快速启动

```bash
# 1. 安装依赖
bun install

# 2. 构建前端静态资源
bun run build

# 3. 启动服务（默认监听 127.0.0.1:3860，同时托管 API、SSE、MCP 与 Web UI）
bun run start
```

开发模式热重载：
```bash
# 终端 1：启动后端 (127.0.0.1:3860)
bun run dev:server

# 终端 2：启动前端 (127.0.0.1:5173，已代理 API 至 3860)
bun run dev:web
```

## 环境变量（可选）

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `PORT` | `3860` | 后端监听端口 |
| `HOST` | `127.0.0.1` | 监听地址（局域网访问可设为 `0.0.0.0`） |
| `KB_ROOT` | `./` | `vault/` 与 `data/` 存放根目录 |
| `KB_API_TOKEN` | 空（本地免鉴权） | 开启后所有 API/剪藏/手机快捷指令需携带 `Authorization: Bearer <token>` |

## Chrome 剪藏插件安装

1. 打开 Chrome 扩展管理页 `chrome://extensions/`，开启“开发者模式”。
2. 点击“加载已解压的扩展程序”，选择 `apps/extension` 目录。
3. 在插件弹窗中配置后端地址（默认本地 3860 端口或 Tailscale Funnel HTTPS 地址）与可选 Token，即可在知乎、小红书、X、微信文章页一键剪藏。
