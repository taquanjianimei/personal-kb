import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import {
  DEFAULT_CATEGORIES,
  isSafeHttpUrl,
  type DocStatus,
  type DocumentDetail,
  type ModelTaskRole,
  type ProviderType,
} from '@kb/shared';
import { CONFIG, ensureRuntimeDirs, isWecomConfigured, PATHS } from './config';
import {
  addTagAlias,
  db,
  deleteDocumentRecord,
  deleteJobRecord,
  deleteProvider,
  getDocumentById,
  getJobById,
  getProviderById,
  getStats,
  listDocuments,
  listJobs,
  listModelRoutes,
  listProviders,
  listTags,
  mergeTags,
  setModelRoute,
  toPublicProvider,
  updateDocumentMeta,
  upsertDocument,
  upsertProvider,
} from './db';
import { handleMcpRequest } from './mcp';
import {
  broadcastEvent,
  enqueueClipJob,
  enqueueFileJob,
  enqueueReprocessJob,
  enqueueTextJob,
  enqueueUrlJob,
  recoverInterruptedJobs,
  reindexVaultFromDisk,
  retryJob,
  subscribeEvents,
  waitForActiveJobs,
} from './pipeline';
import { defaultBaseUrlForType, fetchProviderModels, testProviderConnection } from './providers';
import {
  deleteVaultDocument,
  listDocAssets,
  readVaultDocument,
  writeVaultDocument,
} from './vault';
import { handleWecomCallback, handleWecomVerify, initWecomEventListener } from './wecom';

ensureRuntimeDirs();
initWecomEventListener();

export const app = new Hono();

const SESSION_COOKIE = 'kb_session';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const AUTH_RATE_WINDOW_MS = 10 * 60 * 1000;
const AUTH_MAX_FAILURES = 10;
const authFailureStore = new Map<string, number[]>();
const ASSETS_ROOT_PREFIX = PATHS.VAULT_ASSETS_DIR.endsWith(sep)
  ? PATHS.VAULT_ASSETS_DIR
  : PATHS.VAULT_ASSETS_DIR + sep;
const WEB_DIST_PREFIX = CONFIG.WEB_DIST_DIR.endsWith(sep)
  ? CONFIG.WEB_DIST_DIR
  : CONFIG.WEB_DIST_DIR + sep;

function digestToken(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function deriveSessionCookieValue(apiToken: string): string {
  return createHmac('sha256', apiToken).update('personal-kb:session:v1').digest('hex');
}

function safeEqualToken(provided: string): boolean {
  const expected = CONFIG.KB_API_TOKEN;
  if (!expected) return true;
  if (!provided) return false;
  return timingSafeEqual(digestToken(provided), digestToken(expected));
}

function safeEqualSessionCookie(provided: string): boolean {
  const expected = CONFIG.KB_API_TOKEN;
  if (!expected) return true;
  if (!provided) return false;
  const derived = deriveSessionCookieValue(expected);
  return timingSafeEqual(digestToken(provided), digestToken(derived));
}

function getClientKey(c: Context): string {
  const xff = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
  const realIp = c.req.header('x-real-ip')?.trim();
  return xff || realIp || 'local';
}

function checkAuthRateLimit(key: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const recent = (authFailureStore.get(key) ?? []).filter((t) => now - t < AUTH_RATE_WINDOW_MS);
  if (recent.length === 0) {
    authFailureStore.delete(key);
    return { allowed: true, retryAfterSec: 0 };
  }
  authFailureStore.set(key, recent);
  if (recent.length >= AUTH_MAX_FAILURES) {
    const oldest = recent[0]!;
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((AUTH_RATE_WINDOW_MS - (now - oldest)) / 1000)),
    };
  }
  return { allowed: true, retryAfterSec: 0 };
}

function recordAuthFailure(key: string) {
  const now = Date.now();
  const recent = (authFailureStore.get(key) ?? []).filter((t) => now - t < AUTH_RATE_WINDOW_MS);
  recent.push(now);
  authFailureStore.set(key, recent);
}

