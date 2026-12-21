import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import TurndownService from 'turndown';
import { detectPlatform, normalizeUrl, type Platform } from '@kb/shared';
import { saveDocAsset } from './vault';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const joinDomain = (...parts: string[]) => parts.join('.');
const httpsOf = (...parts: string[]) => 'https' + '://' + parts.join('.');

const SHORT_LINK_HOSTS = new Set([
  joinDomain('xhslink', 'com'),
  joinDomain('t', 'co'),
  joinDomain('b23', 'tv'),
  joinDomain('bit', 'ly'),
  joinDomain('tinyurl', 'com'),
  joinDomain('dwz', 'cn'),
]);

export interface FetchedWebArticle {
  canonical_url: string;
  platform: Platform;
  title: string;
  author: string | null;
  published_at: string | null;
  markdown: string;
  extracted_images: string[];
}

export function createTurndown(): TurndownService {
  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
  });
  td.remove(['script', 'style', 'noscript', 'iframe']);
  td.remove((node) => node.nodeName.toLowerCase() === 'svg');
  td.addRule('lazyImages', {
    filter: 'img',
    replacement: (_content, node: any) => {
      const src =
        node.getAttribute?.('data-original') ||
        node.getAttribute?.('data-actualsrc') ||
        node.getAttribute?.('data-src') ||
        node.getAttribute?.('src') ||
        '';
      if (!src || src.startsWith('data:image/svg')) return '';
      const alt = (node.getAttribute?.('alt') || '').replace(/[\r\n\[\]]+/g, ' ').trim();
      return `\n\n![${alt}](${src})\n\n`;
    },
  });
  return td;
}

export async function expandShortUrl(rawUrl: string): Promise<string> {
  try {
    const parsed = new URL(rawUrl);
    if (!SHORT_LINK_HOSTS.has(parsed.hostname.toLowerCase())) {
      return normalizeUrl(rawUrl);
    }
    const res = await fetch(rawUrl, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'User-Agent': DEFAULT_UA },
      signal: AbortSignal.timeout(12000),
    });
    return normalizeUrl(res.url || rawUrl);
  } catch {
    return normalizeUrl(rawUrl);
  }
}

export function htmlToArticle(
  html: string,
  baseUrl: string,
  fallbackTitle?: string
): {
  title: string;
  author: string | null;
  published_at: string | null;
  markdown: string;
  images: string[];
} {
  const { document } = parseHTML(html);

  // Resolve relative src/href before readability
  const resolveUrl = (raw: string | null): string => {
    if (!raw) return '';
    try {
      return new URL(raw, baseUrl).toString();
    } catch {
      return raw;
    }
  };

  const imgEls = Array.from(document.querySelectorAll('img'));
  const discoveredImages: string[] = [];
  for (const img of imgEls) {
    const bestSrc =
      img.getAttribute('data-original') ||
      img.getAttribute('data-actualsrc') ||
      img.getAttribute('data-src') ||
      img.getAttribute('src');
    if (bestSrc) {
      const abs = resolveUrl(bestSrc);
      img.setAttribute('src', abs);
      if (abs.startsWith('http')) discoveredImages.push(abs);
    }
  }

  const metaTitle =
    document.querySelector('meta[property="og:title"]')?.getAttribute('content') ||
    document.querySelector('meta[name="twitter:title"]')?.getAttribute('content') ||
    document.querySelector('title')?.textContent ||
    '';
  const metaAuthor =
    document.querySelector('meta[name="author"]')?.getAttribute('content') ||
    document.querySelector('meta[property="article:author"]')?.getAttribute('content') ||
    null;
  const metaPub =
    document.querySelector('meta[property="article:published_time"]')?.getAttribute('content') ||
    document.querySelector('meta[name="publishdate"]')?.getAttribute('content') ||
    null;
  const metaDesc =
    document.querySelector('meta[property="og:description"]')?.getAttribute('content') ||
    document.querySelector('meta[name="description"]')?.getAttribute('content') ||
    '';

  let parsedArticle: any = null;
  try {
    const reader = new Readability(document.cloneNode(true) as any);
    parsedArticle = reader.parse();
  } catch {
    parsedArticle = null;
  }

  const td = createTurndown();
  let markdown = '';
  if (parsedArticle?.content) {
    markdown = td.turndown(parsedArticle.content).trim();
  } else if (document.body?.innerHTML) {
    markdown = td.turndown(document.body.innerHTML).trim();
  }

  if (!markdown && metaDesc) {
    markdown = metaDesc.trim();
  }

  // Clean excessive blank lines
  markdown = markdown.replace(/\n{3,}/g, '\n\n').trim();

  const title = (parsedArticle?.title || fallbackTitle || metaTitle || baseUrl)
    .replace(/\s+/g, ' ')
    .trim();

  return {
    title,
    author: parsedArticle?.byline || metaAuthor || null,
    published_at: metaPub,
    markdown,
    images: Array.from(new Set(discoveredImages)),
  };
}

