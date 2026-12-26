import { Database } from 'bun:sqlite';
import type {
  DocStatus,
  DocumentRecord,
  JobInputType,
  JobRecord,
  JobStage,
  ModelRouteBinding,
  ModelTaskRole,
  Platform,
  ProviderConfig,
  ProviderPublicConfig,
  ProviderType,
  SourceType,
  StageLogEntry,
  TagRecord,
} from '@kb/shared';
import { ensureRuntimeDirs, PATHS } from './config';

ensureRuntimeDirs();

export const db = new Database(PATHS.DB_PATH, { create: true });

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

db.exec(`
  CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    source_type TEXT NOT NULL,
    platform TEXT NOT NULL,
    canonical_url TEXT UNIQUE,
    content_hash TEXT,
    file_path TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'inbox',
    category TEXT NOT NULL DEFAULT '未分类',
    summary TEXT NOT NULL DEFAULT '',
    key_points_json TEXT NOT NULL DEFAULT '[]',
    author TEXT,
    published_at TEXT,
    summary_model TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL,
    doc_count INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS tag_aliases (
    alias TEXT PRIMARY KEY,
    canonical_tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS document_tags (
    doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (doc_id, tag_id)
  );

  CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    doc_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
    input_type TEXT NOT NULL,
    input_preview TEXT NOT NULL DEFAULT '',
    input_payload TEXT NOT NULL,
    stage TEXT NOT NULL,
    retry_count INTEGER NOT NULL DEFAULT 0,
    error_stage TEXT,
    error_message TEXT,
    stage_logs TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS providers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    base_url TEXT NOT NULL,
    api_key TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    default_model TEXT,
    models_cache TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS model_routes (
    role TEXT PRIMARY KEY,
    provider_id TEXT REFERENCES providers(id) ON DELETE SET NULL,
    model TEXT
  );

  CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
    doc_id UNINDEXED,
    title_seg,
    summary_seg,
    body_seg
  );

  CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status);
  CREATE INDEX IF NOT EXISTS idx_documents_category ON documents(category);
  CREATE INDEX IF NOT EXISTS idx_documents_platform ON documents(platform);
  CREATE INDEX IF NOT EXISTS idx_documents_created ON documents(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at DESC);

  CREATE TABLE IF NOT EXISTS wecom_messages (
    msg_id TEXT PRIMARY KEY,
    from_user TEXT NOT NULL,
    msg_type TEXT NOT NULL,
    job_id TEXT REFERENCES jobs(id) ON DELETE SET NULL,
    reply_sent INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_wecom_messages_job ON wecom_messages(job_id);
`);

const DEFAULT_ROLES: ModelTaskRole[] = [
  'summary_model',
  'tagging_model',
  'vision_model',
  'embedding_model',
];
const insertRouteStmt = db.prepare(
  'INSERT OR IGNORE INTO model_routes (role, provider_id, model) VALUES (?, NULL, NULL)'
);
for (const role of DEFAULT_ROLES) {
  insertRouteStmt.run(role);
}

const zhSegmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter('zh-CN', { granularity: 'word' })
    : null;

export function segmentForFts(text: string): string {
  if (!text) return '';
  if (!zhSegmenter) {
    return text.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  }
  const tokens: string[] = [];
  for (const seg of zhSegmenter.segment(text)) {
    const cleaned = seg.segment.trim();
    if (cleaned && /[\p{L}\p{N}]/u.test(cleaned)) {
      tokens.push(cleaned.toLowerCase());
    }
  }
  return tokens.join(' ');
}