function clearAuthFailures(key: string) {
  authFailureStore.delete(key);
}

function extractBearerToken(c: Context): string {
  const authHeader = c.req.header('Authorization') || '';
  return authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
}

function isHttpsRequest(c: Context): boolean {
  const forwardedProto = c.req.header('x-forwarded-proto')?.split(',')[0].trim().toLowerCase();
  if (forwardedProto) return forwardedProto === 'https';
  try {
    return new URL(c.req.url).protocol === 'https:';
  } catch {
    return false;
  }
}

function isSameOriginRequest(c: Context): boolean {
  const requestHost = (
    c.req.header('x-forwarded-host')?.split(',')[0].trim() ||
    c.req.header('host') ||
    (() => {
      try {
        return new URL(c.req.url).host;
      } catch {
        return '';
      }
    })()
  ).toLowerCase();
  if (!requestHost) return false;

  const origin = c.req.header('Origin');
  if (origin) {
    try {
      return new URL(origin).host.toLowerCase() === requestHost;
    } catch {
      return false;
    }
  }
  const referer = c.req.header('Referer');
  if (referer) {
    try {
      return new URL(referer).host.toLowerCase() === requestHost;
    } catch {
      return false;
    }
  }
  return false;
}

// Baseline security headers
app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'same-origin');
  c.header('X-Frame-Options', 'DENY');
});

app.use(
  '*',
  cors({
    origin: '*',
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
  })
);

// Session login/logout endpoints for browser cookie auth (supports <img> assets & SSE without ?token=)
app.post('/api/auth/session', async (c) => {
  if (!CONFIG.KB_API_TOKEN) {
    return c.json({ ok: true, auth_required: false });
  }
  const clientKey = getClientKey(c);
  const rate = checkAuthRateLimit(clientKey);
  if (!rate.allowed) {
    c.header('Retry-After', String(rate.retryAfterSec));
    return c.json({ error: `尝试次数过多，请 ${rate.retryAfterSec} 秒后重试` }, 429);
  }
  let token = extractBearerToken(c);
  if (!token) {
    try {
      const body = await c.req.json();
      token = String(body?.token ?? '').trim();
    } catch {
      token = '';
    }
  }
  if (!safeEqualToken(token)) {
    recordAuthFailure(clientKey);
    return c.json({ error: 'Unauthorized: invalid API token' }, 401);
  }
  clearAuthFailures(clientKey);
  setCookie(c, SESSION_COOKIE, deriveSessionCookieValue(CONFIG.KB_API_TOKEN), {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
    secure: isHttpsRequest(c),
  });
  return c.json({ ok: true, auth_required: true });
});

app.delete('/api/auth/session', (c) => {
  deleteCookie(c, SESSION_COOKIE, {
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttpsRequest(c),
  });
  return c.json({ ok: true });
});

// Bearer token or HttpOnly session cookie protection for API & MCP when KB_API_TOKEN is set
app.use('/api/*', async (c, next) => {
  if (!CONFIG.KB_API_TOKEN) return next();
  if (
    c.req.path === '/api/health' ||
    c.req.path === '/api/auth/session' ||
    c.req.path === '/api/channels/wecom/callback'
  ) {
    return next();
  }
  const bearer = extractBearerToken(c);
  if (bearer) {
    if (!safeEqualToken(bearer)) {
      return c.json({ error: 'Unauthorized: invalid API token' }, 401);
    }
    return next();
  }
  const cookieToken = getCookie(c, SESSION_COOKIE) || '';
  if (!safeEqualSessionCookie(cookieToken)) {
    return c.json({ error: 'Unauthorized: invalid or missing API token' }, 401);
  }
  if (!SAFE_METHODS.has(c.req.method) && !isSameOriginRequest(c)) {
    return c.json({ error: 'Forbidden: cross-origin state-changing request' }, 403);
  }
  return next();
});

app.use('/mcp', async (c, next) => {
  if (!CONFIG.KB_API_TOKEN) return next();
  if (!safeEqualToken(extractBearerToken(c))) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  return next();
});

