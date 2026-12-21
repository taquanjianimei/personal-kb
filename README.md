# Personal KB — 本地优先 AI 个人知识库

双端（PC + 手机 PWA）个人知识库系统，支持多平台链接采集（博客 / 知乎 / X / 小红书 / 微信公众号）、本地文本与文档/截图上传（Markdown / TXT / HTML / PDF / DOCX / PNG / JPG / WebP），通过可配置大模型 Provider 自动提炼摘要、生成统一格式 Markdown 文档并进行受控标签整理。

## 核心架构特性

- **Local-First（文件优先）**：所有文档以统一 `Markdown + YAML Frontmatter` 存放在 `vault/docs/`，图片与原件本地化至 `vault/assets/`；SQLite（WAL + FTS5 中文预分词 + BM25 相关性排序）作为高速可重建索引。
- **异步有界队列 + SSE 实时进度**：`QUEUED -> NORMALIZED -> FETCHING -> ASSET_LOCALIZING -> AI_ENRICHING -> INDEXING -> READY`，支持并发限流、重启自动恢复、原文保底降级、断点重试与指定模型重解析（严格保留个人批注区）。
- **多平台采集与安全防护**：
  - 自动从小红书 / 知乎 / X 分享文案提取链接、跟踪短链 302 还原并清洗追踪参数（`utm_*`、`xsec_token` 等），内置 SSRF 内网阻断与流式响应体限长。
  - 配套 Chrome 剪藏插件（`apps/extension`），直接读取浏览器已登录 DOM 回传后端（支持选中区域优先剪藏与 X 长推串联），绕过反爬与登录墙。
  - 自动下载外链图片并伪造合规 Referer 防止防盗链失效；支持上传图片直接走多模态识图提取。
- **模块化大模型路由**：支持 `openai-compatible`（OpenAI / DeepSeek / OpenRouter / 硅基流动等）、`gemini`、`anthropic`、`ollama`，支持在线拉取模型列表、连通性测试、思考模型 `<think>` 输出兼容及按任务分派（摘要模型 / 打标模型 / 视觉模型）。
- **受控标签治理**：内置固定大类 + Top 100 已有标签上下文注入，支持同义词归一化与标签合并，并同步写回 Vault Frontmatter。
- **双端体验与开放接口**：PC 三栏阅读器（支持分页、标题/正文编辑、批注草稿保护、附件直链下载）+ 手机单栏 PWA（支持 Android Share Target、Service Worker 与 iOS 快捷指令直传）+ 内置 MCP Server (`/mcp`)。

## 快速启动（本地开发 / 运行）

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

## 线上容器部署（Docker + Caddy / FRP）

### 方式一：单机 Docker Compose（可选内置 Caddy 自动 HTTPS）

```bash
cp .env.example .env
# 编辑 .env，设置强随机 KB_API_TOKEN（openssl rand -hex 32）及可选 SITE_ADDRESS

# Linux 宿主机首次启动前请确保挂载目录归属容器 bun 用户 (UID 1000)
mkdir -p ./runtime-data && chown -R 1000:1000 ./runtime-data

# 仅启动应用（默认仅绑定 127.0.0.1:3860，供宿主机反代或 Tailscale Funnel 使用）
docker compose up -d --build

# 或启用内置 Caddy 自动 HTTPS 反代
docker compose --profile caddy up -d --build
```

### 方式二：零数据公网中转（FRP + Caddy）

参考 `deploy/frp/` 下的示例模板，将 `frps + Caddy` 部署在公网中转机，`frpc` 运行在家里主机仅转发 `127.0.0.1:3860`，所有文档与 API Key 均留在本地主机。

> **安全提醒**：公网部署务必开启 `KB_API_TOKEN`（浏览器端通过 `/api/auth/session` 换取派生 `HttpOnly SameSite=Lax` 会话 Cookie，含 CSRF 校验与登录限流，不在 `localStorage` 保存明文密钥）。由于大模型 Provider API Key 保存在 `data/kb.sqlite` 中，同步或备份知识库时请仅同步 `vault/` 目录，避免将 `data/kb.sqlite` 上传至公开网盘。

## 环境变量（可选）

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `PORT` | `3860` | 后端监听端口 |
| `HOST` | `127.0.0.1` | 监听地址（容器/局域网访问可设为 `0.0.0.0`） |
| `KB_ROOT` | `./` | `vault/` 与 `data/` 存放根目录 |
| `KB_API_TOKEN` | 空（本地免鉴权） | 开启后 API/剪藏/MCP/快捷指令需携带 `Authorization: Bearer <token>`，浏览器端自动弹出解锁框建立 HttpOnly 会话 |
| `KB_MAX_UPLOAD_BYTES` | `52428800` (50MB) | `/api/ingest/file` 单文件上传大小上限（字节） |

## 内置 MCP 工具（`POST /mcp`）

支持 Streamable HTTP JSON-RPC 协议，提供：`search_knowledge`、`get_document`、`list_tags`、`ingest_url`、`ingest_text`、`get_job_status`、`save_notes`。

## Chrome 剪藏插件安装

1. 打开 Chrome 扩展管理页 `chrome://extensions/`，开启“开发者模式”。
2. 点击“加载已解压的扩展程序”，选择 `apps/extension` 目录。
3. 在插件弹窗中配置后端地址（默认本地 `127.0.0.1:3860` 或公网 HTTPS 地址）与可选 Token，即可在知乎、小红书、X、微信文章页一键剪藏（支持优先剪藏选中文本与强制覆盖更新）。