function parseJsonArray<T>(raw: string | null | undefined, fallback: T[] = []): T[] {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function maskApiKey(key: string): string {
  if (!key) return '';
  if (key.length <= 8) return '****';
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}

export function getDocumentTags(docId: string): string[] {
  const rows = db
    .query<{ name: string }, [string]>(
      `SELECT t.name FROM tags t
       INNER JOIN document_tags dt ON dt.tag_id = t.id
       WHERE dt.doc_id = ?
       ORDER BY t.name ASC`
    )
    .all(docId);
  return rows.map((r) => r.name);
}

function getTagsMapForDocs(docIds: string[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  if (docIds.length === 0) return map;
  const placeholders = docIds.map(() => '?').join(', ');
  const rows = db
    .query<{ doc_id: string; name: string }, string[]>(
      `SELECT dt.doc_id, t.name FROM document_tags dt
       INNER JOIN tags t ON t.id = dt.tag_id
       WHERE dt.doc_id IN (${placeholders})
       ORDER BY t.name ASC`
    )
    .all(...docIds);
  for (const r of rows) {
    const list = map.get(r.doc_id) ?? [];
    list.push(r.name);
    map.set(r.doc_id, list);
  }
  return map;
}

export function hydrateDocument(row: any, preloadedTags?: string[]): DocumentRecord {
  return {
    id: row.id,
    title: row.title,
    source_type: row.source_type as SourceType,
    platform: row.platform as Platform,
    canonical_url: row.canonical_url ?? null,
    content_hash: row.content_hash ?? null,
    file_path: row.file_path,
    status: row.status as DocStatus,
    category: row.category || '未分类',
    summary: row.summary || '',
    key_points: parseJsonArray<string>(row.key_points_json),
    author: row.author ?? null,
    published_at: row.published_at ?? null,
    summary_model: row.summary_model ?? null,
    tags: preloadedTags ?? getDocumentTags(row.id),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function upsertDocument(doc: Omit<DocumentRecord, 'tags'> & { tags: string[]; bodyForFts: string }) {
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO documents (
        id, title, source_type, platform, canonical_url, content_hash, file_path,
        status, category, summary, key_points_json, author, published_at,
        summary_model, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        source_type = excluded.source_type,
        platform = excluded.platform,
        canonical_url = excluded.canonical_url,
        content_hash = excluded.content_hash,
        file_path = excluded.file_path,
        status = excluded.status,
        category = excluded.category,
        summary = excluded.summary,
        key_points_json = excluded.key_points_json,
        author = excluded.author,
        published_at = excluded.published_at,
        summary_model = excluded.summary_model,
        updated_at = excluded.updated_at`
    ).run(
      doc.id,
      doc.title,
      doc.source_type,
      doc.platform,
      doc.canonical_url,
      doc.content_hash,
      doc.file_path,
      doc.status,
      doc.category || '未分类',
      doc.summary || '',
      JSON.stringify(doc.key_points ?? []),
      doc.author,
      doc.published_at,
      doc.summary_model,
      doc.created_at,
      doc.updated_at
    );

    setDocumentTagsInternal(doc.id, doc.tags);

    const resolvedTags = getDocumentTags(doc.id);
    db.prepare('DELETE FROM documents_fts WHERE doc_id = ?').run(doc.id);
    db.prepare(
      'INSERT INTO documents_fts (doc_id, title_seg, summary_seg, body_seg) VALUES (?, ?, ?, ?)'
    ).run(
      doc.id,
      segmentForFts(doc.title),
      segmentForFts([doc.summary, ...(doc.key_points ?? []), ...resolvedTags, doc.author ?? ''].join(' ')),
      segmentForFts(doc.bodyForFts)
    );
  });
  tx();
}

export function resolveCanonicalTagName(rawName: string): string {
  const cleaned = rawName.trim().replace(/^#+/, '').trim();
  if (!cleaned) return '';
  const aliasRow = db
    .query<{ name: string }, [string]>(
      `SELECT t.name FROM tag_aliases a
       INNER JOIN tags t ON t.id = a.canonical_tag_id
       WHERE lower(a.alias) = lower(?)`
    )
    .get(cleaned);
  if (aliasRow) return aliasRow.name;
  const exactRow = db
    .query<{ name: string }, [string]>('SELECT name FROM tags WHERE lower(name) = lower(?)')
    .get(cleaned);
  return exactRow ? exactRow.name : cleaned;
}

function setDocumentTagsInternal(docId: string, rawTags: string[]) {
  db.prepare('DELETE FROM document_tags WHERE doc_id = ?').run(docId);

  const uniqueNames = new Set<string>();
  for (const t of rawTags) {
    const resolved = resolveCanonicalTagName(t);
    if (resolved) uniqueNames.add(resolved);
  }

  for (const name of uniqueNames) {
    db.prepare('INSERT OR IGNORE INTO tags (name, doc_count) VALUES (?, 0)').run(name);
    const tagRow = db.query<{ id: number }, [string]>('SELECT id FROM tags WHERE name = ?').get(name);
    if (tagRow) {
      db.prepare('INSERT OR IGNORE INTO document_tags (doc_id, tag_id) VALUES (?, ?)').run(
        docId,
        tagRow.id
      );
    }
  }

  recalculateTagCounts();
}

export function setDocumentTags(docId: string, rawTags: string[]) {
  const tx = db.transaction(() => setDocumentTagsInternal(docId, rawTags));
  tx();
}

export function recalculateTagCounts() {
  db.exec(`
    UPDATE tags
    SET doc_count = (
      SELECT COUNT(*) FROM document_tags dt WHERE dt.tag_id = tags.id
    );
  `);
}

export function findDocumentByCanonicalUrl(url: string): DocumentRecord | null {
  const row = db
    .query<any, [string]>('SELECT * FROM documents WHERE canonical_url = ?')
    .get(url);
  return row ? hydrateDocument(row) : null;
}

export function getDocumentById(id: string): DocumentRecord | null {
  const row = db.query<any, [string]>('SELECT * FROM documents WHERE id = ?').get(id);
  return row ? hydrateDocument(row) : null;
}

export interface ListDocumentsQuery {
  q?: string;
  status?: string;
  category?: string;
  platform?: string;
  tag?: string;
  limit?: number;
  offset?: number;
}

export function listDocuments(params: ListDocumentsQuery): { items: DocumentRecord[]; total: number } {
  const baseWhere: string[] = [];
  const baseBinds: any[] = [];

  if (params.status && params.status !== 'all') {
    baseWhere.push('d.status = ?');
    baseBinds.push(params.status);
  }
  if (params.category && params.category !== 'all') {
    baseWhere.push('d.category = ?');
    baseBinds.push(params.category);
  }
  if (params.platform && params.platform !== 'all') {
    baseWhere.push('d.platform = ?');
    baseBinds.push(params.platform);
  }
  if (params.tag) {
    baseWhere.push(
      'EXISTS (SELECT 1 FROM document_tags dt_f INNER JOIN tags t_f ON t_f.id = dt_f.tag_id WHERE dt_f.doc_id = d.id AND t_f.name = ?)'
    );
    baseBinds.push(params.tag);
  }

  const rawLimit = Number(params.limit);
  const rawOffset = Number(params.offset);
  const limit = Math.min(Math.max(Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 50, 1), 200);
  const offset = Math.max(Number.isFinite(rawOffset) ? Math.trunc(rawOffset) : 0, 0);

  const trimmedQ = params.q?.trim();
  const runFtsQuery = (ftsExpr: string) => {
    const ftsJoin = `INNER JOIN (SELECT doc_id, bm25(documents_fts, 0.0, 10.0, 5.0, 1.0) AS rank_score FROM documents_fts WHERE documents_fts MATCH ?) fts ON fts.doc_id = d.id`;
    const whereSql = baseWhere.length > 0 ? `WHERE ${baseWhere.join(' AND ')}` : '';
    const binds = [ftsExpr, ...baseBinds];
    const countRow = db
      .query<{ total: number }, any[]>(
        `SELECT COUNT(*) as total FROM documents d ${ftsJoin} ${whereSql}`
      )
      .get(...binds);
    const total = countRow?.total ?? 0;
    if (total === 0) return { rows: [] as any[], total: 0 };
    const rows = db
      .query<any, any[]>(
        `SELECT d.*
         FROM documents d ${ftsJoin} ${whereSql}
         ORDER BY fts.rank_score ASC, d.updated_at DESC
         LIMIT ? OFFSET ?`
      )
      .all(...binds, limit, offset);
    return { rows, total };
  };

  let rows: any[] = [];
  let total = 0;

  if (trimmedQ) {
    const seg = segmentForFts(trimmedQ);
    const terms = seg
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => `"${t.replace(/"/g, '')}"*`);
    if (terms.length > 0) {
      // Prefer strict AND matching first for precision, fallback to OR when multi-term AND has 0 hits
      const andRes = runFtsQuery(terms.join(' AND '));
      if (andRes.total > 0 || terms.length === 1) {
        rows = andRes.rows;
        total = andRes.total;
      } else {
        const orRes = runFtsQuery(terms.join(' OR '));
        rows = orRes.rows;
        total = orRes.total;
      }
    } else {
      const whereSql = `WHERE ${[...baseWhere, '(d.title LIKE ? OR d.summary LIKE ?)'].join(' AND ')}`;
      const binds = [...baseBinds, `%${trimmedQ}%`, `%${trimmedQ}%`];
      total =
        db
          .query<{ total: number }, any[]>(
            `SELECT COUNT(*) as total FROM documents d ${whereSql}`
          )
          .get(...binds)?.total ?? 0;
      rows = db
        .query<any, any[]>(
          `SELECT d.* FROM documents d ${whereSql}
           ORDER BY d.updated_at DESC
           LIMIT ? OFFSET ?`
        )
        .all(...binds, limit, offset);
    }
  } else {
    const whereSql = baseWhere.length > 0 ? `WHERE ${baseWhere.join(' AND ')}` : '';
    total =
      db
        .query<{ total: number }, any[]>(
          `SELECT COUNT(*) as total FROM documents d ${whereSql}`
        )
        .get(...baseBinds)?.total ?? 0;
    rows = db
      .query<any, any[]>(
        `SELECT d.* FROM documents d ${whereSql}
         ORDER BY d.updated_at DESC
         LIMIT ? OFFSET ?`
      )
      .all(...baseBinds, limit, offset);
  }

  const tagsMap = getTagsMapForDocs(rows.map((r) => r.id));
  return {
    items: rows.map((r) => hydrateDocument(r, tagsMap.get(r.id) ?? [])),
    total,
  };
}

export function listAllDocumentIds(): string[] {
  return db
    .query<{ id: string }, []>('SELECT id FROM documents')
    .all()
    .map((r) => r.id);
}

export function deleteDocumentRecord(id: string) {
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM documents_fts WHERE doc_id = ?').run(id);
    db.prepare('DELETE FROM documents WHERE id = ?').run(id);
    recalculateTagCounts();
  });
  tx();
}