// --- Health & Stats ---

app.get('/api/health', (c) => {
  const base = {
    ok: true,
    version: '0.1.0',
    auth_required: Boolean(CONFIG.KB_API_TOKEN),
    wecom_enabled: isWecomConfigured(),
  };
  return c.json(CONFIG.KB_API_TOKEN ? base : { ...base, vault_dir: PATHS.VAULT_DIR });
});

app.get('/api/stats', (c) =>
  c.json({
    ...getStats(),
    default_categories: DEFAULT_CATEGORIES,
  })
);

// --- Documents CRUD ---

app.get('/api/documents', (c) => {
  const res = listDocuments({
    q: c.req.query('q'),
    status: c.req.query('status'),
    category: c.req.query('category'),
    platform: c.req.query('platform'),
    tag: c.req.query('tag'),
    limit: c.req.query('limit') ? Number(c.req.query('limit')) : 50,
    offset: c.req.query('offset') ? Number(c.req.query('offset')) : 0,
  });
  return c.json(res);
});

app.get('/api/documents/:id', (c) => {
  const id = c.req.param('id');
  const doc = getDocumentById(id);
  if (!doc) return c.json({ error: '文档不存在' }, 404);
  const vault = readVaultDocument(doc.file_path);
  const assets = listDocAssets(doc.id);
  const detail: DocumentDetail = {
    ...doc,
    raw_markdown: vault?.raw ?? '',
    personal_notes: vault?.parsed?.personal_notes ?? '',
    body_markdown: vault?.parsed?.body_markdown ?? '',
    assets,
  };
  return c.json(detail);
});

app.patch('/api/documents/:id', async (c) => {
  const id = c.req.param('id');
  const existing = getDocumentById(id);
  if (!existing) return c.json({ error: '文档不存在' }, 404);
  const body = await c.req.json();
  const vault = readVaultDocument(existing.file_path);
  const nextBodyMarkdown =
    typeof body.body_markdown === 'string' ? body.body_markdown : vault?.parsed?.body_markdown;
  const personalNotes = vault?.parsed?.personal_notes ?? '';

  const updated = updateDocumentMeta(id, {
    title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : undefined,
    status: ['inbox', 'reading', 'archived'].includes(body.status)
      ? (body.status as DocStatus)
      : undefined,
    category: typeof body.category === 'string' ? body.category.trim() : undefined,
    summary: typeof body.summary === 'string' ? body.summary.trim() : undefined,
    key_points: Array.isArray(body.key_points) ? body.key_points.map(String) : undefined,
    tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
    bodyForFts:
      nextBodyMarkdown !== undefined ? `${personalNotes}\n${nextBodyMarkdown}` : undefined,
  });

  if (updated) {
    if (vault?.parsed) {
      writeVaultDocument(updated.file_path, {
        ...vault.parsed,
        title: updated.title,
        status: updated.status,
        category: updated.category,
        summary: updated.summary,
        key_points: updated.key_points,
        tags: updated.tags,
        body_markdown: nextBodyMarkdown ?? vault.parsed.body_markdown,
        updated_at: updated.updated_at,
      });
    }
    broadcastEvent({ type: 'document_updated', doc: updated });
  }
  return c.json(updated);
});

app.put('/api/documents/:id/notes', async (c) => {
  const id = c.req.param('id');
  const existing = getDocumentById(id);
  if (!existing) return c.json({ error: '文档不存在' }, 404);
  const body = await c.req.json();
  const notes = String(body.personal_notes ?? '');
  const vault = readVaultDocument(existing.file_path);
  if (!vault?.parsed) return c.json({ error: '未找到 Vault 文件' }, 404);

  const now = new Date().toISOString();
  writeVaultDocument(existing.file_path, {
    ...vault.parsed,
    personal_notes: notes,
    updated_at: now,
  });

  upsertDocument({
    ...existing,
    updated_at: now,
    bodyForFts: `${notes}\n${vault.parsed.body_markdown}`,
  });

  const updated = getDocumentById(id)!;
  broadcastEvent({ type: 'document_updated', doc: updated });
  return c.json({ ok: true, personal_notes: notes, updated_at: now });
});

