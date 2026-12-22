import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import {
  detectPlatform,
  extractUrlFromShareText,
  isSafeHttpUrl,
  normalizeUrl,
  type DocumentRecord,
  type IngestClipPayload,
  type IngestTextPayload,
  type IngestUrlPayload,
  type JobRecord,
  type JobStage,
  type Platform,
  type SourceType,
} from '@kb/shared';
import { PATHS } from './config';
import {
  compactJobPayload,
  createJobRecord,
  deleteDocumentRecord,
  findDocumentByCanonicalUrl,
  getDocumentById,
  getJobById,
  getJobRow,
  getTopTags,
  listAllDocumentIds,
  listIncompleteJobs,
  resolveCanonicalTagName,
  updateJobStage,
  upsertDocument,
} from './db';
import { fetchWebContent, htmlToArticle, localizeMarkdownAssets } from './fetcher';
import { parseUploadedFile } from './fileParser';
import { analyzeImagesWithVision, enrichContentWithAI, heuristicFallbackEnrich } from './providers';
import {
  buildRelativeDocPath,
  deleteVaultDocument,
  readVaultDocument,
  saveDocAsset,
  walkVaultMarkdownFiles,
  writeVaultDocument,
} from './vault';

export type SSEEvent =
  | { type: 'job_updated'; job: JobRecord }
  | { type: 'job_deleted'; job_id: string }
  | { type: 'document_updated'; doc: DocumentRecord }
  | { type: 'document_deleted'; doc_id: string }
  | { type: 'ping'; at: string };

type Listener = (event: SSEEvent) => void;
const listeners = new Set<Listener>();

