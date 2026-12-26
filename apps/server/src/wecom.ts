import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import {
  extractUrlFromShareText,
  isSafeHttpUrl,
  PLATFORM_LABELS,
  STAGE_LABELS,
  type DocumentRecord,
  type JobRecord,
} from '@kb/shared';
import { CONFIG, isWecomConfigured } from './config';
import {
  bindWecomMessageJob,
  claimWecomMessageForReply,
  getDocumentById,
  markWecomMessageReplied,
  recordWecomMessageIfNew,
} from './db';
import { enqueueFileJob, enqueueTextJob, enqueueUrlJob, subscribeEvents } from './pipeline';

const WECOM_BLOCK_SIZE = 32;
const MAX_CALLBACK_BODY_BYTES = 256 * 1024;
const TOKEN_REFRESH_BUFFER_MS = 300 * 1000;

// --- 1. WXBizMsgCrypt (SHA1 + AES-256-CBC with 32-byte PKCS#7) ---

export function computeWecomSignature(
  token: string,
  timestamp: string,
  nonce: string,
  encrypted: string
): string {
  const joined = [token, timestamp, nonce, encrypted].sort().join('');
  return createHash('sha1').update(joined, 'utf8').digest('hex');
}

export function verifyWecomSignature(
  token: string,
  timestamp: string,
  nonce: string,
  encrypted: string,
  expectedSig: string
): boolean {
  if (!token || !timestamp || !nonce || !encrypted || !expectedSig) return false;
  const actual = computeWecomSignature(token, timestamp, nonce, encrypted).toLowerCase();
  const expected = expectedSig.trim().toLowerCase();
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(actual, 'utf8'), Buffer.from(expected, 'utf8'));
}

export function decodeAesKey(encodingAesKey: string): Buffer {
  const cleaned = encodingAesKey.trim();
  const key = Buffer.from(`${cleaned}=`, 'base64');
  if (key.length !== 32) {
    throw new Error('EncodingAESKey 无效：解码后必须为 32 字节');
  }
  return key;
}

function pkcs7Pad32(buf: Buffer): Buffer {
  const remainder = buf.length % WECOM_BLOCK_SIZE;
  const padLen = remainder === 0 ? WECOM_BLOCK_SIZE : WECOM_BLOCK_SIZE - remainder;
  const padding = Buffer.alloc(padLen, padLen);
  return Buffer.concat([buf, padding]);
}

function pkcs7Unpad32(buf: Buffer): Buffer {
  if (buf.length === 0 || buf.length % WECOM_BLOCK_SIZE !== 0) {
    throw new Error('解密明文长度非法');
  }
  const padLen = buf[buf.length - 1]!;
  if (padLen < 1 || padLen > WECOM_BLOCK_SIZE || padLen > buf.length) {
    throw new Error('PKCS#7 填充长度非法');
  }
  for (let i = buf.length - padLen; i < buf.length; i += 1) {
    if (buf[i] !== padLen) {
      throw new Error('PKCS#7 填充字节校验失败');
    }
  }
  return buf.subarray(0, buf.length - padLen);
}

export function encryptWecomMessage(
  plainText: string,
  encodingAesKey: string,
  corpId: string
): string {
  const key = decodeAesKey(encodingAesKey);
  const iv = key.subarray(0, 16);
  const random = randomBytes(16);
  const msgBuf = Buffer.from(plainText, 'utf8');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(msgBuf.length, 0);
  const receiveIdBuf = Buffer.from(corpId, 'utf8');
  const padded = pkcs7Pad32(Buffer.concat([random, lenBuf, msgBuf, receiveIdBuf]));

  const cipher = createCipheriv('aes-256-cbc', key, iv);
  cipher.setAutoPadding(false);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final()]);
  return encrypted.toString('base64');
}