app.post('/api/documents/:id/reprocess', async (c) => {
  const id = c.req.param('id');
  let body: any = {};
  try {
    body = await c.req.json();
  } catch {
    body = {};
  }
  try {
    const job = enqueueReprocessJob(id, {
      providerId: body.provider_id,
      model: body.model,
    });
    return c.json(job, 202);
  } catch (err: any) {
    const msg = String(err?.message ?? err);
    return c.json({ error: msg }, msg === '文档不存在' ? 404 : 400);
  }
});

app.delete('/api/documents/:id', (c) => {
  const id = c.req.param('id');
  const existing = getDocumentById(id);
  if (!existing) return c.json({ error: '文档不存在' }, 404);
  deleteVaultDocument(existing.file_path, existing.id);
  deleteDocumentRecord(existing.id);
  broadcastEvent({ type: 'document_deleted', doc_id: existing.id });
  return c.json({ ok: true, id });
});

// --- Ingestion Endpoints ---

app.post('/api/ingest/url', async (c) => {
  const body = await c.req.json();
  const input = String(body.input ?? body.url ?? '').trim();
  if (!input) return c.json({ error: '请提供链接或分享文案' }, 400);
  const job = enqueueUrlJob({
    input,
    title: body.title ? String(body.title) : undefined,
    tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
    category: body.category ? String(body.category) : undefined,
    force: Boolean(body.force),
  });
  return c.json(job, 202);
});

app.post('/api/ingest/text', async (c) => {
  const body = await c.req.json();
  const content = String(body.content ?? '').trim();
  if (!content) return c.json({ error: '文本内容不能为空' }, 400);
  const job = enqueueTextJob({
    title: body.title ? String(body.title) : undefined,
    content,
    platform: body.platform,
    tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
    category: body.category ? String(body.category) : undefined,
  });
  return c.json(job, 202);
});

app.post('/api/ingest/clip', async (c) => {
  const body = await c.req.json();
  const url = String(body.url ?? '').trim();
  if (!url) return c.json({ error: '缺少页面 URL' }, 400);
  if (!isSafeHttpUrl(url)) {
    return c.json({ error: '页面 URL 必须以 http:// 或 https:// 开头' }, 400);
  }
  const job = enqueueClipJob({
    url,
    title: body.title ? String(body.title) : undefined,
    author: body.author ? String(body.author) : undefined,
    html: body.html ? String(body.html) : undefined,
    markdown: body.markdown ? String(body.markdown) : undefined,
    text: body.text ? String(body.text) : undefined,
    images: Array.isArray(body.images) ? body.images.map(String) : undefined,
    published_at: body.published_at ? String(body.published_at) : undefined,
    tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
    category: body.category ? String(body.category) : undefined,
    force: Boolean(body.force),
  });
  return c.json(job, 202);
});

app.post('/api/ingest/file', async (c) => {
  const form = await c.req.formData();
  const file = form.get('file');
  if (!file || !(file instanceof File)) {
    return c.json({ error: '请上传文件字段 file' }, 400);
  }
  if (file.size > CONFIG.MAX_UPLOAD_BYTES) {
    return c.json(
      { error: `文件体积超过上限 (${Math.round(CONFIG.MAX_UPLOAD_BYTES / 1024 / 1024)}MB)` },
      413
    );
  }
  const tagsRaw = String(form.get('tags') ?? '').trim();
  const tags = tagsRaw
    ? tagsRaw
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;
  const category = String(form.get('category') ?? '').trim() || undefined;
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength > CONFIG.MAX_UPLOAD_BYTES) {
    return c.json(
      { error: `文件体积超过上限 (${Math.round(CONFIG.MAX_UPLOAD_BYTES / 1024 / 1024)}MB)` },
      413
    );
  }
  const job = enqueueFileJob({
    filename: file.name,
    mimeType: file.type || 'application/octet-stream',
    buffer: bytes,
    tags,
    category,
  });
  return c.json(job, 202);
});

