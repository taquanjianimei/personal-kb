import asyncio
import json
import os
import re
import subprocess
import tempfile
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional
from urllib.parse import parse_qs, urlparse

from fastapi import Depends, FastAPI, Header, HTTPException
import httpx
from pydantic import BaseModel, HttpUrl
import yt_dlp
from youtube_transcript_api import YouTubeTranscriptApi

app = FastAPI(title="personal-kb media-parser", version="0.2.0")

MEDIA_PARSER_TOKEN = os.getenv("MEDIA_PARSER_TOKEN", "").strip()
MAX_CONCURRENCY = max(1, int(os.getenv("MEDIA_PARSER_CONCURRENCY", "1")))
MAX_AUDIO_DURATION_SEC = max(60, int(os.getenv("MAX_AUDIO_DURATION_SEC", "3600")))
PREFERRED_SUB_LANGS = [
    lang.strip()
    for lang in os.getenv("PREFERRED_SUB_LANGS", "zh-Hans,zh-CN,zh-Hant,zh,en,ja").split(",")
    if lang.strip()
]

# ASR configuration (CPU-friendly defaults)
# ASR_ENGINE: "none" | "faster-whisper" | "openai"
ASR_ENGINE = os.getenv("ASR_ENGINE", "none").strip().lower()
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "small").strip()
WHISPER_CPU_THREADS = max(0, int(os.getenv("WHISPER_CPU_THREADS", "0")))
OPENAI_ASR_BASE_URL = os.getenv("OPENAI_ASR_BASE_URL", "https://api.openai.com/v1").strip().rstrip("/")
OPENAI_ASR_API_KEY = os.getenv("OPENAI_ASR_API_KEY", "").strip()
OPENAI_ASR_MODEL = os.getenv("OPENAI_ASR_MODEL", "whisper-1").strip()

# External platform API adapters (optional sidecars)
DOUYIN_API_URL = os.getenv("DOUYIN_API_URL", "").strip().rstrip("/")
XHS_API_URL = os.getenv("XHS_API_URL", "").strip().rstrip("/")
XHS_API_TOKEN = os.getenv("XHS_API_TOKEN", "").strip()

parse_semaphore = asyncio.Semaphore(MAX_CONCURRENCY)
_whisper_lock = threading.Lock()
_whisper_model = None


class ParseRequest(BaseModel):
    url: HttpUrl
    platform: Optional[str] = None


class ParseResponse(BaseModel):
    platform: str
    canonical_url: str
    title: str
    author: Optional[str] = None
    published_at: Optional[str] = None
    duration_sec: Optional[int] = None
    transcript_source: Optional[str] = None
    cover_url: Optional[str] = None
    description: Optional[str] = None
    transcript_markdown: Optional[str] = None


def verify_token(authorization: Optional[str] = Header(default=None)) -> None:
    if not MEDIA_PARSER_TOKEN:
        return
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing Bearer token")
    token = authorization[len("Bearer ") :].strip()
    if token != MEDIA_PARSER_TOKEN:
        raise HTTPException(status_code=403, detail="Invalid Bearer token")


def format_timestamp(seconds: float) -> str:
    total = max(0, int(seconds))
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    if h > 0:
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m:02d}:{s:02d}"


def extract_youtube_id(url: str) -> Optional[str]:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if host == "youtu.be":
        vid = parsed.path.strip("/").split("/")[0]
        return vid or None
    if "youtube.com" in host:
        if parsed.path == "/watch":
            return parse_qs(parsed.query).get("v", [None])[0]
        for prefix in ("/shorts/", "/embed/", "/live/"):
            if parsed.path.startswith(prefix):
                vid = parsed.path[len(prefix) :].split("/")[0]
                return vid or None
    return None


