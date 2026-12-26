import { normalizeUrl, type Platform } from '@kb/shared';
import { CONFIG } from './config';
import type { FetchedWebArticle } from './fetcher';

export interface MediaParserResponse {
  platform?: Platform;
  canonical_url?: string;
  title?: string;
  author?: string | null;
  published_at?: string | null;
  duration_sec?: number | null;
  transcript_source?: string | null;
  cover_url?: string | null;
  description?: string | null;
  transcript_markdown?: string | null;
}

export function isMediaParserConfigured(): boolean {
  return Boolean(CONFIG.MEDIA_PARSER_URL);
}

function formatDuration(seconds?: number | null): string | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export async function parseVideoWithSidecar(
  rawUrl: string,
  platform: Platform
): Promise<FetchedWebArticle | null> {
  if (!CONFIG.MEDIA_PARSER_URL) {
    return null;
  }

  const endpoint = `${CONFIG.MEDIA_PARSER_URL}/parse`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (CONFIG.MEDIA_PARSER_TOKEN) {
    headers.Authorization = `Bearer ${CONFIG.MEDIA_PARSER_TOKEN}`;
  }

  // Intentionally bypass safeFetch SSRF checks since MEDIA_PARSER_URL is a trusted internal sidecar.
  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ url: rawUrl, platform }),
    signal: AbortSignal.timeout(CONFIG.MEDIA_PARSER_TIMEOUT_MS),
  });

  if (!res.ok) {
    let detail = '';
    try {
      const errBody = (await res.json()) as { detail?: string; error?: string };
      detail = String(errBody.detail || errBody.error || '').trim();
    } catch {
      try {
        detail = (await res.text()).slice(0, 240).trim();
      } catch {
        detail = '';
      }
    }
    throw new Error(
      detail
        ? `视频解析服务失败 (${res.status}): ${detail}`
        : `视频解析服务返回错误状态码 ${res.status}`
    );
  }

  const data = (await res.json()) as MediaParserResponse;
  const canonicalUrl = normalizeUrl(data.canonical_url || rawUrl);
  const resolvedPlatform = data.platform || platform;
  const title = (data.title || canonicalUrl).replace(/\s+/g, ' ').trim();
  const coverUrl = data.cover_url?.trim() || null;

  const sections: string[] = [];
  if (coverUrl) {
    sections.push(`![视频封面](${coverUrl})`);
  }

  const metaLines: string[] = [];
  if (data.author) metaLines.push(`- **作者**：${data.author}`);
  const formattedDuration = formatDuration(data.duration_sec);
  if (formattedDuration) metaLines.push(`- **时长**：${formattedDuration}`);
  if (data.transcript_source) metaLines.push(`- **文本来源**：${data.transcript_source}`);
  if (metaLines.length > 0) {
    sections.push(metaLines.join('\n'));
  }

  const description = data.description?.trim();
  if (description) {
    sections.push(`## 视频简介\n\n${description}`);
  }

  const transcript = data.transcript_markdown?.trim();
  if (transcript) {
    sections.push(transcript);
  }

  const markdown = sections.join('\n\n').trim() || canonicalUrl;

  return {
    canonical_url: canonicalUrl,
    platform: resolvedPlatform,
    title,
    author: data.author ?? null,
    published_at: data.published_at ?? null,
    markdown,
    extracted_images: coverUrl ? [coverUrl] : [],
  };
}