export function updateDocumentMeta(
  id: string,
  patch: Partial<Pick<DocumentRecord, 'title' | 'status' | 'category' | 'summary' | 'key_points'>> & {
    tags?: string[];
    bodyForFts?: string;
  }
): DocumentRecord | null {
  const existing = getDocumentById(id);
  if (!existing) return null;

  const nextTitle = patch.title ?? existing.title;
  const nextStatus = patch.status ?? existing.status;
  const nextCategory = patch.category ?? existing.category;
  const nextSummary = patch.summary ?? existing.summary;
  const nextKeyPoints = patch.key_points ?? existing.key_points;

  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE documents SET
        title = ?,
        status = ?,
        category = ?,
        summary = ?,
        key_points_json = ?,
        updated_at = ?
       WHERE id = ?`
    ).run(
      nextTitle,
      nextStatus,
      nextCategory,
      nextSummary,
      JSON.stringify(nextKeyPoints),
      now,
      id
    );
    if (patch.tags) {
      setDocumentTagsInternal(id, patch.tags);
    }

    const existingFts = db
      .query<{ body_seg: string }, [string]>('SELECT body_seg FROM documents_fts WHERE doc_id = ?')
      .get(id);
    const bodySeg =
      patch.bodyForFts !== undefined ? segmentForFts(patch.bodyForFts) : (existingFts?.body_seg ?? '');
    const resolvedTags = getDocumentTags(id);
    db.prepare('DELETE FROM documents_fts WHERE doc_id = ?').run(id);
    db.prepare(
      'INSERT INTO documents_fts (doc_id, title_seg, summary_seg, body_seg) VALUES (?, ?, ?, ?)'
    ).run(
      id,
      segmentForFts(nextTitle),
      segmentForFts([nextSummary, ...nextKeyPoints, ...resolvedTags, existing.author ?? ''].join(' ')),
      bodySeg
    );
  });
  tx();
  return getDocumentById(id);
}

export function listTags(): TagRecord[] {
  const rows = db
    .query<{ id: number; name: string; doc_count: number }, []>(
      'SELECT id, name, doc_count FROM tags ORDER BY doc_count DESC, name ASC'
    )
    .all();
  const aliasRows = db
    .query<{ alias: string; canonical_tag_id: number }, []>(
      'SELECT alias, canonical_tag_id FROM tag_aliases ORDER BY alias ASC'
    )
    .all();
  const aliasMap = new Map<number, string[]>();
  for (const a of aliasRows) {
    const list = aliasMap.get(a.canonical_tag_id) ?? [];
    list.push(a.alias);
    aliasMap.set(a.canonical_tag_id, list);
  }
  return rows.map((r) => ({
    ...r,
    aliases: aliasMap.get(r.id) ?? [],
  }));
}

export function getTopTags(limit = 100): string[] {
  return db
    .query<{ name: string }, [number]>(
      'SELECT name FROM tags WHERE doc_count > 0 ORDER BY doc_count DESC, name ASC LIMIT ?'
    )
    .all(limit)
    .map((r) => r.name);
}

export function addTagAlias(alias: string, targetTagName: string) {
  const cleanedAlias = alias.trim().replace(/^#+/, '');
  const cleanedTarget = targetTagName.trim().replace(/^#+/, '');
  if (!cleanedAlias || !cleanedTarget || cleanedAlias.toLowerCase() === cleanedTarget.toLowerCase()) {
    throw new Error('同义词与目标标签无效或相同');
  }
  const tx = db.transaction(() => {
    db.prepare('INSERT OR IGNORE INTO tags (name, doc_count) VALUES (?, 0)').run(cleanedTarget);
    const target = db
      .query<{ id: number }, [string]>('SELECT id FROM tags WHERE name = ?')
      .get(cleanedTarget);
    if (!target) throw new Error('目标标签创建失败');
    db.prepare(
      `INSERT INTO tag_aliases (alias, canonical_tag_id) VALUES (?, ?)
       ON CONFLICT(alias) DO UPDATE SET canonical_tag_id = excluded.canonical_tag_id`
    ).run(cleanedAlias, target.id);
  });
  tx();
}

export function mergeTags(sourceName: string, targetName: string): { affectedDocIds: string[] } {
  const src = sourceName.trim();
  const tgt = targetName.trim();
  if (!src || !tgt || src.toLowerCase() === tgt.toLowerCase()) {
    throw new Error('源标签与目标标签不能相同');
  }

  let affectedDocIds: string[] = [];
  const tx = db.transaction(() => {
    const sourceRow = db.query<{ id: number; name: string }, [string]>('SELECT id, name FROM tags WHERE name = ?').get(src);
    if (!sourceRow) throw new Error(`未找到源标签: ${src}`);

    db.prepare('INSERT OR IGNORE INTO tags (name, doc_count) VALUES (?, 0)').run(tgt);
    const targetRow = db.query<{ id: number; name: string }, [string]>('SELECT id, name FROM tags WHERE name = ?').get(tgt);
    if (!targetRow) throw new Error(`目标标签创建失败: ${tgt}`);

    const docRows = db
      .query<{ doc_id: string }, [number]>('SELECT doc_id FROM document_tags WHERE tag_id = ?')
      .all(sourceRow.id);
    affectedDocIds = docRows.map((d) => d.doc_id);

    for (const d of docRows) {
      db.prepare('INSERT OR IGNORE INTO document_tags (doc_id, tag_id) VALUES (?, ?)').run(
        d.doc_id,
        targetRow.id
      );
    }

    db.prepare('UPDATE tag_aliases SET canonical_tag_id = ? WHERE canonical_tag_id = ?').run(
      targetRow.id,
      sourceRow.id
    );
    db.prepare('DELETE FROM tags WHERE id = ?').run(sourceRow.id);
    db.prepare(
      `INSERT INTO tag_aliases (alias, canonical_tag_id) VALUES (?, ?)
       ON CONFLICT(alias) DO UPDATE SET canonical_tag_id = excluded.canonical_tag_id`
    ).run(sourceRow.name, targetRow.id);

    recalculateTagCounts();
  });
  tx();
  return { affectedDocIds };
}

export function hydrateJob(row: any): JobRecord {
  return {
    id: row.id,
    doc_id: row.doc_id ?? null,
    input_type: row.input_type as JobInputType,
    input_preview: row.input_preview || '',
    stage: row.stage as JobStage,
    retry_count: row.retry_count ?? 0,
    error_stage: (row.error_stage as JobStage) ?? null,
    error_message: row.error_message ?? null,
    stage_logs: parseJsonArray<StageLogEntry>(row.stage_logs),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function createJobRecord(params: {
  id: string;
  doc_id?: string | null;
  input_type: JobInputType;
  input_preview: string;
  input_payload: unknown;
}): JobRecord {
  const now = new Date().toISOString();
  const initialLogs: StageLogEntry[] = [
    { stage: 'QUEUED', message: '任务已入队', at: now },
  ];
  db.prepare(
    `INSERT INTO jobs (
      id, doc_id, input_type, input_preview, input_payload, stage,
      retry_count, error_stage, error_message, stage_logs, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'QUEUED', 0, NULL, NULL, ?, ?, ?)`
  ).run(
    params.id,
    params.doc_id ?? null,
    params.input_type,
    params.input_preview.slice(0, 200),
    JSON.stringify(params.input_payload),
    JSON.stringify(initialLogs),
    now,
    now
  );
  return getJobById(params.id)!;
}

export function getJobRow(id: string): any | null {
  return db.query<any, [string]>('SELECT * FROM jobs WHERE id = ?').get(id) ?? null;
}

export function getJobById(id: string): JobRecord | null {
  const row = db
    .query<any, [string]>(
      `SELECT id, doc_id, input_type, input_preview, stage, retry_count,
              error_stage, error_message, stage_logs, created_at, updated_at
       FROM jobs WHERE id = ?`
    )
    .get(id);
  return row ? hydrateJob(row) : null;
}

export function listJobs(limit = 40): JobRecord[] {
  const rawLimit = Number(limit);
  const safeLimit = Math.min(Math.max(Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 40, 1), 200);
  const rows = db
    .query<any, [number]>(
      `SELECT id, doc_id, input_type, input_preview, stage, retry_count,
              error_stage, error_message, stage_logs, created_at, updated_at
       FROM jobs ORDER BY created_at DESC LIMIT ?`
    )
    .all(safeLimit);
  return rows.map(hydrateJob);
}

export function listIncompleteJobs(): JobRecord[] {
  const rows = db
    .query<any, []>(
      `SELECT id, doc_id, input_type, input_preview, stage, retry_count,
              error_stage, error_message, stage_logs, created_at, updated_at
       FROM jobs WHERE stage NOT IN ('READY', 'FAILED')
       ORDER BY created_at ASC`
    )
    .all();
  return rows.map(hydrateJob);
}

export function deleteJobRecord(id: string): boolean {
  const res = db.prepare('DELETE FROM jobs WHERE id = ?').run(id);
  return res.changes > 0;
}

export function compactJobPayload(id: string, compactPayload: unknown) {
  db.prepare('UPDATE jobs SET input_payload = ? WHERE id = ?').run(JSON.stringify(compactPayload), id);
}

export function updateJobStage(
  id: string,
  stage: JobStage,
  message: string,
  extra?: {
    doc_id?: string | null;
    error_stage?: JobStage | null;
    error_message?: string | null;
    increment_retry?: boolean;
    durationMs?: number;
  }
): JobRecord | null {
  const row = getJobRow(id);
  if (!row) return null;
  const now = new Date().toISOString();
  const logs = parseJsonArray<StageLogEntry>(row.stage_logs);
  logs.push({ stage, message, at: now, durationMs: extra?.durationMs });

  const retryCount = extra?.increment_retry ? (row.retry_count ?? 0) + 1 : row.retry_count ?? 0;
  const docId = extra?.doc_id !== undefined ? extra.doc_id : row.doc_id;
  const errorStage = extra?.error_stage !== undefined ? extra.error_stage : stage === 'FAILED' ? row.stage : null;
  const errorMessage = extra?.error_message !== undefined ? extra.error_message : null;

  db.prepare(
    `UPDATE jobs SET
      doc_id = ?,
      stage = ?,
      retry_count = ?,
      error_stage = ?,
      error_message = ?,
      stage_logs = ?,
      updated_at = ?
     WHERE id = ?`
  ).run(
    docId,
    stage,
    retryCount,
    errorStage,
    errorMessage,
    JSON.stringify(logs),
    now,
    id
  );
  return getJobById(id);
}

// --- Providers & Model Routes ---

function hydrateProvider(row: any): ProviderConfig {
  return {
    id: row.id,
    name: row.name,
    type: row.type as ProviderType,
    base_url: row.base_url,
    api_key: row.api_key || '',
    enabled: Boolean(row.enabled),
    default_model: row.default_model ?? null,
    models_cache: parseJsonArray<string>(row.models_cache),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function toPublicProvider(p: ProviderConfig): ProviderPublicConfig {
  const { api_key, ...rest } = p;
  return {
    ...rest,
    has_api_key: Boolean(api_key),
    api_key_masked: maskApiKey(api_key),
  };
}

export function listProviders(): ProviderConfig[] {
  return db
    .query<any, []>('SELECT * FROM providers ORDER BY created_at ASC')
    .all()
    .map(hydrateProvider);
}

export function getProviderById(id: string): ProviderConfig | null {
  const row = db.query<any, [string]>('SELECT * FROM providers WHERE id = ?').get(id);
  return row ? hydrateProvider(row) : null;
}

export function upsertProvider(input: {
  id: string;
  name: string;
  type: ProviderType;
  base_url: string;
  api_key?: string;
  enabled?: boolean;
  default_model?: string | null;
  models_cache?: string[];
}): ProviderConfig {
  const existing = getProviderById(input.id);
  const now = new Date().toISOString();
  const apiKey =
    input.api_key !== undefined && input.api_key !== ''
      ? input.api_key
      : existing?.api_key ?? '';
  const enabled = input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing ? (existing.enabled ? 1 : 0) : 1;
  const modelsCache = input.models_cache ?? existing?.models_cache ?? [];
  const defaultModel =
    input.default_model !== undefined ? input.default_model : existing?.default_model ?? null;

  db.prepare(
    `INSERT INTO providers (
      id, name, type, base_url, api_key, enabled, default_model, models_cache, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      type = excluded.type,
      base_url = excluded.base_url,
      api_key = excluded.api_key,
      enabled = excluded.enabled,
      default_model = excluded.default_model,
      models_cache = excluded.models_cache,
      updated_at = excluded.updated_at`
  ).run(
    input.id,
    input.name,
    input.type,
    input.base_url.replace(/\/+$/, ''),
    apiKey,
    enabled,
    defaultModel,
    JSON.stringify(modelsCache),
    existing?.created_at ?? now,
    now
  );
  return getProviderById(input.id)!;
}

export function deleteProvider(id: string) {
  db.prepare('DELETE FROM providers WHERE id = ?').run(id);
}

export function listModelRoutes(): ModelRouteBinding[] {
  return db
    .query<{ role: ModelTaskRole; provider_id: string | null; model: string | null }, []>(
      'SELECT role, provider_id, model FROM model_routes ORDER BY role ASC'
    )
    .all();
}

export function setModelRoute(role: ModelTaskRole, providerId: string | null, model: string | null) {
  db.prepare(
    `INSERT INTO model_routes (role, provider_id, model) VALUES (?, ?, ?)
     ON CONFLICT(role) DO UPDATE SET provider_id = excluded.provider_id, model = excluded.model`
  ).run(role, providerId || null, model || null);
}

export function getStats() {
  const docCount = db.query<{ c: number }, []>('SELECT COUNT(*) as c FROM documents').get()?.c ?? 0;
  const inboxCount =
    db.query<{ c: number }, []>("SELECT COUNT(*) as c FROM documents WHERE status = 'inbox'").get()?.c ?? 0;
  const readingCount =
    db.query<{ c: number }, []>("SELECT COUNT(*) as c FROM documents WHERE status = 'reading'").get()?.c ?? 0;
  const archivedCount =
    db.query<{ c: number }, []>("SELECT COUNT(*) as c FROM documents WHERE status = 'archived'").get()?.c ?? 0;
  const tagCount = db.query<{ c: number }, []>('SELECT COUNT(*) as c FROM tags WHERE doc_count > 0').get()?.c ?? 0;
  const activeJobs =
    db
      .query<{ c: number }, []>(
        "SELECT COUNT(*) as c FROM jobs WHERE stage NOT IN ('READY', 'FAILED')"
      )
      .get()?.c ?? 0;
  const categoryRows = db
    .query<{ category: string; count: number }, []>(
      'SELECT category, COUNT(*) as count FROM documents GROUP BY category ORDER BY count DESC'
    )
    .all();
  const platformRows = db
    .query<{ platform: string; count: number }, []>(
      'SELECT platform, COUNT(*) as count FROM documents GROUP BY platform ORDER BY count DESC'
    )
    .all();

  return {
    total_documents: docCount,
    inbox_count: inboxCount,
    reading_count: readingCount,
    archived_count: archivedCount,
    tag_count: tagCount,
    active_jobs: activeJobs,
    categories: categoryRows,
    platforms: platformRows,
  };
}

// --- WeCom Message Dedup & Reply Mapping ---

export function recordWecomMessageIfNew(msgId: string, fromUser: string, msgType: string): boolean {
  const now = new Date().toISOString();
  const res = db
    .prepare(
      `INSERT OR IGNORE INTO wecom_messages (msg_id, from_user, msg_type, job_id, reply_sent, created_at)
       VALUES (?, ?, ?, NULL, 0, ?)`
    )
    .run(msgId, fromUser, msgType, now);
  return res.changes > 0;
}

export function bindWecomMessageJob(msgId: string, jobId: string): void {
  db.prepare('UPDATE wecom_messages SET job_id = ? WHERE msg_id = ?').run(jobId, msgId);
}

export function claimWecomMessageForReply(
  jobId: string
): { msg_id: string; from_user: string; msg_type: string } | null {
  const tx = db.transaction(() => {
    const row = db
      .query<{ msg_id: string; from_user: string; msg_type: string }, [string]>(
        `SELECT msg_id, from_user, msg_type FROM wecom_messages
         WHERE job_id = ? AND reply_sent = 0
         LIMIT 1`
      )
      .get(jobId);
    if (!row) return null;
    const upd = db
      .prepare('UPDATE wecom_messages SET reply_sent = 1 WHERE msg_id = ? AND reply_sent = 0')
      .run(row.msg_id);
    return upd.changes > 0 ? row : null;
  });
  return tx();
}

export function markWecomMessageReplied(msgId: string): void {
  db.prepare('UPDATE wecom_messages SET reply_sent = 1 WHERE msg_id = ?').run(msgId);
}