def parse_upload_date(raw: Optional[str]) -> Optional[str]:
    if not raw:
        return None
    raw_str = str(raw).strip()
    if re.fullmatch(r"\d{8}", raw_str):
        try:
            return datetime.strptime(raw_str, "%Y%m%d").replace(tzinfo=timezone.utc).isoformat()
        except ValueError:
            return None
    if raw_str.isdigit():
        try:
            ts = int(raw_str)
            if ts > 1_000_000_000_000:
                ts = ts // 1000
            return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()
        except (ValueError, OSError):
            return None
    return raw_str if "T" in raw_str or "-" in raw_str else None


def _truncate_description(desc: Optional[str], limit: int = 4000) -> Optional[str]:
    cleaned = str(desc or "").strip()
    if not cleaned:
        return None
    if len(cleaned) > limit:
        return cleaned[:limit] + "\n\n...（简介已截断）"
    return cleaned


def _format_segments_markdown(segments: list[dict], heading: str = "## 时间轴逐字稿") -> str:
    lines: list[str] = []
    for seg in segments:
        text = str(seg.get("text", "")).replace("\n", " ").strip()
        if not text:
            continue
        start = float(seg.get("start", 0.0))
        lines.append(f"- [{format_timestamp(start)}] {text}")
    if not lines:
        return ""
    return f"{heading}\n\n" + "\n".join(lines)


def _asr_available() -> bool:
    if ASR_ENGINE == "faster-whisper":
        return True
    if ASR_ENGINE == "openai" and OPENAI_ASR_API_KEY:
        return True
    return False


def _get_whisper_model():
    global _whisper_model
    with _whisper_lock:
        if _whisper_model is None:
            try:
                from faster_whisper import WhisperModel
            except ImportError as exc:
                raise RuntimeError(
                    "未安装 faster-whisper。请使用 --build-arg INSTALL_LOCAL_ASR=true 重新构建镜像，"
                    "或将 ASR_ENGINE 设为 openai 并配置远程语音识别接口。"
                ) from exc
            kwargs = {"device": "cpu", "compute_type": "int8"}
            if WHISPER_CPU_THREADS > 0:
                kwargs["cpu_threads"] = WHISPER_CPU_THREADS
            _whisper_model = WhisperModel(WHISPER_MODEL, **kwargs)
        return _whisper_model