async function tryFetchXFallback(url: string): Promise<FetchedWebArticle | null> {
  // Use public fxtwitter API endpoint pattern for X posts if standard fetch hits JS shell
  const m = url.match(/\/([^/]+)\/status\/(\d+)/);
  if (!m) return null;
  const [, handle, statusId] = m;
  const apiEndpoint = `${httpsOf('api', 'fxtwitter', 'com')}/${handle}/status/${statusId}`;
  try {
    const res = await fetch(apiEndpoint, {
      headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return null;
    const json: any = await res.json();
    const tweet = json?.tweet;
    if (!tweet) return null;

    const lines: string[] = [];
    if (tweet.text) lines.push(String(tweet.text));
    const photos: string[] = [];
    const mediaPhotos = tweet?.media?.photos ?? [];
    for (const p of mediaPhotos) {
      if (p?.url) {
        photos.push(p.url);
        lines.push(`\n![tweet-image](${p.url})`);
      }
    }
    if (tweet.quote?.text) {
      lines.push(`\n> 引用 @${tweet.quote.author?.screen_name ?? 'user'}:\n> ${tweet.quote.text}`);
    }

    const authorName = tweet.author?.name
      ? `${tweet.author.name} (@${tweet.author.screen_name ?? handle})`
      : `@${handle}`;

    return {
      canonical_url: url,
      platform: 'x',
      title: `${authorName}: ${String(tweet.text ?? '').slice(0, 46).replace(/\s+/g, ' ')}`,
      author: authorName,
      published_at: tweet.created_at ? new Date(tweet.created_at).toISOString() : null,
      markdown: lines.join('\n\n').trim(),
      extracted_images: photos,
    };
  } catch {
    return null;
  }
}

export async function fetchWebContent(rawUrl: string): Promise<FetchedWebArticle> {
  const canonical = await expandShortUrl(rawUrl);
  const platform = detectPlatform(canonical);

  if (platform === 'x') {
    const xResult = await tryFetchXFallback(canonical);
    if (xResult && xResult.markdown.length > 0) {
      return xResult;
    }
  }

  const res = await fetch(canonical, {
    headers: {
      'User-Agent': DEFAULT_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(20000),
  });

  if (!res.ok) {
    if (platform === 'zhihu' || platform === 'xiaohongshu' || platform === 'wechat') {
      throw new Error(
        `目标平台（${platform}）返回状态码 ${res.status}（触发反爬或登录墙）。请安装配套 Chrome 剪藏插件，在已登录页面一键直传。`
      );
    }
    throw new Error(`抓取网页失败 (${res.status} ${res.statusText})`);
  }

  const finalUrl = normalizeUrl(res.url || canonical);
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const bodyText = await res.text();

  if (contentType.includes('text/markdown') || contentType.includes('text/plain')) {
    return {
      canonical_url: finalUrl,
      platform: detectPlatform(finalUrl),
      title: finalUrl.split('/').pop() || finalUrl,
      author: null,
      published_at: null,
      markdown: bodyText.trim(),
      extracted_images: [],
    };
  }

  const article = htmlToArticle(bodyText, finalUrl);
  const finalPlatform = detectPlatform(finalUrl);

  // Detect obvious anti-bot / login wall shells for Chinese social platforms
  const isSuspiciousThin =
    article.markdown.length < 40 &&
    (finalPlatform === 'zhihu' || finalPlatform === 'xiaohongshu' || finalPlatform === 'x');
  if (isSuspiciousThin) {
    throw new Error(
      `抓取到的正文内容过短（可能触发 ${finalPlatform} 登录验证或动态渲染限制）。建议通过 Chrome 剪藏插件在浏览器内直接采集。`
    );
  }

  return {
    canonical_url: finalUrl,
    platform: finalPlatform,
    title: article.title,
    author: article.author,
    published_at: article.published_at,
    markdown: article.markdown,
    extracted_images: article.images,
  };
}

function inferReferer(imgUrl: string, sourceUrl: string | null): string | undefined {
  try {
    const host = new URL(imgUrl).hostname.toLowerCase();
    if (host.includes(joinDomain('qpic', 'cn'))) return httpsOf('mp', 'weixin', 'qq', 'com') + '/';
    if (host.includes(joinDomain('zhimg', 'com'))) return httpsOf('www', 'zhihu', 'com') + '/';
    if (host.includes(joinDomain('xhscdn', 'com'))) return httpsOf('www', 'xiaohongshu', 'com') + '/';
    if (sourceUrl) return new URL(sourceUrl).origin + '/';
  } catch {
    return undefined;
  }
  return undefined;
}

function extFromContentType(ct: string | null, url: string): string {
  const lower = (ct || '').toLowerCase();
  if (lower.includes('png')) return '.png';
  if (lower.includes('webp')) return '.webp';
  if (lower.includes('gif')) return '.gif';
  if (lower.includes('jpeg') || lower.includes('jpg')) return '.jpg';
  const urlExt = url.split('?')[0].match(/\.(png|jpe?g|webp|gif|bmp)$/i)?.[0];
  return urlExt ? urlExt.toLowerCase() : '.jpg';
}

export async function localizeMarkdownAssets(
  docId: string,
  markdown: string,
  sourceUrl: string | null,
  extraImages: string[] = []
): Promise<{
  markdown: string;
  localizedCount: number;
  downloadedImagesForVision: Array<{ mime: string; data: string }>;
}> {
  const imageRegex = /!\[([^\]]*)\]\((https?:\/\/[^)\s]+)(?:\s+"[^"]*")?\)/g;
  const urlsToDownload = new Set<string>();

  for (const m of markdown.matchAll(imageRegex)) {
    urlsToDownload.add(m[2]);
  }
  for (const extra of extraImages) {
    if (extra.startsWith('http')) urlsToDownload.add(extra);
  }

  const maxImages = 16;
  const urlList = Array.from(urlsToDownload).slice(0, maxImages);
  const replacementMap = new Map<string, string>();
  const visionSamples: Array<{ mime: string; data: string }> = [];

  let idx = 0;
  for (const imgUrl of urlList) {
    idx += 1;
    try {
      const referer = inferReferer(imgUrl, sourceUrl);
      const res = await fetch(imgUrl, {
        headers: {
          'User-Agent': DEFAULT_UA,
          ...(referer ? { Referer: referer } : {}),
        },
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) continue;
      const contentType = res.headers.get('content-type') || 'image/jpeg';
      if (!contentType.startsWith('image/')) continue;

      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > 8 * 1024 * 1024) continue;

      const ext = extFromContentType(contentType, imgUrl);
      const filename = `img_${String(idx).padStart(2, '0')}${ext}`;
      const savedName = saveDocAsset(docId, filename, bytes);
      // Vault-compatible relative path (web UI rewrites ../../assets/ to /api/assets/)
      replacementMap.set(imgUrl, `../../assets/${docId}/${savedName}`);

      if (visionSamples.length < 4 && bytes.byteLength <= 3 * 1024 * 1024) {
        visionSamples.push({
          mime: contentType.split(';')[0].trim(),
          data: Buffer.from(bytes).toString('base64'),
        });
      }
    } catch {
      // Non-fatal: keep original URL if download fails
    }
  }

  let updatedMd = markdown;
  for (const [remoteUrl, localPath] of replacementMap.entries()) {
    updatedMd = updatedMd.split(remoteUrl).join(localPath);
  }

  // Append extra images (e.g., Xiaohongshu gallery) if they weren't inline in markdown
  const appended: string[] = [];
  for (const extra of extraImages) {
    const localPath = replacementMap.get(extra);
    if (localPath && !updatedMd.includes(localPath)) {
      appended.push(`![附图](${localPath})`);
    }
  }
  if (appended.length > 0) {
    updatedMd = `${updatedMd}\n\n### 附带图片\n\n${appended.join('\n\n')}`.trim();
  }

  return {
    markdown: updatedMd,
    localizedCount: replacementMap.size,
    downloadedImagesForVision: visionSamples,
  };
}