export function subscribeEvents(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function broadcastEvent(event: SSEEvent) {
  for (const fn of listeners) {
    try {
      fn(event);
    } catch {
      // Ignore broken client listeners
    }
  }
}

function makeId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function sha256(text: string): string {
  return 'sha256:' + createHash('sha256').update(text).digest('hex').slice(0, 24);
}

function transition(
  jobId: string,
  stage: JobStage,
  message: string,
  extra?: Parameters<typeof updateJobStage>[3]
): JobRecord | null {
  const updated = updateJobStage(jobId, stage, message, extra);
  if (updated) {
    broadcastEvent({ type: 'job_updated', job: updated });
  }
  return updated;
}

interface InternalJobPayload {
  kind: 'url' | 'text' | 'clip' | 'file' | 'reprocess';
  urlPayload?: IngestUrlPayload;
  textPayload?: IngestTextPayload;
  clipPayload?: IngestClipPayload;
  filePayload?: {
    filename: string;
    mimeType: string;
    tempPath?: string;
    base64?: string;
    tags?: string[];
    category?: string;
  };
  reprocessPayload?: {
    docId: string;
    providerId?: string;
    model?: string;
  };
}

const TMP_UPLOADS_PREFIX = PATHS.TMP_UPLOADS_DIR.endsWith(sep)
  ? PATHS.TMP_UPLOADS_DIR
  : PATHS.TMP_UPLOADS_DIR + sep;

function safeRemoveTempUpload(tempPath?: string) {
  if (!tempPath) return;
  try {
    const resolved = resolve(tempPath);
    if (resolved.startsWith(TMP_UPLOADS_PREFIX) && existsSync(resolved)) {
      rmSync(resolved, { force: true });
    }
  } catch {
    // ignore cleanup failure
  }
}

const MAX_CONCURRENT_JOBS = 3;
const pendingJobQueue: string[] = [];
const queuedJobIds = new Set<string>();
const runningJobIds = new Set<string>();
const idleWaiters: Array<() => void> = [];

function notifyIfIdle() {
  if (runningJobIds.size === 0 && pendingJobQueue.length === 0) {
    while (idleWaiters.length > 0) {
      idleWaiters.shift()?.();
    }
  }
}

function drainJobQueue() {
  while (runningJobIds.size < MAX_CONCURRENT_JOBS && pendingJobQueue.length > 0) {
    const nextId = pendingJobQueue.shift()!;
    queuedJobIds.delete(nextId);
    if (runningJobIds.has(nextId)) continue;
    runningJobIds.add(nextId);
    void runJob(nextId).finally(() => {
      runningJobIds.delete(nextId);
      drainJobQueue();
      notifyIfIdle();
    });
  }
}

function scheduleJob(jobId: string) {
  if (runningJobIds.has(jobId) || queuedJobIds.has(jobId)) return;
  queuedJobIds.add(jobId);
  pendingJobQueue.push(jobId);
  queueMicrotask(drainJobQueue);
}

export function recoverInterruptedJobs(): { resumed: number; markedFailed: number } {
  const incomplete = listIncompleteJobs();
  let resumed = 0;
  let markedFailed = 0;
  for (const job of incomplete) {
    if (job.stage === 'QUEUED') {
      scheduleJob(job.id);
      resumed += 1;
    } else {
      transition(job.id, 'FAILED', '服务重启导致任务中断，可点击重试继续处理', {
        error_stage: job.stage,
        error_message: '服务重启导致任务中断，可点击重试继续处理',
      });
      markedFailed += 1;
    }
  }
  return { resumed, markedFailed };
}

export async function waitForActiveJobs(timeoutMs = 10000): Promise<void> {
  if (runningJobIds.size === 0 && pendingJobQueue.length === 0) return;
  await new Promise<void>((resolveDone) => {
    const timer = setTimeout(resolveDone, timeoutMs);
    idleWaiters.push(() => {
      clearTimeout(timer);
      resolveDone();
    });
  });
}

export function enqueueUrlJob(payload: IngestUrlPayload): JobRecord {
  const id = makeId('job');
  const job = createJobRecord({
    id,
    input_type: 'web',
    input_preview: payload.input,
    input_payload: { kind: 'url', urlPayload: payload } satisfies InternalJobPayload,
  });
  broadcastEvent({ type: 'job_updated', job });
  scheduleJob(id);
  return job;
}

export function enqueueTextJob(payload: IngestTextPayload): JobRecord {
  const id = makeId('job');
  const job = createJobRecord({
    id,
    input_type: 'text',
    input_preview: payload.title || payload.content.slice(0, 80),
    input_payload: { kind: 'text', textPayload: payload } satisfies InternalJobPayload,
  });
  broadcastEvent({ type: 'job_updated', job });
  scheduleJob(id);
  return job;
}

export function enqueueClipJob(payload: IngestClipPayload): JobRecord {
  const id = makeId('job');
  const job = createJobRecord({
    id,
    input_type: 'clip',
    input_preview: payload.title || payload.url,
    input_payload: { kind: 'clip', clipPayload: payload } satisfies InternalJobPayload,
  });
  broadcastEvent({ type: 'job_updated', job });
  scheduleJob(id);
  return job;
}

export function enqueueFileJob(params: {
  filename: string;
  mimeType: string;
  buffer: Uint8Array;
  tags?: string[];
  category?: string;
}): JobRecord {
  const id = makeId('job');
  mkdirSync(PATHS.TMP_UPLOADS_DIR, { recursive: true });
  const tempPath = join(PATHS.TMP_UPLOADS_DIR, `${id}.bin`);
  writeFileSync(tempPath, params.buffer);
  const job = createJobRecord({
    id,
    input_type: 'file',
    input_preview: params.filename,
    input_payload: {
      kind: 'file',
      filePayload: {
        filename: params.filename,
        mimeType: params.mimeType,
        tempPath,
        tags: params.tags,
        category: params.category,
      },
    } satisfies InternalJobPayload,
  });
  broadcastEvent({ type: 'job_updated', job });
  scheduleJob(id);
  return job;
}

export function enqueueReprocessJob(
  docId: string,
  options?: { providerId?: string; model?: string }
): JobRecord {
  const existing = getDocumentById(docId);
  if (!existing) throw new Error('文档不存在');
  const vault = readVaultDocument(existing.file_path);
  if (!vault?.parsed) throw new Error('未找到对应的 Vault Markdown 源文件');

  const id = makeId('job');
  const job = createJobRecord({
    id,
    doc_id: existing.id,
    input_type: 'reprocess',
    input_preview: `重解析：${existing.title}`,
    input_payload: {
      kind: 'reprocess',
      reprocessPayload: {
        docId: existing.id,
        providerId: options?.providerId || undefined,
        model: options?.model || undefined,
      },
    } satisfies InternalJobPayload,
  });
  broadcastEvent({ type: 'job_updated', job });
  scheduleJob(id);
  return job;
}

export function retryJob(jobId: string): JobRecord {
  const existing = getJobById(jobId);
  if (!existing) throw new Error('任务不存在');
  const updated = transition(jobId, 'QUEUED', '手动触发重试', {
    error_stage: null,
    error_message: null,
    increment_retry: true,
  })!;
  scheduleJob(jobId);
  return updated;
}

export async function runJob(jobId: string): Promise<void> {
  const row = getJobRow(jobId);
  if (!row) return;

  let currentStage: JobStage = 'NORMALIZED';
  let payload: InternalJobPayload;
  try {
    payload = JSON.parse(row.input_payload) as InternalJobPayload;
  } catch {
    transition(jobId, 'FAILED', '任务载荷 JSON 损坏', {
      error_stage: 'QUEUED',
      error_message: '任务载荷 JSON 损坏',
    });
    return;
  }

  let createdFreshDocId: string | null = null;
  try {
    if (payload.kind === 'reprocess' && payload.reprocessPayload) {
      const rp = payload.reprocessPayload;
      currentStage = 'AI_ENRICHING';
      const e0 = Date.now();
      const modelHint = rp.model || rp.providerId ? `（指定: ${rp.model || rp.providerId}）` : '';
      transition(jobId, 'AI_ENRICHING', `正在调用大模型重新提炼摘要、要点与标签...${modelHint}`, {
        doc_id: rp.docId,
      });
      const updated = await reprocessDocumentWithAI(rp.docId, {
        providerId: rp.providerId,
        model: rp.model,
      });
      currentStage = 'INDEXING';
      transition(
        jobId,
        'READY',
        `重新解析完成（模型: ${updated.summary_model || '默认'}，分类: ${updated.category}，标签: ${updated.tags.join(', ')}）`,
        {
          doc_id: updated.id,
          durationMs: Date.now() - e0,
        }
      );
      return;
    }

    const now = new Date().toISOString();
    let docId = makeId('doc');
    createdFreshDocId = docId;
    let sourceType: SourceType = 'text';
    let platform: Platform = 'manual';
    let canonicalUrl: string | null = null;
    let title = '';
    let author: string | null = null;
    let publishedAt: string | null = null;
    let bodyMarkdown = '';
    let extraImages: string[] = [];
    let uploadedVisionImages: Array<{ mime: string; data: string }> = [];
    let preferredTags: string[] = [];
    let preferredCategory: string | undefined;
    let existingDoc: DocumentRecord | null = null;
    let preservedNotes = '';

    // 1. NORMALIZED & FETCHING
    if (payload.kind === 'url' && payload.urlPayload) {
      sourceType = 'web';
      preferredTags = payload.urlPayload.tags ?? [];
      preferredCategory = payload.urlPayload.category;
      const t0 = Date.now();
      const extracted = extractUrlFromShareText(payload.urlPayload.input);
      if (!extracted) {
        throw new Error('未能从输入文本中识别出有效的 HTTP(S) 链接');
      }
      canonicalUrl = normalizeUrl(extracted);
      transition(jobId, 'NORMALIZED', `提取并规范化链接: ${canonicalUrl}`, {
        durationMs: Date.now() - t0,
      });

      existingDoc = findDocumentByCanonicalUrl(canonicalUrl);
      if (existingDoc && !payload.urlPayload.force) {
        transition(jobId, 'READY', `链接已存在，复用已有文档 (${existingDoc.id})`, {
          doc_id: existingDoc.id,
        });
        return;
      }
      if (existingDoc) {
        docId = existingDoc.id;
        createdFreshDocId = null;
        preservedNotes = readVaultDocument(existingDoc.file_path)?.parsed?.personal_notes ?? '';
      }

      currentStage = 'FETCHING';
      const f0 = Date.now();
      transition(jobId, 'FETCHING', '正在抓取网页并提取正文...');
      const fetched = await fetchWebContent(extracted);
      canonicalUrl = fetched.canonical_url;

      // Re-check canonical URL after short-link redirect
      if (!existingDoc) {
        const afterRedirect = findDocumentByCanonicalUrl(canonicalUrl);
        if (afterRedirect && !payload.urlPayload.force) {
          transition(jobId, 'READY', `短链展开后命中已有文档 (${afterRedirect.id})`, {
            doc_id: afterRedirect.id,
          });
          return;
        }
        if (afterRedirect) {
          existingDoc = afterRedirect;
          docId = afterRedirect.id;
          createdFreshDocId = null;
          preservedNotes = readVaultDocument(afterRedirect.file_path)?.parsed?.personal_notes ?? '';
        }
      }

      platform = fetched.platform;
      title = payload.urlPayload.title || fetched.title;
      author = fetched.author;
      publishedAt = fetched.published_at;
      bodyMarkdown = fetched.markdown;
      extraImages = fetched.extracted_images;
      transition(jobId, 'FETCHING', `正文提取完成（${bodyMarkdown.length} 字，平台: ${platform}）`, {
        durationMs: Date.now() - f0,
      });
    } else if (payload.kind === 'clip' && payload.clipPayload) {
      sourceType = 'clip';
      const clip = payload.clipPayload;
      if (!isSafeHttpUrl(clip.url)) {
        throw new Error('剪藏链接仅支持 http:// 或 https:// 协议');
      }
      preferredTags = clip.tags ?? [];
      preferredCategory = clip.category;
      canonicalUrl = normalizeUrl(clip.url);
      platform = detectPlatform(canonicalUrl);
      transition(jobId, 'NORMALIZED', `接收浏览器剪藏内容 (${platform})`);

      existingDoc = findDocumentByCanonicalUrl(canonicalUrl);
      if (existingDoc) {
        docId = existingDoc.id;
        createdFreshDocId = null;
        preservedNotes = readVaultDocument(existingDoc.file_path)?.parsed?.personal_notes ?? '';
      }

      currentStage = 'FETCHING';
      const f0 = Date.now();
      if (clip.markdown && clip.markdown.trim().length > 20) {
        bodyMarkdown = clip.markdown.trim();
        title = clip.title || canonicalUrl;
        author = clip.author ?? null;
        publishedAt = clip.published_at ?? null;
      } else if (clip.html) {
        const art = htmlToArticle(clip.html, canonicalUrl, clip.title);
        bodyMarkdown = art.markdown || clip.text || '';
        title = clip.title || art.title;
        author = clip.author || art.author;
        publishedAt = clip.published_at || art.published_at;
        extraImages = [...(clip.images ?? []), ...art.images];
      } else {
        bodyMarkdown = clip.text || '';
        title = clip.title || canonicalUrl;
        author = clip.author ?? null;
        publishedAt = clip.published_at ?? null;
      }
      extraImages = Array.from(new Set([...(clip.images ?? []), ...extraImages]));
      transition(jobId, 'FETCHING', `剪藏 DOM 解析完成（${bodyMarkdown.length} 字）`, {
        durationMs: Date.now() - f0,
      });
    } else if (payload.kind === 'text' && payload.textPayload) {
      sourceType = 'text';
      const tp = payload.textPayload;
      preferredTags = tp.tags ?? [];
      preferredCategory = tp.category;
      platform = tp.platform || 'manual';
      title = tp.title?.trim() || tp.content.trim().split(/\r?\n/)[0].replace(/^#+\s*/, '').slice(0, 48) || '纯文本笔记';
      bodyMarkdown = tp.content.trim();
      transition(jobId, 'NORMALIZED', `纯文本输入就绪（${bodyMarkdown.length} 字）`);
    } else if (payload.kind === 'file' && payload.filePayload) {
      sourceType = 'file';
      const fp = payload.filePayload;
      preferredTags = fp.tags ?? [];
      preferredCategory = fp.category;
      transition(jobId, 'NORMALIZED', `接收本地文件: ${fp.filename}`);

      currentStage = 'FETCHING';
      const f0 = Date.now();
      let bytes: Uint8Array;
      if (fp.tempPath) {
        const resolved = resolve(fp.tempPath);
        if (!resolved.startsWith(TMP_UPLOADS_PREFIX) || !existsSync(resolved)) {
          throw new Error('临时上传文件已清理或丢失，请重新上传文件');
        }
        bytes = new Uint8Array(readFileSync(resolved));
      } else if (fp.base64) {
        bytes = new Uint8Array(Buffer.from(fp.base64, 'base64'));
      } else {
        throw new Error('文件任务缺少原始内容，请重新上传');
      }
      const savedOrig = saveDocAsset(docId, `original_${fp.filename}`, bytes);
      const parsed = await parseUploadedFile(
        fp.filename,
        bytes,
        `../../assets/${docId}/${savedOrig}`
      );
      platform = parsed.platform;
      title = parsed.title;
      bodyMarkdown = parsed.markdown;
      if (parsed.imageForVision) {
        uploadedVisionImages = [parsed.imageForVision];
      }
      transition(jobId, 'FETCHING', `文档解析完成（${parsed.platform}，${bodyMarkdown.length} 字）`, {
        durationMs: Date.now() - f0,
      });
    } else {
      throw new Error('未知的任务输入类型');
    }

    // 2. ASSET_LOCALIZING (+ optional VLM OCR for image-heavy posts)
    currentStage = 'ASSET_LOCALIZING';
    const a0 = Date.now();
    const assetResult = await localizeMarkdownAssets(docId, bodyMarkdown, canonicalUrl, extraImages);
    bodyMarkdown = assetResult.markdown;
    const visionCandidates = [
      ...uploadedVisionImages,
      ...assetResult.downloadedImagesForVision,
    ].slice(0, 4);
    let visionNote = '';
    if (
      visionCandidates.length > 0 &&
      (uploadedVisionImages.length > 0 ||
        platform === 'xiaohongshu' ||
        platform === 'douyin' ||
        bodyMarkdown.length < 300)
    ) {
      const visionMd = await analyzeImagesWithVision(visionCandidates, title);
      if (visionMd) {
        bodyMarkdown = `${bodyMarkdown}\n\n### 图文多模态识别补充\n\n${visionMd}`.trim();
        visionNote = ' + VLM 识图提取';
      }
    }
    transition(
      jobId,
      'ASSET_LOCALIZING',
      `本地化 ${assetResult.localizedCount} 张媒体图片${visionNote}`,
      { durationMs: Date.now() - a0 }
    );

    // 3. AI_ENRICHING (graceful fallback to heuristic if LLM transiently fails so content is never lost)
    currentStage = 'AI_ENRICHING';
    const e0 = Date.now();
    transition(jobId, 'AI_ENRICHING', '调用大模型生成摘要、要点与受控标签...');
    const existingTopTags = getTopTags(100);
    const enrichReq = {
      title,
      content: bodyMarkdown,
      platform,
      existingTags: existingTopTags,
      preferredTags,
      preferredCategory,
    };
    let enriched;
    let fallbackReason: string | null = null;
    try {
      enriched = await enrichContentWithAI(enrichReq);
    } catch (aiErr: any) {
      fallbackReason = String(aiErr?.message ?? aiErr).slice(0, 160);
      enriched = heuristicFallbackEnrich(enrichReq);
    }
    const canonicalTags = Array.from(
      new Set(enriched.tags.map((t) => resolveCanonicalTagName(t)).filter(Boolean))
    );
    transition(
      jobId,
      'AI_ENRICHING',
      fallbackReason
        ? `AI 提炼失败（${fallbackReason}），已先用本地规则保底入库，稍后可点击「重新 AI 解析」`
        : `AI 提炼完成（模型: ${enriched.model_used}，分类: ${enriched.category}，标签: ${canonicalTags.join(', ')}）`,
      { durationMs: Date.now() - e0 }
    );

    // 4. INDEXING (Local-First Vault write + SQLite & FTS5 sync)
    currentStage = 'INDEXING';
    const i0 = Date.now();
    const capturedAt = existingDoc?.created_at ?? now;
    const relativePath =
      existingDoc?.file_path ?? buildRelativeDocPath(docId, enriched.title, capturedAt);
    const contentHash = sha256(bodyMarkdown);

    writeVaultDocument(relativePath, {
      id: docId,
      title: enriched.title,
      source_type: sourceType,
      platform,
      canonical_url: canonicalUrl,
      author,
      published_at: publishedAt,
      captured_at: capturedAt,
      updated_at: now,
      content_hash: contentHash,
      status: existingDoc?.status ?? 'inbox',
      category: enriched.category,
      tags: canonicalTags,
      summary_model: enriched.model_used,
      summary: enriched.summary,
      key_points: enriched.key_points,
      personal_notes: preservedNotes,
      body_markdown: bodyMarkdown,
    });

    upsertDocument({
      id: docId,
      title: enriched.title,
      source_type: sourceType,
      platform,
      canonical_url: canonicalUrl,
      content_hash: contentHash,
      file_path: relativePath,
      status: existingDoc?.status ?? 'inbox',
      category: enriched.category,
      summary: enriched.summary,
      key_points: enriched.key_points,
      author,
      published_at: publishedAt,
      summary_model: enriched.model_used,
      tags: canonicalTags,
      created_at: capturedAt,
      updated_at: now,
      bodyForFts: `${preservedNotes}\n${bodyMarkdown}`,
    });

    const savedDoc = getDocumentById(docId)!;
    createdFreshDocId = null;
    if (payload.kind === 'file' && payload.filePayload) {
      safeRemoveTempUpload(payload.filePayload.tempPath);
      compactJobPayload(jobId, {
        kind: 'file',
        filePayload: {
          filename: payload.filePayload.filename,
          mimeType: payload.filePayload.mimeType,
          tags: payload.filePayload.tags,
          category: payload.filePayload.category,
        },
      });
    } else if (payload.kind === 'clip' && payload.clipPayload) {
      compactJobPayload(jobId, {
        kind: 'clip',
        clipPayload: {
          url: payload.clipPayload.url,
          title: payload.clipPayload.title,
          tags: payload.clipPayload.tags,
          category: payload.clipPayload.category,
        },
      });
    }
    broadcastEvent({ type: 'document_updated', doc: savedDoc });
    transition(jobId, 'READY', `已落盘至 ${relativePath} 并建立全文检索索引`, {
      doc_id: docId,
      durationMs: Date.now() - i0,
    });
  } catch (err: any) {
    if (createdFreshDocId) {
      try {
        deleteVaultDocument(`docs/.placeholder-${createdFreshDocId}`, createdFreshDocId);
      } catch {
        // ignore asset cleanup errors
      }
    }
    const msg = err?.message ? String(err.message) : String(err);
    transition(jobId, 'FAILED', msg, {
      error_stage: currentStage,
      error_message: msg,
    });
  }
}

export async function reprocessDocumentWithAI(
  docId: string,
  options?: { providerId?: string; model?: string }
): Promise<DocumentRecord> {
  const existing = getDocumentById(docId);
  if (!existing) throw new Error('文档不存在');

  const vault = readVaultDocument(existing.file_path);
  if (!vault?.parsed) throw new Error('未找到对应的 Vault Markdown 源文件');

  const model = vault.parsed;
  const enriched = await enrichContentWithAI({
    title: model.title,
    content: model.body_markdown,
    platform: model.platform,
    existingTags: getTopTags(100),
    overrideProviderId: options?.providerId,
    overrideModel: options?.model,
  });

  const canonicalTags = Array.from(
    new Set(enriched.tags.map((t) => resolveCanonicalTagName(t)).filter(Boolean))
  );
  const now = new Date().toISOString();

  writeVaultDocument(existing.file_path, {
    ...model,
    title: enriched.title,
    category: enriched.category,
    tags: canonicalTags,
    summary: enriched.summary,
    key_points: enriched.key_points,
    summary_model: enriched.model_used,
    updated_at: now,
    // Strictly preserve personal_notes and body_markdown!
    personal_notes: model.personal_notes,
    body_markdown: model.body_markdown,
  });

  upsertDocument({
    id: existing.id,
    title: enriched.title,
    source_type: existing.source_type,
    platform: existing.platform,
    canonical_url: existing.canonical_url,
    content_hash: existing.content_hash,
    file_path: existing.file_path,
    status: existing.status,
    category: enriched.category,
    summary: enriched.summary,
    key_points: enriched.key_points,
    author: existing.author,
    published_at: existing.published_at,
    summary_model: enriched.model_used,
    tags: canonicalTags,
    created_at: existing.created_at,
    updated_at: now,
    bodyForFts: `${model.personal_notes}\n${model.body_markdown}`,
  });

  const updated = getDocumentById(docId)!;
  broadcastEvent({ type: 'document_updated', doc: updated });
  return updated;
}

export function reindexVaultFromDisk(): {
  indexed: number;
  skipped: number;
  removed: number;
  errors: string[];
} {
  const files = walkVaultMarkdownFiles();
  const seenIds = new Set<string>();
  let indexed = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const relPath of files) {
    try {
      const read = readVaultDocument(relPath);
      if (!read?.parsed) {
        skipped += 1;
        continue;
      }
      const m = read.parsed;
      seenIds.add(m.id);
      upsertDocument({
        id: m.id,
        title: m.title,
        source_type: m.source_type,
        platform: m.platform,
        canonical_url: m.canonical_url,
        content_hash: m.content_hash,
        file_path: relPath,
        status: m.status,
        category: m.category,
        summary: m.summary,
        key_points: m.key_points,
        author: m.author,
        published_at: m.published_at,
        summary_model: m.summary_model,
        tags: m.tags,
        created_at: m.captured_at,
        updated_at: m.updated_at,
        bodyForFts: `${m.personal_notes}\n${m.body_markdown}`,
      });
      indexed += 1;
    } catch (err: any) {
      skipped += 1;
      errors.push(`${relPath}: ${String(err?.message ?? err)}`);
    }
  }

  let removed = 0;
  for (const existingId of listAllDocumentIds()) {
    if (!seenIds.has(existingId)) {
      deleteDocumentRecord(existingId);
      removed += 1;
    }
  }

  return { indexed, skipped, removed, errors };
}