def _transcode_to_mono_mp3(input_path: Path, output_path: Path) -> Path:
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(input_path),
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-b:a",
        "32k",
        str(output_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    if proc.returncode != 0 or not output_path.exists():
        raise RuntimeError(f"ffmpeg 音频提取失败: {proc.stderr.strip()[:240]}")
    return output_path


def _transcribe_with_faster_whisper(audio_path: Path) -> tuple[str, str]:
    model = _get_whisper_model()
    segments_iter, info = model.transcribe(
        str(audio_path),
        beam_size=1,
        vad_filter=True,
    )
    segments = [
        {"start": float(seg.start), "text": seg.text.strip()}
        for seg in segments_iter
        if seg.text and seg.text.strip()
    ]
    md = _format_segments_markdown(segments, heading="## 语音转写逐字稿")
    lang = getattr(info, "language", "auto")
    return md, f"faster-whisper-cpu-int8 ({WHISPER_MODEL}, {lang})" if md else ""


def _transcribe_with_openai_api(audio_path: Path) -> tuple[str, str]:
    if not OPENAI_ASR_API_KEY:
        raise RuntimeError("ASR_ENGINE=openai 但未配置 OPENAI_ASR_API_KEY")
    endpoint = f"{OPENAI_ASR_BASE_URL}/audio/transcriptions"
    headers = {"Authorization": f"Bearer {OPENAI_ASR_API_KEY}"}
    with audio_path.open("rb") as fh:
        files = {"file": (audio_path.name, fh, "audio/mpeg")}
        data = {"model": OPENAI_ASR_MODEL, "response_format": "verbose_json"}
        with httpx.Client(timeout=180.0) as client:
            resp = client.post(endpoint, headers=headers, files=files, data=data)
            if resp.status_code >= 400:
                # Fallback to plain json format for providers that do not implement verbose_json
                fh.seek(0)
                resp = client.post(
                    endpoint,
                    headers=headers,
                    files={"file": (audio_path.name, fh, "audio/mpeg")},
                    data={"model": OPENAI_ASR_MODEL},
                )
            resp.raise_for_status()
            payload = resp.json()

    segments = payload.get("segments")
    if isinstance(segments, list) and segments:
        formatted = _format_segments_markdown(
            [{"start": s.get("start", 0.0), "text": s.get("text", "")} for s in segments],
            heading="## 语音转写逐字稿",
        )
        if formatted:
            return formatted, f"openai-asr ({OPENAI_ASR_MODEL})"

    text = str(payload.get("text", "")).strip()
    if text:
        return f"## 语音转写逐字稿\n\n{text}", f"openai-asr ({OPENAI_ASR_MODEL})"
    return "", ""


def _transcribe_audio_file(audio_path: Path) -> tuple[str, str]:
    if not _asr_available():
        return "", ""
    with tempfile.TemporaryDirectory(prefix="pkb_mp3_") as tmpdir:
        compact_path = _transcode_to_mono_mp3(audio_path, Path(tmpdir) / "audio.mp3")
        if ASR_ENGINE == "faster-whisper":
            return _transcribe_with_faster_whisper(compact_path)
        if ASR_ENGINE == "openai":
            return _transcribe_with_openai_api(compact_path)
    return "", ""


def _download_audio_yt_dlp(url: str, tmpdir: str) -> Optional[Path]:
    opts = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "format": "bestaudio/best",
        "outtmpl": str(Path(tmpdir) / "media.%(ext)s"),
        "max_filesize": 80 * 1024 * 1024,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        ydl.extract_info(url, download=True)
    files = sorted(Path(tmpdir).glob("media.*"))
    return files[0] if files else None


def _download_direct_media(media_url: str, tmpdir: str, referer: Optional[str] = None) -> Optional[Path]:
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        )
    }
    if referer:
        headers["Referer"] = referer
    target = Path(tmpdir) / "media.bin"
    with httpx.Client(timeout=120.0, follow_redirects=True) as client:
        with client.stream("GET", media_url, headers=headers) as resp:
            resp.raise_for_status()
            written = 0
            limit = 80 * 1024 * 1024
            with target.open("wb") as fh:
                for chunk in resp.iter_bytes():
                    written += len(chunk)
                    if written > limit:
                        raise RuntimeError("媒体文件超过 80MB 上限，已放弃下载")
                    fh.write(chunk)
    return target if target.exists() and target.stat().st_size > 0 else None


def _fetch_yt_dlp_metadata(url: str) -> dict:
    opts = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "noplaylist": True,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        return ydl.extract_info(url, download=False) or {}


def _fetch_youtube_transcript_api(video_id: str) -> tuple[str, str]:
    api = YouTubeTranscriptApi()
    try:
        transcript_list = api.list(video_id)
        selected = None
        for lang in PREFERRED_SUB_LANGS:
            try:
                selected = transcript_list.find_manually_created_transcript([lang])
                break
            except Exception:
                continue
        if selected is None:
            for lang in PREFERRED_SUB_LANGS:
                try:
                    selected = transcript_list.find_generated_transcript([lang])
                    break
                except Exception:
                    continue
        if selected is None:
            selected = next(iter(transcript_list), None)
        if selected is not None:
            fetched = selected.fetch()
            raw_items = [
                {"start": getattr(item, "start", 0.0), "text": getattr(item, "text", "")}
                if not isinstance(item, dict)
                else item
                for item in fetched
            ]
            md = _format_segments_markdown(raw_items)
            if md:
                kind = "manual-subtitle" if not getattr(selected, "is_generated", False) else "auto-subtitle"
                return md, f"youtube-{kind} ({selected.language_code})"
    except Exception:
        pass
    return "", ""