// --- Jobs & Real-time SSE ---

app.get('/api/jobs', (c) => {
  const limit = c.req.query('limit') ? Number(c.req.query('limit')) : 40;
  return c.json({ items: listJobs(limit) });
});

app.get('/api/jobs/:id', (c) => {
  const job = getJobById(c.req.param('id'));
  if (!job) return c.json({ error: '任务不存在' }, 404);
  return c.json(job);
});

app.post('/api/jobs/:id/retry', (c) => {
  try {
    const job = retryJob(c.req.param('id'));
    return c.json(job, 202);
  } catch (err: any) {
    return c.json({ error: String(err?.message ?? err) }, 404);
  }
});

app.delete('/api/jobs/:id', (c) => {
  const id = c.req.param('id');
  const job = getJobById(id);
  if (!job) return c.json({ error: '任务不存在' }, 404);
  if (job.stage !== 'READY' && job.stage !== 'FAILED') {
    return c.json({ error: '运行中的任务暂不支持删除' }, 400);
  }
  deleteJobRecord(id);
  broadcastEvent({ type: 'job_deleted', job_id: id });
  return c.json({ ok: true, id });
});

app.get('/api/events', (c) =>
  streamSSE(c, async (stream) => {
    await stream.writeSSE({
      event: 'connected',
      data: JSON.stringify({ at: new Date().toISOString() }),
    });

    const unsub = subscribeEvents((evt) => {
      void stream.writeSSE({
        event: evt.type,
        data: JSON.stringify(evt),
      });
    });

    const heartbeat = setInterval(() => {
      void stream.writeSSE({
        event: 'ping',
        data: JSON.stringify({ at: new Date().toISOString() }),
      });
    }, 25000);

    await new Promise<void>((resolveDone) => {
      stream.onAbort(() => {
        clearInterval(heartbeat);
        unsub();
        resolveDone();
      });
    });
  })
);

// --- Tags Governance ---

app.get('/api/tags', (c) => c.json({ items: listTags() }));

app.post('/api/tags/alias', async (c) => {
  const body = await c.req.json();
  try {
    addTagAlias(String(body.alias ?? ''), String(body.target ?? ''));
    return c.json({ ok: true, items: listTags() });
  } catch (err: any) {
    return c.json({ error: String(err?.message ?? err) }, 400);
  }
});

app.post('/api/tags/merge', async (c) => {
  const body = await c.req.json();
  try {
    const res = mergeTags(String(body.source ?? ''), String(body.target ?? ''));
    // Sync affected vault frontmatter files
    for (const docId of res.affectedDocIds) {
      const doc = getDocumentById(docId);
      if (!doc) continue;
      const vault = readVaultDocument(doc.file_path);
      if (vault?.parsed) {
        writeVaultDocument(doc.file_path, {
          ...vault.parsed,
          tags: doc.tags,
          updated_at: new Date().toISOString(),
        });
      }
    }
    return c.json({ ok: true, affected: res.affectedDocIds.length, items: listTags() });
  } catch (err: any) {
    return c.json({ error: String(err?.message ?? err) }, 400);
  }
});

// --- Providers & Model Routing ---

app.get('/api/providers', (c) => {
  const providers = listProviders().map(toPublicProvider);
  const routes = listModelRoutes();
  return c.json({ providers, routes });
});

app.post('/api/providers', async (c) => {
  const body = await c.req.json();
  const type = body.type as ProviderType;
  if (!['openai-compatible', 'anthropic', 'gemini', 'ollama'].includes(type)) {
    return c.json({ error: '不支持的 Provider 类型' }, 400);
  }
  const id = String(body.id || `prov_${randomUUID().replace(/-/g, '').slice(0, 8)}`);
  const baseUrl = String(body.base_url || defaultBaseUrlForType(type)).trim();
  if (!isSafeHttpUrl(baseUrl)) {
    return c.json({ error: 'Base URL 必须为有效的 http:// 或 https:// 地址' }, 400);
  }
  const saved = upsertProvider({
    id,
    name: String(body.name || type).trim(),
    type,
    base_url: baseUrl,
    api_key: typeof body.api_key === 'string' ? body.api_key.trim() : undefined,
    enabled: body.enabled !== undefined ? Boolean(body.enabled) : true,
    default_model: body.default_model ? String(body.default_model).trim() : null,
    models_cache: Array.isArray(body.models_cache) ? body.models_cache.map(String) : undefined,
  });
  return c.json(toPublicProvider(saved));
});

