# personal-kb media-parser (Sidecar)

为 `personal-kb` 提供视频元数据、字幕抓取、无 GPU 友好的音频 ASR 转写以及抖音/小红书解析适配能力。默认通过 Docker Compose 可选 profile (`media`) 部署，仅在内网通信。

## 启动方式

```bash
docker compose --profile media up -d --build
```

## 无 GPU 场景的 ASR 选型（二选一）

### 方案 A：远程 OpenAI 兼容 ASR（推荐低配 CPU 服务器）

零本地算力消耗、镜像体积最小，支持硅基流动（`FunAudioLLM/SenseVoiceSmall`）、Groq（`whisper-large-v3-turbo`）、OpenAI（`whisper-1`）等兼容 `/v1/audio/transcriptions` 的服务：

```env
MEDIA_PARSER_URL=http://media-parser:8000
MEDIA_PARSER_TIMEOUT_MS=180000
ASR_ENGINE=openai
OPENAI_ASR_BASE_URL=https://api.siliconflow.cn/v1
OPENAI_ASR_API_KEY=sk-xxx
OPENAI_ASR_MODEL=FunAudioLLM/SenseVoiceSmall
```

### 方案 B：本地 CPU INT8（完全离线）

基于 `faster-whisper`（CTranslate2，无需 PyTorch）：

```env
MEDIA_PARSER_URL=http://media-parser:8000
MEDIA_PARSER_TIMEOUT_MS=300000
INSTALL_LOCAL_ASR=true
ASR_ENGINE=faster-whisper
WHISPER_MODEL=small   # 低配 CPU 可改 base
WHISPER_CPU_THREADS=0 # 0 表示自动
```

## 抖音 / 小红书解析适配（可选）

按需单独部署对应的开源 API 服务，然后把内网地址填进 `.env`：

- 抖音（兼容 `Evil0ctal/Douyin_TikTok_Download_API`）：`DOUYIN_API_URL=http://douyin-api:8000`
- 小红书（兼容 `JoeanAmier/XHS-Downloader` REST API 模式）：`XHS_API_URL=http://xhs-downloader:5556` 和可选 `XHS_API_TOKEN=...`