def _fetch_yt_dlp_subtitles(url: str) -> tuple[str, str]:
    with tempfile.TemporaryDirectory(prefix="pkb_sub_") as tmpdir:
        opts = {
            "quiet": True,
            "no_warnings": True,
            "skip_download": True,
            "noplaylist": True,
            "writesubtitles": True,
            "writeautomaticsub": True,
            "subtitleslangs": PREFERRED_SUB_LANGS + ["all"],
            "subtitlesformat": "json3",
            "outtmpl": str(Path(tmpdir) / "video.%(ext)s"),
        }
        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                ydl.extract_info(url, download=True)
        except Exception:
            return "", ""

        for path in sorted(Path(tmpdir).glob("*.json3")):
            try:
                data = json.loads(path.read_text(encoding="utf-8", errors="ignore"))
                events = data.get("events") or []
                segments: list[dict] = []
                for ev in events:
                    segs = ev.get("segs") or []
                    text = "".join(str(s.get("utf8", "")) for s in segs).replace("\n", " ").strip()
                    if text:
                        segments.append({"start": float(ev.get("tStartMs", 0)) / 1000.0, "text": text})
                md = _format_segments_markdown(segments)
                if md:
                    return md, f"yt-dlp-subtitle ({path.stem})"
            except Exception:
                continue
    return "", ""


def _maybe_asr_via_yt_dlp(url: str, duration_sec: Optional[int]) -> tuple[str, str]:
    if not _asr_available():
        return "", ""
    if duration_sec and duration_sec > MAX_AUDIO_DURATION_SEC:
        return "", f"skipped-too-long ({duration_sec}s > {MAX_AUDIO_DURATION_SEC}s)"
    with tempfile.TemporaryDirectory(prefix="pkb_asr_") as tmpdir:
        audio_path = _download_audio_yt_dlp(url, tmpdir)
        if not audio_path:
            return "", ""
        return _transcribe_audio_file(audio_path)


def _maybe_asr_via_direct_url(
    media_url: str, duration_sec: Optional[int], referer: Optional[str] = None
) -> tuple[str, str]:
    if not _asr_available():
        return "", ""
    if duration_sec and duration_sec > MAX_AUDIO_DURATION_SEC:
        return "", f"skipped-too-long ({duration_sec}s > {MAX_AUDIO_DURATION_SEC}s)"
    with tempfile.TemporaryDirectory(prefix="pkb_asr_") as tmpdir:
        media_path = _download_direct_media(media_url, tmpdir, referer=referer)
        if not media_path:
            return "", ""
        return _transcribe_audio_file(media_path)


def _parse_youtube_sync(url: str) -> ParseResponse:
    video_id = extract_youtube_id(url)
    canonical_url = f"https://www.youtube.com/watch?v={video_id}" if video_id else url

    info: dict = {}
    try:
        info = _fetch_yt_dlp_metadata(canonical_url)
    except Exception:
        info = {}

    duration_sec = int(info["duration"]) if info.get("duration") else None

    transcript_md = ""
    transcript_source = ""
    if video_id:
        transcript_md, transcript_source = _fetch_youtube_transcript_api(video_id)
    if not transcript_md:
        transcript_md, transcript_source = _fetch_yt_dlp_subtitles(canonical_url)
    if not transcript_md and _asr_available():
        try:
            transcript_md, transcript_source = _maybe_asr_via_yt_dlp(canonical_url, duration_sec)
        except Exception as exc:
            transcript_source = f"asr-error ({str(exc)[:120]})"

    title = str(info.get("title") or (f"YouTube 视频 {video_id}" if video_id else canonical_url)).strip()

    return ParseResponse(
        platform="youtube",
        canonical_url=info.get("webpage_url") or canonical_url,
        title=title,
        author=info.get("uploader") or info.get("channel"),
        published_at=parse_upload_date(info.get("upload_date")),
        duration_sec=duration_sec,
        transcript_source=transcript_source or "metadata-only",
        cover_url=info.get("thumbnail"),
        description=_truncate_description(info.get("description")),
        transcript_markdown=transcript_md or None,
    )


