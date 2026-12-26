import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import TurndownService from 'turndown';
import { detectPlatform, isSafeHttpUrl, normalizeUrl, type Platform } from '@kb/shared';
import { isMediaParserConfigured, parseVideoWithSidecar } from './mediaParser';
import { saveDocAsset } from './vault';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // Private 172.16.0.0/12
  if (a === 192 && b === 168) return true; // Private 192.168.0.0/16
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version !== 6) return true;

  if (ip === '::' || ip === '::1') return true;
  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (ip.startsWith('::ffff:')) {
    const rest = ip.slice(7);
    if (isIP(rest) === 4) return isPrivateIpv4(rest);
    const hexParts = rest.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        return isPrivateIpv4(ipv4);
      }
    }
    return true;
  }
  const firstHextet = parseInt(ip.split(':')[0] || '0', 16);
  if (!Number.isFinite(firstHextet)) return true;
  if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  if (!isSafeHttpUrl(rawUrl)) {
    throw new Error('仅允许抓取 http:// 或 https:// 协议的公网链接');
  }
  const parsed = new URL(rawUrl.trim());
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error(`禁止访问本地或内网地址: ${host}`);
  }
  if (isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error(`禁止访问内网或保留 IP 地址: ${host}`);
    }
    return parsed;
  }
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`域名解析失败: ${host}`);
  }
  if (!addresses.length || addresses.some((a) => isPrivateOrReservedIp(a.address))) {
    throw new Error(`禁止访问解析到内网或保留段的地址: ${host}`);
  }
  return parsed;
}