app.delete('/api/providers/:id', (c) => {
  deleteProvider(c.req.param('id'));
  return c.json({ ok: true });
});

app.post('/api/providers/models', async (c) => {
  const body = await c.req.json();
  const type = body.type as ProviderType;
  if (!['openai-compatible', 'anthropic', 'gemini', 'ollama'].includes(type)) {
    return c.json({ error: '不支持的 Provider 类型' }, 400);
  }
  const baseUrl = String(body.base_url || defaultBaseUrlForType(type)).trim();
  if (!isSafeHttpUrl(baseUrl)) {
    return c.json({ error: 'Base URL 必须为有效的 http:// 或 https:// 地址' }, 400);
  }
  let apiKey = typeof body.api_key === 'string' ? body.api_key.trim() : '';
  if (!apiKey && body.provider_id) {
    const existing = getProviderById(String(body.provider_id));
    if (existing?.api_key) apiKey = existing.api_key;
  }
  const now = new Date().toISOString();
  try {
    const models = await fetchProviderModels({
      id: body.provider_id ? String(body.provider_id) : 'preview',
      name: String(body.name || type).trim(),
      type,
      base_url: baseUrl,
      api_key: apiKey,
      enabled: true,
      default_model: null,
      models_cache: [],
      created_at: now,
      updated_at: now,
    });
    return c.json({ models });
  } catch (err: any) {
    return c.json({ error: String(err?.message ?? err) }, 400);
  }
});

app.post('/api/providers/:id/models', async (c) => {
  const provider = getProviderById(c.req.param('id'));
  if (!provider) return c.json({ error: 'Provider 不存在' }, 404);
  try {
    const models = await fetchProviderModels(provider);
    const ids = models.map((m) => m.id);
    const updated = upsertProvider({
      id: provider.id,
      name: provider.name,
      type: provider.type,
      base_url: provider.base_url,
      default_model: provider.default_model || ids[0] || null,
      models_cache: ids,
    });
    return c.json({ models, provider: toPublicProvider(updated) });
  } catch (err: any) {
    return c.json({ error: String(err?.message ?? err) }, 400);
  }
});

app.post('/api/providers/:id/test', async (c) => {
  const provider = getProviderById(c.req.param('id'));
  if (!provider) return c.json({ error: 'Provider 不存在' }, 404);
  let body: any = {};
  try {
    body = await c.req.json();
  } catch {
    body = {};
  }
  try {
    const result = await testProviderConnection(provider, body.model ? String(body.model) : undefined);
    return c.json(result);
  } catch (err: any) {
    return c.json({ error: String(err?.message ?? err) }, 400);
  }
});

app.put('/api/routes', async (c) => {
  const body = await c.req.json();
  const routes: Array<{ role: ModelTaskRole; provider_id: string | null; model: string | null }> =
    Array.isArray(body.routes) ? body.routes : [];
  for (const r of routes) {
    if (['summary_model', 'tagging_model', 'vision_model', 'embedding_model'].includes(r.role)) {
      setModelRoute(r.role, r.provider_id ?? null, r.model ?? null);
    }
  }
  return c.json({ routes: listModelRoutes() });
});

// --- Vault Operations & Assets ---

app.post('/api/vault/reindex', (c) => {
  const result = reindexVaultFromDisk();
  return c.json({ ok: true, ...result });
});

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