def _extract_first_url(value) -> Optional[str]:
    if isinstance(value, str) and value.startswith("http"):
        return value
    if isinstance(value, list):
        for item in value:
            found = _extract_first_url(item)
            if found:
                return found
    if isinstance(value, dict):
        for key in ("url_list", "url", "play_addr", "cover", "origin_cover"):
            if key in value:
                found = _extract_first_url(value[key])
                if found:
                    return found
    return None


def _parse_douyin_sync(url: str) -> ParseResponse:
    if DOUYIN_API_URL:
        try:
            with httpx.Client(timeout=45.0) as client:
                resp = client.get(
                    f"{DOUYIN_API_URL}/api/hybrid/video_data",
                    params={"url": url, "minimal": "false"},
                )
                resp.raise_for_status()
                payload = resp.json()
            data = payload.get("data") or payload
            title = str(data.get("desc") or data.get("title") or url).strip()
            author_obj = data.get("author") or {}
            author = author_obj.get("nickname") if isinstance(author_obj, dict) else str(author_obj or "") or None
            duration_ms = data.get("duration") or (data.get("video") or {}).get("duration")
            duration_sec = int(duration_ms / 1000) if isinstance(duration_ms, (int, float)) and duration_ms > 1000 else (
                int(duration_ms) if isinstance(duration_ms, (int, float)) and duration_ms > 0 else None
            )
            video_obj = data.get("video") or {}
            cover_url = _extract_first_url(video_obj.get("cover")) or _extract_first_url(video_obj.get("origin_cover"))
            media_url = (
                _extract_first_url(video_obj.get("play_addr"))
                or _extract_first_url(video_obj.get("download_addr"))
                or _extract_first_url((data.get("music") or {}).get("play_url"))
            )
            transcript_md = ""
            transcript_source = ""
            if media_url and _asr_available():
                try:
                    transcript_md, transcript_source = _maybe_asr_via_direct_url(
                        media_url, duration_sec, referer="https://www.douyin.com/"
                    )
                except Exception as exc:
                    transcript_source = f"asr-error ({str(exc)[:120]})"

            return ParseResponse(
                platform="douyin",
                canonical_url=data.get("share_url") or url,
                title=title[:120],
                author=author,
                published_at=parse_upload_date(data.get("create_time")),
                duration_sec=duration_sec,
                transcript_source=transcript_source or "douyin-api-metadata",
                cover_url=cover_url,
                description=_truncate_description(data.get("desc")),
                transcript_markdown=transcript_md or None,
            )
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"DOUYIN_API_URL 调用失败: {str(exc)[:200]}") from exc

    # Fallback: try yt-dlp directly (may fail without cookies/signature)
    try:
        info = _fetch_yt_dlp_metadata(url)
        duration_sec = int(info["duration"]) if info.get("duration") else None
        transcript_md, transcript_source = _maybe_asr_via_yt_dlp(url, duration_sec)
        return ParseResponse(
            platform="douyin",
            canonical_url=info.get("webpage_url") or url,
            title=str(info.get("title") or url).strip(),
            author=info.get("uploader"),
            published_at=parse_upload_date(info.get("upload_date")),
            duration_sec=duration_sec,
            transcript_source=transcript_source or "yt-dlp-metadata",
            cover_url=info.get("thumbnail"),
            description=_truncate_description(info.get("description")),
            transcript_markdown=transcript_md or None,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=501,
            detail=(
                "抖音直接解析失败。请在 .env 中配置 DOUYIN_API_URL（推荐部署 Evil0ctal/Douyin_TikTok_Download_API）"
                f"；原始错误: {str(exc)[:160]}"
            ),
        ) from exc