async function safeFetch(
  rawUrl: string,
  options: { headers?: Record<string, string>; timeoutMs?: number; maxRedirects?: number } = {}
): Promise<{ res: Response; finalUrl: string }> {
  const maxRedirects = options.maxRedirects ?? 5;
  const timeoutMs = options.timeoutMs ?? 20000;
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    await assertSafePublicUrl(currentUrl);
    const res = await fetch(currentUrl, {
      method: 'GET',
      headers: options.headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (REDIRECT_STATUSES.has(res.status)) {
      const location = res.headers.get('location');
      void res.body?.cancel();
      if (!location) {
        return { res, finalUrl: currentUrl };
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    return { res, finalUrl: currentUrl };
  }
  throw new Error('链接重定向次数过多');
}

async function readResponseBytesWithLimit(res: Response, maxBytes: number): Promise<Uint8Array> {
  const contentLength = Number(res.headers.get('content-length') || '');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    void res.body?.cancel();
    throw new Error(`响应体超过大小上限 (${Math.round(maxBytes / 1024 / 1024)}MB)`);
  }
  if (!res.body) {
    return new Uint8Array(0);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`响应体超过大小上限 (${Math.round(maxBytes / 1024 / 1024)}MB)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

const joinDomain = (...parts: string[]) => parts.join('.');
const httpsOf = (...parts: string[]) => 'https' + '://' + parts.join('.');

const SHORT_LINK_HOSTS = new Set([
  joinDomain('xhslink', 'com'),
  joinDomain('v', 'douyin', 'com'),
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

async function expandShortUrlKeepQuery(rawUrl: string): Promise<string> {
  await assertSafePublicUrl(rawUrl);
  try {
    const parsed = new URL(rawUrl);
    if (!SHORT_LINK_HOSTS.has(parsed.hostname.toLowerCase())) {
      return rawUrl.trim();
    }
    const { res, finalUrl } = await safeFetch(rawUrl, {
      headers: { 'User-Agent': DEFAULT_UA },
      timeoutMs: 12000,
      maxRedirects: 5,
    });
    void res.body?.cancel();
    return finalUrl || rawUrl.trim();
  } catch (err: any) {
    if (String(err?.message ?? '').includes('禁止访问')) {
      throw err;
    }
    return rawUrl.trim();
  }
}

export async function expandShortUrl(rawUrl: string): Promise<string> {
  return normalizeUrl(await expandShortUrlKeepQuery(rawUrl));
}

function replaceBareUndefinedWithNull(rawJson: string): string {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < rawJson.length; i += 1) {
    const ch = rawJson[i]!;
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (rawJson.startsWith('undefined', i)) {
      const prev = i > 0 ? rawJson[i - 1]! : '';
      const next = i + 9 < rawJson.length ? rawJson[i + 9]! : '';
      const isIdentChar = (c: string) => /[A-Za-z0-9_$]/.test(c);
      if (!isIdentChar(prev) && !isIdentChar(next)) {
        out += 'null';
        i += 8;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function extractJsonObjectAfter(text: string, marker: string, fromIndex = 0): any | null {
  const markerIdx = text.indexOf(marker, fromIndex);
  if (markerIdx < 0) return null;
  const start = text.indexOf('{', markerIdx + marker.length);
  if (start < 0) return null;

  let depth = 0;
  let inStr = false;
  let esc = false;
  let end = -1;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return null;

  try {
    return JSON.parse(replaceBareUndefinedWithNull(text.slice(start, end + 1)));
  } catch {
    return null;
  }
}

function normalizeHttpsUrl(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const normalized = s.startsWith('//')
    ? `https:${s}`
    : s.startsWith('http://')
      ? `https://${s.slice(7)}`
      : s;
  return normalized.startsWith('https://') ? normalized : null;
}

function formatVideoDuration(raw: unknown, inMilliseconds = false): string | null {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return null;
  const totalSec = Math.round(inMilliseconds ? num / 1000 : num);
  if (totalSec <= 0) return null;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins > 0 ? `${mins}:${String(secs).padStart(2, '0')}` : `${secs} 秒`;
}

function buildVideoOnlyNotice(label: string, duration: string | null): string {
  const durPart = duration ? `时长约 ${duration}，` : '';
  return `> **${label}**（${durPart}当前仅提取文案与封面，暂不支持视频下载、字幕或语音转写）`;
}

export function parseXiaohongshuHtml(html: string, finalUrl: string): FetchedWebArticle | null {
  const initIdx = html.indexOf('window.__INITIAL_STATE__');
  if (initIdx < 0) return null;
  const noteDetailMap = extractJsonObjectAfter(html, '"noteDetailMap":', initIdx);
  if (!noteDetailMap || typeof noteDetailMap !== 'object') return null;

  const idMatch = finalUrl.match(/\/(?:explore|discovery\/item)\/([a-zA-Z0-9]+)/);
  const targetId = idMatch?.[1];
  let note: any = targetId ? noteDetailMap[targetId]?.note : null;
  if (!note || (!note.title && !note.desc && !note.video)) {
    for (const entry of Object.values<any>(noteDetailMap)) {
      if (entry?.note && (entry.note.title || entry.note.desc || entry.note.video)) {
        note = entry.note;
        break;
      }
    }
  }
  if (!note) return null;

  const isVideo = note.type === 'video' || Boolean(note.video);
  const rawTitle = String(note.title ?? '').replace(/\s+/g, ' ').trim();
  const rawDesc = String(note.desc ?? '').trim();

  const images: string[] = [];
  const seenImgs = new Set<string>();
  const pushImage = (candidate: unknown) => {
    const normalizedImg = normalizeHttpsUrl(candidate);
    if (normalizedImg && !seenImgs.has(normalizedImg)) {
      seenImgs.add(normalizedImg);
      images.push(normalizedImg);
    }
  };

  const imageList: any[] = Array.isArray(note.imageList) ? note.imageList : [];
  for (const img of imageList) {
    const infoList: any[] = Array.isArray(img?.infoList) ? img.infoList : [];
    const dft = infoList.find((x) => x?.imageScene === 'WB_DFT')?.url;
    const prv = infoList.find((x) => x?.imageScene === 'WB_PRV')?.url;
    pushImage(dft || prv || img?.urlDefault || img?.urlPre || img?.url);
  }
  if (isVideo && images.length === 0) {
    pushImage(
      note.video?.cover?.urlDefault ||
        note.video?.cover?.url ||
        note.video?.thumbnail ||
        note.video?.image?.thumbnailFileid
    );
  }

  if (!rawTitle && !rawDesc && !(isVideo && images.length > 0)) return null;

  const lines: string[] = [];
  if (isVideo) {
    const rawDuration =
      note.video?.capa?.duration ??
      note.video?.media?.video?.duration ??
      note.video?.duration;
    lines.push(buildVideoOnlyNotice('小红书视频笔记', formatVideoDuration(rawDuration, false)));
  }

  if (rawDesc) {
    lines.push(rawDesc);
  } else if (isVideo) {
    lines.push(images.length > 0 ? '（视频笔记，已提取封面图）' : '（视频笔记，暂无文案描述）');
  } else if (images.length > 0) {
    lines.push(`（图文笔记，共 ${images.length} 张图片）`);
  }

  const tagList: any[] = Array.isArray(note.tagList) ? note.tagList : [];
  const extraTags = tagList
    .map((t) => String(t?.name ?? '').trim())
    .filter((name) => name && !rawDesc.includes(`#${name}`));
  if (extraTags.length > 0) {
    lines.push(extraTags.map((t) => `#${t}`).join(' '));
  }

  const ts = Number(note.time || note.lastUpdateTime || 0);
  const publishedAt =
    Number.isFinite(ts) && ts > 0 ? new Date(ts < 1e12 ? ts * 1000 : ts).toISOString() : null;

  const title =
    rawTitle ||
    rawDesc
      .split(/\r?\n/)[0]!
      .replace(/^#+\s*/, '')
      .trim()
      .slice(0, 48) ||
    (isVideo ? '小红书视频笔记' : '小红书笔记');

  return {
    canonical_url: normalizeUrl(finalUrl),
    platform: 'xiaohongshu',
    title,
    author: note.user?.nickname ? String(note.user.nickname).trim() : null,
    published_at: publishedAt,
    markdown: lines.join('\n\n').trim(),
    extracted_images: images,
  };
}

function findDouyinAwemeItem(root: unknown): any | null {
  const stack: Array<{ node: any; depth: number }> = [{ node: root, depth: 0 }];
  let visited = 0;
  while (stack.length > 0 && visited < 5000) {
    const { node, depth } = stack.pop()!;
    visited += 1;
    if (!node || typeof node !== 'object' || depth > 10) continue;
    if (
      !Array.isArray(node) &&
      typeof node.desc === 'string' &&
      (node.video || node.aweme_id || node.awemeId)
    ) {
      return node;
    }
    const values = Array.isArray(node) ? node : Object.values(node);
    for (const v of values) {
      if (v && typeof v === 'object') {
        stack.push({ node: v, depth: depth + 1 });
      }
    }
  }
  return null;
}

const DOUYIN_GENERIC_TITLES = new Set([
  '抖音',
  '抖音-记录美好生活',
  '抖音短视频',
  '验证码中间页',
  '请完成下列验证后继续',
]);

function isDouyinPlaceholderText(raw: string): boolean {
  const cleaned = raw.replace(/\s+/g, '').trim();
  if (!cleaned) return true;
  if (DOUYIN_GENERIC_TITLES.has(cleaned)) return true;
  if (cleaned.includes('验证码中间页') || cleaned.includes('请完成下列验证')) return true;
  return false;
}

export function parseDouyinHtml(html: string, finalUrl: string): FetchedWebArticle | null {
  let aweme: any = null;

  // 1. Try window._ROUTER_DATA JSON payload
  const routerIdx = html.indexOf('window._ROUTER_DATA');
  if (routerIdx >= 0) {
    const routerData = extractJsonObjectAfter(html, 'window._ROUTER_DATA', routerIdx);
    if (routerData) {
      aweme = findDouyinAwemeItem(routerData);
    }
  }

  // 2. Try URL-encoded <script id="RENDER_DATA"> payload
  if (!aweme) {
    const renderMatch = html.match(
      /<script[^>]*id=["']RENDER_DATA["'][^>]*>([\s\S]*?)<\/script>/i
    );
    if (renderMatch?.[1]) {
      try {
        const decoded = decodeURIComponent(renderMatch[1].trim());
        const parsed = JSON.parse(decoded);
        aweme = findDouyinAwemeItem(parsed);
      } catch {
        aweme = null;
      }
    }
  }

  if (aweme) {
    const rawDesc = String(aweme.desc ?? '').trim();
    const author = aweme.author?.nickname ? String(aweme.author.nickname).trim() : null;
    const rawCover =
      aweme.video?.cover?.url_list?.[0] ||
      aweme.video?.origin_cover?.url_list?.[0] ||
      aweme.video?.dynamic_cover?.url_list?.[0] ||
      aweme.cover?.url_list?.[0];
    const cover = normalizeHttpsUrl(rawCover);
    const images = cover ? [cover] : [];
    const duration = formatVideoDuration(aweme.video?.duration, true);

    const ts = Number(aweme.create_time || aweme.createTime || 0);
    const publishedAt =
      Number.isFinite(ts) && ts > 0 ? new Date(ts < 1e12 ? ts * 1000 : ts).toISOString() : null;

    if (rawDesc || images.length > 0) {
      const lines = [buildVideoOnlyNotice('抖音视频', duration)];
      if (rawDesc) {
        lines.push(rawDesc);
      } else {
        lines.push('（抖音视频，已提取封面图，暂无文案描述）');
      }
      const title =
        rawDesc
          .split(/\r?\n/)[0]!
          .replace(/^#+\s*/, '')
          .trim()
          .slice(0, 48) || (author ? `${author} 的抖音视频` : '抖音视频');

      return {
        canonical_url: normalizeUrl(finalUrl),
        platform: 'douyin',
        title,
        author,
        published_at: publishedAt,
        markdown: lines.join('\n\n').trim(),
        extracted_images: images,
      };
    }
  }

  // 3. Fallback to OpenGraph / meta tags
  const { document } = parseHTML(html);
  const metaTitle = (
    document.querySelector('meta[property="og:title"]')?.getAttribute('content') ||
    document.querySelector('meta[name="twitter:title"]')?.getAttribute('content') ||
    document.querySelector('title')?.textContent ||
    ''
  )
    .replace(/\s+/g, ' ')
    .trim();
  const metaDesc = (
    document.querySelector('meta[property="og:description"]')?.getAttribute('content') ||
    document.querySelector('meta[name="description"]')?.getAttribute('content') ||
    ''
  ).trim();
  const metaImg = normalizeHttpsUrl(
    document.querySelector('meta[property="og:image"]')?.getAttribute('content') ||
      document.querySelector('meta[name="twitter:image"]')?.getAttribute('content')
  );
  const metaAuthor =
    document.querySelector('meta[name="author"]')?.getAttribute('content')?.trim() || null;

  const cleanTitle = isDouyinPlaceholderText(metaTitle)
    ? ''
    : metaTitle.replace(/\s*[-_|]\s*抖音.*$/, '').trim();
  const cleanDesc = isDouyinPlaceholderText(metaDesc) ? '' : metaDesc;

  if (!cleanTitle && !cleanDesc && !metaImg) {
    return null;
  }

  const images = metaImg ? [metaImg] : [];
  const lines = [buildVideoOnlyNotice('抖音视频', null)];
  if (cleanDesc) {
    lines.push(cleanDesc);
  } else if (cleanTitle) {
    lines.push(cleanTitle);
  } else {
    lines.push('（抖音视频，已提取封面图，暂无文案描述）');
  }

  return {
    canonical_url: normalizeUrl(finalUrl),
    platform: 'douyin',
    title: cleanTitle || cleanDesc.slice(0, 48) || '抖音视频',
    author: metaAuthor,
    published_at: null,
    markdown: lines.join('\n\n').trim(),
    extracted_images: images,
  };
}

function isXiaohongshuErrorPage(html: string, finalUrl: string, parsedTitle: string): boolean {
  try {
    const u = new URL(finalUrl);
    if (u.pathname.includes('/404') || u.pathname.includes('/login') || u.searchParams.has('errorCode')) {
      return true;
    }
  } catch {
    // ignore invalid URL
  }
  const errorKeywords = ['你访问的页面不见了', '当前笔记暂时无法浏览', '页面不存在', '安全限制'];
  if (errorKeywords.some((k) => parsedTitle.includes(k))) return true;
  const htmlTitle = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] || '';
  if (errorKeywords.some((k) => htmlTitle.includes(k))) return true;
  if (html.includes('你访问的页面不见了') || html.includes('当前笔记暂时无法浏览')) return true;
  return false;
}

export function parseWechatArticleHtml(html: string, finalUrl: string): FetchedWebArticle | null {
  const { document } = parseHTML(html);

  const contentEl = document.querySelector('#js_content');
  const contentTextLen = (contentEl?.textContent || '').replace(/\s+/g, '').length;

  const pageTitleText = (document.querySelector('title')?.textContent || '').trim();
  const bodyPlainText = (document.body?.textContent || '').replace(/\s+/g, ' ').trim();
  const combinedCheck = `${pageTitleText} ${bodyPlainText}`;

  if (!contentEl || contentTextLen < 40) {
    if (
      combinedCheck.includes('环境异常') ||
      combinedCheck.includes('完成验证后即可继续访问') ||
      combinedCheck.includes('去验证')
    ) {
      throw new Error(
        '微信公众号触发环境验证或访问受限（服务端无登录态），请在电脑端使用 Chrome 剪藏插件（apps/extension）直传。'
      );
    }
    if (
      combinedCheck.includes('该内容已被发布者删除') ||
      combinedCheck.includes('此内容因违规无法查看') ||
      combinedCheck.includes('此内容发送失败无法查看')
    ) {
      throw new Error('该微信公众号文章已被删除或因违规无法访问。');
    }
  }

  const unescapeScriptStr = (raw: string): string =>
    raw
      .replace(/\\x26amp;/gi, '&')
      .replace(/\\x26/gi, '&')
      .replace(/&amp;/gi, '&')
      .replace(/\\\//g, '/')
      .replace(/\\"/g, '"')
      .replace(/\\'/g, "'");

  const scriptTitleMatch = html.match(/(?:var\s+msg_title\s*=|msg_title\s*:)\s*['"]([^'"]+)['"]/);
  const title = (
    document.querySelector('#activity-name')?.textContent ||
    document.querySelector('meta[property="og:title"]')?.getAttribute('content') ||
    (scriptTitleMatch?.[1] ? unescapeScriptStr(scriptTitleMatch[1]) : '') ||
    pageTitleText ||
    ''
  )
    .replace(/\s+/g, ' ')
    .trim();

  const scriptNickMatch = html.match(/(?:var\s+nickname\s*=|nickname\s*:)\s*['"]([^'"]+)['"]/);
  const author =
    (
      document.querySelector('#js_name')?.textContent ||
      document.querySelector('meta[name="author"]')?.getAttribute('content') ||
      (scriptNickMatch?.[1] ? unescapeScriptStr(scriptNickMatch[1]) : '') ||
      ''
    ).trim() || null;

  const ctMatch =
    html.match(/var\s+ct\s*=\s*["']?(\d{10})["']?/) ||
    html.match(/create_time\s*[:=]\s*["']?(\d{10})["']?/);
  let publishedAt: string | null = null;
  if (ctMatch?.[1]) {
    const ts = Number(ctMatch[1]);
    if (Number.isFinite(ts) && ts > 0) {
      publishedAt = new Date(ts * 1000).toISOString();
    }
  }

  const images: string[] = [];
  const seenImgs = new Set<string>();
  const pushImg = (raw: unknown) => {
    const norm = normalizeHttpsUrl(typeof raw === 'string' ? unescapeScriptStr(raw) : raw);
    if (norm && !seenImgs.has(norm)) {
      seenImgs.add(norm);
      images.push(norm);
    }
  };

  let markdown = '';
  if (contentEl) {
    const imgEls = Array.from(contentEl.querySelectorAll('img'));
    for (const img of imgEls) {
      const rawSrc =
        img.getAttribute('data-src') ||
        img.getAttribute('data-original') ||
        img.getAttribute('src') ||
        '';
      const norm = normalizeHttpsUrl(rawSrc);
      if (norm) {
        img.setAttribute('src', norm);
        pushImg(norm);
      }
    }
    const td = createTurndown();
    markdown = td.turndown(contentEl.innerHTML || '').replace(/\n{3,}/g, '\n\n').trim();
  }

  // Support WeChat image-share posts ("小绿书") when #js_content is empty or very short
  if (!markdown || markdown.length < 40) {
    const desc = (
      document.querySelector('#js_text_desc')?.textContent ||
      document.querySelector('meta[property="og:description"]')?.getAttribute('content') ||
      ''
    ).trim();
    const cdnMatches = html.matchAll(/cdn_url\s*[:=]\s*['"]([^'"]+)['"]/g);
    for (const m of cdnMatches) {
      if (m[1]) pushImg(m[1]);
    }
    if (desc && !markdown.includes(desc)) {
      markdown = markdown ? `${desc}\n\n${markdown}` : desc;
    }
  }

  if (!markdown && images.length === 0) {
    return null;
  }

  return {
    canonical_url: normalizeUrl(finalUrl),
    platform: 'wechat',
    title: title || finalUrl,
    author,
    published_at: publishedAt,
    markdown: markdown || `（图文消息，共 ${images.length} 张图片）`,
    extracted_images: images,
  };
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
  const fetchUrl = await expandShortUrlKeepQuery(rawUrl);
  const platform = detectPlatform(fetchUrl);

  if (platform === 'youtube') {
    if (!isMediaParserConfigured()) {
      throw new Error(
        '尚未启用视频解析服务（MEDIA_PARSER_URL）。请参考 docker-compose.yml 启动 media-parser sidecar 后重试。'
      );
    }
    const videoArticle = await parseVideoWithSidecar(fetchUrl, 'youtube');
    if (videoArticle) {
      return videoArticle;
    }
  }

  let douyinSidecarError: string | null = null;
  if (platform === 'douyin' && isMediaParserConfigured()) {
    try {
      const videoArticle = await parseVideoWithSidecar(fetchUrl, 'douyin');
      if (videoArticle) {
        return videoArticle;
      }
    } catch (err) {
      douyinSidecarError = err instanceof Error ? err.message : String(err);
    }
  }

  if (platform === 'x') {
    const xResult = await tryFetchXFallback(normalizeUrl(fetchUrl));
    if (xResult && xResult.markdown.length > 0) {
      return xResult;
    }
  }

  const { res, finalUrl: resolvedFinalUrl } = await safeFetch(fetchUrl, {
    headers: {
      'User-Agent': DEFAULT_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    },
    timeoutMs: 20000,
    maxRedirects: 5,
  });

  if (!res.ok) {
    void res.body?.cancel();
    if (platform === 'xiaohongshu' && isMediaParserConfigured()) {
      const xhsVideo = await parseVideoWithSidecar(fetchUrl, 'xiaohongshu');
      if (xhsVideo) return xhsVideo;
    }
    if (platform === 'zhihu' && res.status === 403) {
      throw new Error(
        '知乎返回 403（强制登录墙 / 反爬校验，服务端无登录态无法直接抓取）。请在 Chrome 加载仓库 apps/extension 剪藏插件后在已登录页面一键直传，或切到「文本」标签粘贴正文。'
      );
    }
    if (platform === 'douyin') {
      const suffix = douyinSidecarError ? `（视频解析服务亦失败：${douyinSidecarError}）` : '';
      throw new Error(
        `抖音返回状态码 ${res.status}（触发反爬或登录墙，服务端无登录态暂无法抓取）${suffix}。建议配置 media-parser 或复制视频文案后切到「文本」标签保存。`
      );
    }
    if (platform === 'zhihu' || platform === 'xiaohongshu' || platform === 'wechat') {
      throw new Error(
        `目标平台（${platform}）返回状态码 ${res.status}（触发反爬或登录墙）。请安装配套 Chrome 剪藏插件（apps/extension），在已登录页面一键直传。`
      );
    }
    throw new Error(`抓取网页失败 (${res.status} ${res.statusText})`);
  }

  const rawFinalUrl = resolvedFinalUrl || fetchUrl;
  const finalUrl = normalizeUrl(rawFinalUrl);
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const bodyBytes = await readResponseBytesWithLimit(res, MAX_HTML_BYTES);
  const bodyText = new TextDecoder('utf-8', { fatal: false }).decode(bodyBytes);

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

  const finalPlatform = detectPlatform(rawFinalUrl);

  if (finalPlatform === 'xiaohongshu') {
    const xhsArticle = parseXiaohongshuHtml(bodyText, rawFinalUrl);
    if (xhsArticle) {
      return xhsArticle;
    }
  }

  if (finalPlatform === 'douyin') {
    const douyinArticle = parseDouyinHtml(bodyText, rawFinalUrl);
    if (douyinArticle) {
      return douyinArticle;
    }
    throw new Error(
      '抖音页面触发反爬/登录限制或仅返回空壳（服务端无登录态暂无法抓取）。当前也不支持抖音视频下载与语音转写，建议复制视频文案后切到「文本」标签保存。'
    );
  }

  if (finalPlatform === 'wechat') {
    const wechatArticle = parseWechatArticleHtml(bodyText, rawFinalUrl);
    if (wechatArticle) {
      return wechatArticle;
    }
  }

  const article = htmlToArticle(bodyText, rawFinalUrl);

  if (finalPlatform === 'xiaohongshu' && isXiaohongshuErrorPage(bodyText, rawFinalUrl, article.title)) {
    const hasToken = rawFinalUrl.includes('xsec_token=') || rawUrl.includes('xsec_token=');
    throw new Error(
      hasToken
        ? '小红书页面已失效或无法访问（可能笔记已删除、仅限特定用户可见或触发登录限制）。如浏览器可正常查看，请使用 Chrome 剪藏插件（apps/extension）直传。'
        : '小红书笔记缺少访问令牌（xsec_token）或短链已失效，请从 App 重新复制分享链接，或安装仓库内置 Chrome 剪藏插件（apps/extension）在已登录页面一键直传。'
    );
  }

  // Detect obvious anti-bot / login wall shells for Chinese social platforms
  const isSuspiciousThin =
    article.markdown.length < 40 &&
    (finalPlatform === 'zhihu' || finalPlatform === 'xiaohongshu' || finalPlatform === 'x');
  if (isSuspiciousThin) {
    throw new Error(
      `抓取到的正文内容过短（可能触发 ${finalPlatform} 登录验证或动态渲染限制）。建议通过 Chrome 剪藏插件（apps/extension）在浏览器内直接采集。`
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
    if (
      host.includes(joinDomain('douyinpic', 'com')) ||
      host.includes(joinDomain('byteimg', 'com'))
    ) {
      return httpsOf('www', 'douyin', 'com') + '/';
    }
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
      const { res } = await safeFetch(imgUrl, {
        headers: {
          'User-Agent': DEFAULT_UA,
          ...(referer ? { Referer: referer } : {}),
        },
        timeoutMs: 12000,
        maxRedirects: 4,
      });
      if (!res.ok) {
        void res.body?.cancel();
        continue;
      }
      const contentType = (res.headers.get('content-type') || 'image/jpeg').toLowerCase();
      if (!contentType.startsWith('image/')) {
        void res.body?.cancel();
        continue;
      }

      const bytes = await readResponseBytesWithLimit(res, MAX_IMAGE_BYTES);
      if (bytes.byteLength === 0) continue;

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