app.get('/api/assets/:docId/:filename', (c) => {
  const docId = c.req.param('docId').replace(/[^a-zA-Z0-9_-]/g, '');
  const filename = c.req.param('filename').replace(/[/\\]/g, '');
  if (!docId || !filename || filename === '.' || filename === '..' || filename.includes('..')) {
    return c.text('Not Found', 404);
  }
  const full = resolve(PATHS.VAULT_ASSETS_DIR, docId, filename);
  if (!full.startsWith(ASSETS_ROOT_PREFIX) || !existsSync(full) || !statSync(full).isFile()) {
    return c.text('Not Found', 404);
  }
  const bytes = readFileSync(full);
  const ext = extname(full).toLowerCase();
  const ct = MIME_BY_EXT[ext] || 'application/octet-stream';
  const headers: Record<string, string> = {
    'Content-Type': ct,
    'Cache-Control': CONFIG.KB_API_TOKEN ? 'private, max-age=86400' : 'public, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
  };
  if (ext === '.html' || ext === '.htm' || ext === '.svg') {
    headers['Content-Security-Policy'] = "default-src 'none'; sandbox";
    headers['Content-Disposition'] = 'attachment';
  }
  return new Response(bytes, { headers });
});

// --- WeCom Personal Sharing Callback ---

app.get('/api/channels/wecom/callback', (c) => handleWecomVerify(c));
app.post('/api/channels/wecom/callback', (c) => handleWecomCallback(c));

// --- Built-in MCP Server ---

app.post('/mcp', (c) => handleMcpRequest(c));
app.all('/mcp', (c) => {
  c.header('Allow', 'POST');
  return c.json({ error: 'Method Not Allowed: MCP endpoint accepts POST JSON-RPC requests' }, 405);
});

// Ensure unknown /api/* endpoints return 404 JSON instead of falling through to SPA index.html
app.all('/api/*', (c) => c.json({ error: 'API 端点不存在' }, 404));

// --- Static Web UI / PWA Hosting ---

app.get('*', (c) => {
  if (!existsSync(CONFIG.WEB_DIST_DIR)) {
    return c.text(
      'Personal KB API server is running. Build web UI with `bun run build` or run `bun run dev:web`.',
      200
    );
  }
  const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
  const candidate = resolve(CONFIG.WEB_DIST_DIR, reqPath.replace(/^\/+/, ''));
  if (candidate.startsWith(WEB_DIST_PREFIX) && existsSync(candidate) && statSync(candidate).isFile()) {
    const ext = extname(candidate).toLowerCase();
    if (ext) {
      return new Response(readFileSync(candidate), {
        headers: {
          'Content-Type': MIME_BY_EXT[ext] || 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
  }
  const indexFile = join(CONFIG.WEB_DIST_DIR, 'index.html');
  if (existsSync(indexFile)) {
    return new Response(readFileSync(indexFile), {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }
  return c.text('Not Found', 404);
});

if (import.meta.main) {
  const recovered = recoverInterruptedJobs();
  if (recovered.resumed > 0 || recovered.markedFailed > 0) {
    console.log(
      `[personal-kb] Recovered jobs on startup: resumed=${recovered.resumed}, markedFailed=${recovered.markedFailed}`
    );
  }
  if (CONFIG.KB_API_TOKEN === 'change-me-to-a-strong-random-token') {
    console.warn('[personal-kb] WARNING: KB_API_TOKEN is still using the example placeholder! Please replace it.');
  }

  const server = Bun.serve({
    port: CONFIG.PORT,
    hostname: CONFIG.HOST,
    fetch: app.fetch,
    idleTimeout: 180,
  });
  console.log(`[personal-kb] Server listening on ${server.hostname}:${server.port}`);
  console.log(`[personal-kb] Vault directory: ${PATHS.VAULT_DIR}`);
  console.log(`[personal-kb] SQLite database: ${PATHS.DB_PATH}`);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[personal-kb] Received ${signal}, draining active jobs before shutdown...`);
    server.stop();
    await waitForActiveJobs(10000);
    try {
      db.close(false);
    } catch {
      // ignore
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}