def _parse_xiaohongshu_sync(url: str) -> ParseResponse:
    if XHS_API_URL:
        try:
            headers = {"Content-Type": "application/json"}
            if XHS_API_TOKEN:
                headers["Authorization"] = f"Bearer {XHS_API_TOKEN}"
            with httpx.Client(timeout=45.0) as client:
                resp = client.post(
                    f"{XHS_API_URL}/xhs/detail",
                    headers=headers,
                    json={"url": url, "download": False},
                )
                resp.raise_for_status()
                payload = resp.json()
            data = payload.get("data") or payload
            title = str(data.get("作品标题") or data.get("title") or url).strip()
            desc = data.get("作品描述") or data.get("desc")
            author = data.get("作者昵称") or data.get("author")
            pub = data.get("发布时间") or data.get("publish_time")
            download_urls = data.get("下载地址") or data.get("download_urls") or []
            if isinstance(download_urls, str):
                download_urls = [download_urls]
            cover_url = _extract_first_url(data.get("封面地址") or data.get("cover")) or (
                download_urls[0] if download_urls and not str(download_urls[0]).lower().endswith(".mp4") else None
            )
            video_url = next(
                (u for u in download_urls if isinstance(u, str) and ("mp4" in u.lower() or "video" in u.lower())),
                None,
            )

            transcript_md = ""
            transcript_source = ""
            if video_url and _asr_available():
                try:
                    transcript_md, transcript_source = _maybe_asr_via_direct_url(
                        video_url, None, referer="https://www.xiaohongshu.com/"
                    )
                except Exception as exc:
                    transcript_source = f"asr-error ({str(exc)[:120]})"

            return ParseResponse(
                platform="xiaohongshu",
                canonical_url=data.get("作品链接") or url,
                title=title[:120],
                author=author,
                published_at=parse_upload_date(pub),
                duration_sec=None,
                transcript_source=transcript_source or "xhs-api-metadata",
                cover_url=cover_url,
                description=_truncate_description(desc),
                transcript_markdown=transcript_md or None,
            )
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"XHS_API_URL 调用失败: {str(exc)[:200]}") from exc

    raise HTTPException(
        status_code=501,
        detail="未配置 XHS_API_URL。小红书视频/风控兜底请部署 JoeanAmier/XHS-Downloader API 模式并在 .env 中设置 XHS_API_URL。",
    )


@app.get("/health")
async def health():
    return {
        "ok": True,
        "service": "media-parser",
        "version": "0.2.0",
        "concurrency": MAX_CONCURRENCY,
        "asr_engine": ASR_ENGINE,
        "asr_available": _asr_available(),
        "whisper_model": WHISPER_MODEL if ASR_ENGINE == "faster-whisper" else None,
        "douyin_api_configured": bool(DOUYIN_API_URL),
        "xhs_api_configured": bool(XHS_API_URL),
    }


@app.post("/parse", response_model=ParseResponse, dependencies=[Depends(verify_token)])
async def parse_media(req: ParseRequest):
    url = str(req.url)
    platform = (req.platform or "").lower().strip()

    if not platform:
        host = (urlparse(url).hostname or "").lower()
        if "youtube.com" in host or host == "youtu.be":
            platform = "youtube"
        elif "douyin.com" in host or "iesdouyin.com" in host:
            platform = "douyin"
        elif "xiaohongshu.com" in host or "xhslink.com" in host:
            platform = "xiaohongshu"

    async with parse_semaphore:
        if platform == "youtube":
            return await asyncio.to_thread(_parse_youtube_sync, url)
        if platform == "douyin":
            return await asyncio.to_thread(_parse_douyin_sync, url)
        if platform == "xiaohongshu":
            return await asyncio.to_thread(_parse_xiaohongshu_sync, url)
        raise HTTPException(status_code=400, detail=f"暂不支持的平台类型: {platform or 'unknown'}")