export function decryptWecomMessage(
  encryptedBase64: string,
  encodingAesKey: string,
  expectedCorpId: string
): string {
  const key = decodeAesKey(encodingAesKey);
  const iv = key.subarray(0, 16);
  const ciphertext = Buffer.from(encryptedBase64, 'base64');
  if (ciphertext.length === 0 || ciphertext.length % 16 !== 0) {
    throw new Error('密文长度非法');
  }

  const decipher = createDecipheriv('aes-256-cbc', key, iv);
  decipher.setAutoPadding(false);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const unpadded = pkcs7Unpad32(decrypted);

  if (unpadded.length < 20) {
    throw new Error('解密载荷过短');
  }
  const msgLen = unpadded.readUInt32BE(16);
  const msgEnd = 20 + msgLen;
  if (msgEnd > unpadded.length) {
    throw new Error('消息长度字段越界');
  }
  const msgBuf = unpadded.subarray(20, msgEnd);
  const receiveId = unpadded.subarray(msgEnd).toString('utf8');

  const actualHash = createHash('sha256').update(receiveId, 'utf8').digest();
  const expectedHash = createHash('sha256').update(expectedCorpId, 'utf8').digest();
  if (!timingSafeEqual(actualHash, expectedHash)) {
    throw new Error('CorpID 校验失败');
  }

  return msgBuf.toString('utf8');
}

// --- 2. XML & Inline Tag Utilities ---

function unescapeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export function parseSimpleWecomXml(xml: string): Record<string, string> {
  const result: Record<string, string> = {};
  const withoutDecl = xml.replace(/^\s*<\?xml[\s\S]*?\?>\s*/i, '').trim();
  const rootMatch = withoutDecl.match(/^<xml\b[^>]*>([\s\S]*)<\/xml>$/i);
  const innerXml = rootMatch ? rootMatch[1]! : withoutDecl;
  const tagRegex = /<([A-Za-z0-9_]+)>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([\s\S]*?))<\/\1>/g;
  for (const match of innerXml.matchAll(tagRegex)) {
    const tag = match[1]!;
    if (match[2] !== undefined) {
      result[tag] = match[2];
    } else if (match[3] !== undefined) {
      const inner = match[3];
      if (!inner.includes('<')) {
        result[tag] = unescapeXmlEntities(inner.trim());
      }
    }
  }
  return result;
}

export function extractInlineHashTags(text: string): string[] {
  const withoutUrls = text.replace(/https?:\/\/\S+/gi, ' ');
  const tags: string[] = [];
  const seen = new Set<string>();
  const re = /(?:^|[\s，。；、,;!！?？(（\[【])#([^\s#，。；、,;!！?？)）\]】]{1,24})/g;
  for (const match of withoutUrls.matchAll(re)) {
    const tag = (match[1] ?? '').trim();
    if (!tag) continue;
    const lower = tag.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      tags.push(tag);
      if (tags.length >= 6) break;
    }
  }
  return tags;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeHtmlWithinBytes(text: string, maxBytes: number): string {
  const escapedFull = escapeHtml(text);
  if (Buffer.byteLength(escapedFull, 'utf8') <= maxBytes) return escapedFull;
  const suffix = '...';
  const suffixBytes = Buffer.byteLength(suffix, 'utf8');
  if (maxBytes <= suffixBytes) return '';
  const budget = maxBytes - suffixBytes;
  let out = '';
  let used = 0;
  for (const ch of text) {
    const esc = escapeHtml(ch);
    const b = Buffer.byteLength(esc, 'utf8');
    if (used + b > budget) break;
    out += esc;
    used += b;
  }
  return out ? out + suffix : '';
}

function wrapCardDiv(
  cls: 'gray' | 'normal' | 'highlight',
  plainText: string,
  maxTotalBytes: number
): string {
  const cleaned = plainText.trim();
  if (!cleaned) return '';
  const prefix = `<div class="${cls}">`;
  const suffix = '</div>';
  const overhead = Buffer.byteLength(prefix, 'utf8') + Buffer.byteLength(suffix, 'utf8');
  const budget = maxTotalBytes - overhead;
  if (budget < 6) return '';
  const body = escapeHtmlWithinBytes(cleaned, budget);
  return body ? `${prefix}${body}${suffix}` : '';
}

// --- 3. WeCom Outbound API Client ---

let cachedToken: { cacheKey: string; token: string; expiresAt: number } | null = null;
let inflightTokenPromise: { cacheKey: string; promise: Promise<string> } | null = null;

export function resetWecomTokenCache(): void {
  cachedToken = null;
  inflightTokenPromise = null;
}

function getTokenCacheKey(): string {
  return `${CONFIG.WECOM_API_BASE_URL}|${CONFIG.WECOM_CORP_ID}|${CONFIG.WECOM_SECRET}`;
}

async function getWecomAccessToken(forceRefresh = false): Promise<string> {
  const cacheKey = getTokenCacheKey();
  if (!forceRefresh && cachedToken && cachedToken.cacheKey === cacheKey && Date.now() < cachedToken.expiresAt) {
    return cachedToken.token;
  }
  if (!forceRefresh && inflightTokenPromise && inflightTokenPromise.cacheKey === cacheKey) {
    return inflightTokenPromise.promise;
  }

  const promise = (async () => {
    const url = `${CONFIG.WECOM_API_BASE_URL}/cgi-bin/gettoken?corpid=${encodeURIComponent(
      CONFIG.WECOM_CORP_ID
    )}&corpsecret=${encodeURIComponent(CONFIG.WECOM_SECRET)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) {
      throw new Error(`获取企业微信 access_token 失败 (HTTP ${res.status})`);
    }
    const json: any = await res.json();
    if (json?.errcode !== 0 || !json?.access_token) {
      throw new Error(`获取企业微信 access_token 失败 (${json?.errcode}): ${json?.errmsg || 'unknown'}`);
    }
    const expiresInSec = Number(json.expires_in) || 7200;
    const ttlMs = Math.max(60_000, expiresInSec * 1000 - TOKEN_REFRESH_BUFFER_MS);
    cachedToken = {
      cacheKey,
      token: String(json.access_token),
      expiresAt: Date.now() + ttlMs,
    };
    return cachedToken.token;
  })();

  inflightTokenPromise = { cacheKey, promise };
  try {
    return await promise;
  } finally {
    if (inflightTokenPromise?.promise === promise) {
      inflightTokenPromise = null;
    }
  }
}

function isTokenExpiredErr(errcode: unknown): boolean {
  const code = Number(errcode);
  return code === 40014 || code === 42001;
}

function extFromMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('png')) return '.png';
  if (lower.includes('jpeg') || lower.includes('jpg')) return '.jpg';
  if (lower.includes('webp')) return '.webp';
  if (lower.includes('gif')) return '.gif';
  if (lower.includes('pdf')) return '.pdf';
  if (lower.includes('wordprocessingml')) return '.docx';
  if (lower.includes('markdown')) return '.md';
  if (lower.includes('html')) return '.html';
  if (lower.includes('json')) return '.json';
  if (lower.includes('csv')) return '.csv';
  if (lower.includes('plain')) return '.txt';
  return '.bin';
}

function extractFilenameFromDisposition(disposition: string | null): string | null {
  if (!disposition) return null;
  const rfc5987 = disposition.match(/filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/i);
  if (rfc5987?.[1]) {
    try {
      const decoded = decodeURIComponent(rfc5987[1].trim().replace(/^["']|["']$/g, ''));
      if (decoded) return decoded;
    } catch {
      // fall through
    }
  }
  const plain = disposition.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)/i);
  const raw = (plain?.[1] || plain?.[2] || '').trim();
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function readStreamWithLimit(res: Request | Response, maxBytes: number): Promise<Uint8Array> {
  const cl = Number(res.headers.get('content-length') || '');
  if (Number.isFinite(cl) && cl > maxBytes) {
    void res.body?.cancel();
    throw new Error(`文件超过大小上限 (${Math.round(maxBytes / 1024 / 1024)}MB)`);
  }
  if (!res.body) return new Uint8Array(0);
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
        throw new Error(`文件超过大小上限 (${Math.round(maxBytes / 1024 / 1024)}MB)`);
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

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const suffix = '...';
  const suffixBytes = Buffer.byteLength(suffix, 'utf8');
  const budget = Math.max(0, maxBytes - suffixBytes);
  let out = '';
  let used = 0;
  for (const ch of text) {
    const b = Buffer.byteLength(ch, 'utf8');
    if (used + b > budget) break;
    out += ch;
    used += b;
  }
  return out + suffix;
}

export async function downloadWecomMedia(
  mediaId: string,
  fallbackMime = 'application/octet-stream'
): Promise<{ filename: string; mimeType: string; buffer: Uint8Array }> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = await getWecomAccessToken(attempt === 1);
    const url = `${CONFIG.WECOM_API_BASE_URL}/cgi-bin/media/get?access_token=${encodeURIComponent(
      token
    )}&media_id=${encodeURIComponent(mediaId)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) {
      throw new Error(`下载企微临时素材失败 (HTTP ${res.status})`);
    }
    const contentType = (res.headers.get('content-type') || fallbackMime).toLowerCase();
    const mimeType = contentType.split(';')[0]?.trim() || fallbackMime;
    const buffer = await readStreamWithLimit(res, CONFIG.MAX_UPLOAD_BYTES);

    if (contentType.includes('application/json') || contentType.includes('text/plain')) {
      const mayBeJson = buffer.byteLength <= 64 * 1024;
      const errText = mayBeJson ? new TextDecoder('utf-8').decode(buffer).trim() : '';
      let parsed: any = null;
      if (errText.startsWith('{')) {
        try {
          parsed = JSON.parse(errText);
        } catch {
          parsed = null;
        }
      }
      if (parsed && typeof parsed.errcode === 'number' && parsed.errcode !== 0) {
        if (isTokenExpiredErr(parsed.errcode) && attempt === 0) {
          cachedToken = null;
          continue;
        }
        throw new Error(`企微媒体接口返回错误 (${parsed.errcode}): ${parsed.errmsg || 'unknown'}`);
      }
      if (contentType.includes('application/json')) {
        throw new Error(`企微媒体接口返回异常 JSON: ${(errText || '[oversized]').slice(0, 160)}`);
      }
    }

    const rawName = extractFilenameFromDisposition(res.headers.get('content-disposition'));
    return {
      filename: rawName || `wechat_media_${Date.now()}${extFromMime(mimeType)}`,
      mimeType,
      buffer,
    };
  }
  throw new Error('下载企微临时素材失败：重试耗尽');
}

async function sendWecomMessage(payload: Record<string, unknown>): Promise<void> {
  if (!isWecomConfigured()) return;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const token = await getWecomAccessToken(attempt === 1);
      const url = `${CONFIG.WECOM_API_BASE_URL}/cgi-bin/message/send?access_token=${encodeURIComponent(
        token
      )}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentid: CONFIG.WECOM_AGENT_ID,
          ...payload,
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        console.warn(`[wecom] message/send HTTP ${res.status}`);
        return;
      }
      const json: any = await res.json();
      if (json?.errcode === 0) return;
      if (isTokenExpiredErr(json?.errcode) && attempt === 0) {
        cachedToken = null;
        continue;
      }
      console.warn(`[wecom] message/send failed (${json?.errcode}): ${json?.errmsg || 'unknown'}`);
      return;
    } catch (err) {
      console.warn('[wecom] message/send error:', err instanceof Error ? err.message : String(err));
      return;
    }
  }
}

export async function sendWecomText(toUser: string, content: string): Promise<void> {
  await sendWecomMessage({
    touser: toUser,
    msgtype: 'text',
    text: {
      content: truncateUtf8Bytes(content, 2000),
    },
  });
}

export async function sendWecomTextCard(
  toUser: string,
  card: { title: string; description: string; url: string; btntxt?: string }
): Promise<void> {
  const description =
    Buffer.byteLength(card.description, 'utf8') <= 500
      ? card.description
      : truncateUtf8Bytes(card.description, 500);
  await sendWecomMessage({
    touser: toUser,
    msgtype: 'textcard',
    textcard: {
      title: truncateUtf8Bytes(card.title, 120),
      description,
      url: card.url,
      btntxt: card.btntxt || '查看详情',
    },
  });
}

// --- 4. HTTP Callback Handlers ---

export async function handleWecomVerify(c: Context) {
  if (!isWecomConfigured()) {
    return c.json({ error: 'WeCom channel is not configured' }, 404);
  }
  const msgSignature = c.req.query('msg_signature') ?? '';
  const timestamp = c.req.query('timestamp') ?? '';
  const nonce = c.req.query('nonce') ?? '';
  const echostr = c.req.query('echostr') ?? '';
  if (!msgSignature || !timestamp || !nonce || !echostr) {
    return c.text('Forbidden', 403);
  }
  if (!verifyWecomSignature(CONFIG.WECOM_TOKEN, timestamp, nonce, echostr, msgSignature)) {
    return c.text('Forbidden', 403);
  }
  try {
    const plain = decryptWecomMessage(echostr, CONFIG.WECOM_ENCODING_AES_KEY, CONFIG.WECOM_CORP_ID);
    return c.text(plain, 200);
  } catch (err) {
    console.warn('[wecom] verify decrypt failed:', err instanceof Error ? err.message : String(err));
    return c.text('Forbidden', 403);
  }
}

export async function handleWecomCallback(c: Context) {
  if (!isWecomConfigured()) {
    return c.json({ error: 'WeCom channel is not configured' }, 404);
  }
  const msgSignature = c.req.query('msg_signature') ?? '';
  const timestamp = c.req.query('timestamp') ?? '';
  const nonce = c.req.query('nonce') ?? '';
  if (!msgSignature || !timestamp || !nonce) {
    return c.text('Forbidden', 403);
  }

  let rawBody = '';
  try {
    const bytes = await readStreamWithLimit(c.req.raw, MAX_CALLBACK_BODY_BYTES);
    rawBody = new TextDecoder('utf-8').decode(bytes);
  } catch {
    return c.text('Payload Too Large', 413);
  }

  const envelope = parseSimpleWecomXml(rawBody);
  const encrypted = envelope.Encrypt ?? '';
  if (!encrypted) {
    return c.text('Forbidden', 403);
  }
  if (!verifyWecomSignature(CONFIG.WECOM_TOKEN, timestamp, nonce, encrypted, msgSignature)) {
    return c.text('Forbidden', 403);
  }

  let plainXml = '';
  try {
    plainXml = decryptWecomMessage(encrypted, CONFIG.WECOM_ENCODING_AES_KEY, CONFIG.WECOM_CORP_ID);
  } catch (err) {
    console.warn('[wecom] callback decrypt failed:', err instanceof Error ? err.message : String(err));
    return c.text('Forbidden', 403);
  }

  const msg = parseSimpleWecomXml(plainXml);
  const msgType = (msg.MsgType ?? '').toLowerCase();
  const fromUser = (msg.FromUserName ?? '').trim();

  if (msgType === 'event' || !fromUser) {
    return c.text('', 200);
  }

  if (CONFIG.WECOM_ALLOWED_USERS.length > 0 && !CONFIG.WECOM_ALLOWED_USERS.includes(fromUser)) {
    console.warn(`[wecom] Ignored message from unauthorized user: ${fromUser}`);
    return c.text('', 200);
  }

  const dedupKey = (msg.MsgId || `${fromUser}_${msg.CreateTime || Date.now()}_${msgType}`).trim();
  if (!recordWecomMessageIfNew(dedupKey, fromUser, msgType)) {
    return c.text('', 200);
  }

  if (msgType === 'link') {
    const url = (msg.Url ?? '').trim();
    const title = (msg.Title ?? '').trim() || undefined;
    if (!isSafeHttpUrl(url)) {
      markWecomMessageReplied(dedupKey);
      void sendWecomText(fromUser, '无法入库：转发的卡片链接不是有效的 HTTP/HTTPS 地址。');
      return c.text('', 200);
    }
    const job = enqueueUrlJob({ input: url, title });
    bindWecomMessageJob(dedupKey, job.id);
    return c.text('', 200);
  }

  if (msgType === 'text') {
    const content = (msg.Content ?? '').trim();
    if (!content) {
      markWecomMessageReplied(dedupKey);
      return c.text('', 200);
    }
    const tags = extractInlineHashTags(content);
    const extractedUrl = extractUrlFromShareText(content);
    const job = extractedUrl
      ? enqueueUrlJob({ input: content, tags: tags.length > 0 ? tags : undefined })
      : enqueueTextJob({ content, tags: tags.length > 0 ? tags : undefined });
    bindWecomMessageJob(dedupKey, job.id);
    return c.text('', 200);
  }

  if (msgType === 'image' || msgType === 'file') {
    const mediaId = (msg.MediaId ?? '').trim();
    if (!mediaId) {
      markWecomMessageReplied(dedupKey);
      void sendWecomText(fromUser, '无法入库：消息缺少媒体文件标识（MediaId）。');
      return c.text('', 200);
    }
    const fallbackMime = msgType === 'image' ? 'image/jpeg' : 'application/octet-stream';
    queueMicrotask(() => {
      void (async () => {
        try {
          const media = await downloadWecomMedia(mediaId, fallbackMime);
          const job = enqueueFileJob({
            filename: media.filename,
            mimeType: media.mimeType,
            buffer: media.buffer,
          });
          bindWecomMessageJob(dedupKey, job.id);
        } catch (err) {
          markWecomMessageReplied(dedupKey);
          const reason = err instanceof Error ? err.message : String(err);
          await sendWecomText(fromUser, `入库失败（下载${msgType === 'image' ? '图片' : '文件'}出错）：${reason}`);
        }
      })();
    });
    return c.text('', 200);
  }

  markWecomMessageReplied(dedupKey);
  void sendWecomText(fromUser, '暂仅支持转发文章链接、文字、图片与文档文件。');
  return c.text('', 200);
}

// --- 5. Async Job Completion Reply Listener ---

let listenerInitialized = false;

function buildReadyReplyText(doc: DocumentRecord, reused: boolean): string {
  const header = reused ? `已存在（复用）：${doc.title}` : `已归档：${doc.title}`;
  const platformLabel = PLATFORM_LABELS[doc.platform] || doc.platform;
  const tagLine = doc.tags.length > 0 ? doc.tags.map((t) => `#${t}`).join(' ') : '无';
  const lines = [
    header,
    `来源：${platformLabel} · 分类：${doc.category}`,
    `标签：${tagLine}`,
  ];
  if (doc.summary) {
    lines.push('', `摘要：${doc.summary}`);
  }
  if (doc.key_points.length > 0) {
    lines.push('', '要点：');
    for (const pt of doc.key_points.slice(0, 3)) {
      lines.push(`- ${pt}`);
    }
  }
  return lines.join('\n');
}

export function buildReadyReplyCardDescription(doc: DocumentRecord): string {
  const TOTAL_BUDGET = 500;
  const parts: string[] = [];
  let remaining = TOTAL_BUDGET;

  const platformLabel = PLATFORM_LABELS[doc.platform] || doc.platform;
  const tagsPart = doc.tags.length > 0 ? ` · ${doc.tags.slice(0, 4).map((t) => `#${t}`).join(' ')}` : '';
  const metaDiv = wrapCardDiv('gray', `${platformLabel} · ${doc.category}${tagsPart}`, Math.min(140, remaining));
  if (metaDiv) {
    parts.push(metaDiv);
    remaining -= Buffer.byteLength(metaDiv, 'utf8');
  }

  const summaryText = doc.summary.replace(/\s+/g, ' ').trim();
  if (summaryText && remaining > 1) {
    const sepCost = parts.length > 0 ? 1 : 0;
    const summaryCap = doc.key_points.length > 0 ? 220 : remaining - sepCost;
    const summaryDiv = wrapCardDiv('normal', summaryText, Math.min(summaryCap, remaining - sepCost));
    if (summaryDiv) {
      parts.push(summaryDiv);
      remaining -= sepCost + Buffer.byteLength(summaryDiv, 'utf8');
    }
  }

  const rawPoints = doc.key_points
    .slice(0, 2)
    .map((pt) => pt.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (rawPoints.length > 0 && remaining > 1) {
    const sepCost = parts.length > 0 ? 1 : 0;
    const available = remaining - sepCost;
    const pointsPrefix = '<div class="normal">';
    const pointsSuffix = '</div>';
    const overhead = Buffer.byteLength(pointsPrefix, 'utf8') + Buffer.byteLength(pointsSuffix, 'utf8');
    if (available > overhead + 6) {
      let bodyBudget = available - overhead;
      const pointLines: string[] = [];
      for (const pt of rawPoints) {
        const lineSep = pointLines.length > 0 ? 1 : 0;
        const maxLine = Math.min(96, bodyBudget - lineSep);
        if (maxLine < 8) break;
        const formatted = escapeHtmlWithinBytes(`· ${pt}`, maxLine);
        if (!formatted) break;
        pointLines.push(formatted);
        bodyBudget -= lineSep + Buffer.byteLength(formatted, 'utf8');
      }
      if (pointLines.length > 0) {
        parts.push(`${pointsPrefix}${pointLines.join('\n')}${pointsSuffix}`);
      }
    }
  }

  return parts.join('\n');
}

async function handleJobFinished(job: JobRecord): Promise<void> {
  if (job.stage !== 'READY' && job.stage !== 'FAILED') return;
  const target = claimWecomMessageForReply(job.id);
  if (!target) return;

  if (job.stage === 'READY' && job.doc_id) {
    const doc = getDocumentById(job.doc_id);
    if (!doc) return;
    const lastMsg = job.stage_logs[job.stage_logs.length - 1]?.message ?? '';
    const reused = lastMsg.includes('复用已有文档') || lastMsg.includes('命中已有文档');

    if (isSafeHttpUrl(CONFIG.KB_PUBLIC_URL)) {
      const titlePrefix = reused ? '已存在（复用）：' : '已归档：';
      const detailUrl = `${CONFIG.KB_PUBLIC_URL}/?doc=${encodeURIComponent(doc.id)}`;
      await sendWecomTextCard(target.from_user, {
        title: `${titlePrefix}${doc.title}`,
        description: buildReadyReplyCardDescription(doc),
        url: detailUrl,
        btntxt: '查看详情',
      });
    } else {
      await sendWecomText(target.from_user, buildReadyReplyText(doc, reused));
    }
    return;
  }

  const stageLabel = job.error_stage ? STAGE_LABELS[job.error_stage] || job.error_stage : '处理中';
  const reason = job.error_message || job.stage_logs[job.stage_logs.length - 1]?.message || '未知错误';
  await sendWecomText(target.from_user, `入库失败（${stageLabel}）：${reason}`);
}

export function initWecomEventListener(): void {
  if (listenerInitialized) return;
  listenerInitialized = true;
  subscribeEvents((evt) => {
    if (evt.type !== 'job_updated') return;
    if (evt.job.stage !== 'READY' && evt.job.stage !== 'FAILED') return;
    void handleJobFinished(evt.job);
  });
}
