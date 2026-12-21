import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { DocStatus, Platform, SourceType } from '@kb/shared';
import { slugifyFilename } from '@kb/shared';
import { PATHS } from './config';

const VAULT_ROOT_PREFIX = PATHS.VAULT_DIR.endsWith(sep) ? PATHS.VAULT_DIR : PATHS.VAULT_DIR + sep;
const ASSETS_ROOT_PREFIX = PATHS.VAULT_ASSETS_DIR.endsWith(sep)
  ? PATHS.VAULT_ASSETS_DIR
  : PATHS.VAULT_ASSETS_DIR + sep;

const NOTES_START = '<!-- PERSONAL_NOTES_START -->';
const NOTES_END = '<!-- PERSONAL_NOTES_END -->';
const BODY_MARKER = '<!-- ORIGINAL_CONTENT_START -->';

export interface VaultDocumentModel {
  id: string;
  title: string;
  source_type: SourceType;
  platform: Platform;
  canonical_url: string | null;
  author: string | null;
  published_at: string | null;
  captured_at: string;
  updated_at: string;
  content_hash: string | null;
  status: DocStatus;
  category: string;
  tags: string[];
  summary_model: string | null;
  summary: string;
  key_points: string[];
  personal_notes: string;
  body_markdown: string;
}

function yamlEscape(value: string | null | undefined): string {
  if (value === null || value === undefined) return '""';
  const escaped = String(value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, ' ');
  return `"${escaped}"`;
}

function unquoteYaml(val: string): string {
  const trimmed = val.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function buildRelativeDocPath(docId: string, title: string, dateIso: string): string {
  const d = new Date(dateIso);
  const year = String(d.getUTCFullYear());
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const slug = slugifyFilename(title, 44);
  return `docs/${year}/${month}/${docId}-${slug}.md`;
}

export function resolveVaultFile(relativePath: string): string {
  const full = resolve(PATHS.VAULT_DIR, relativePath);
  if (!full.startsWith(VAULT_ROOT_PREFIX)) {
    throw new Error('非法的 Vault 文件路径');
  }
  return full;
}

function resolveDocAssetsDir(docId: string): string {
  const safeDocId = docId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeDocId) {
    throw new Error('非法的文档 ID');
  }
  const dir = resolve(PATHS.VAULT_ASSETS_DIR, safeDocId);
  if (!dir.startsWith(ASSETS_ROOT_PREFIX)) {
    throw new Error('非法的资产目录路径');
  }
  return dir;
}

export function renderVaultMarkdown(doc: VaultDocumentModel): string {
  const tagLines =
    doc.tags.length > 0
      ? `tags:\n${doc.tags.map((t) => `  - ${yamlEscape(t)}`).join('\n')}`
      : 'tags: []';

  const keyPointLines =
    doc.key_points.length > 0
      ? doc.key_points.map((pt) => `- ${pt.replace(/\r?\n+/g, ' ').trim()}`).join('\n')
      : '- 暂无提炼要点';

  const summaryBlock = (doc.summary || '暂无摘要')
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n');

  const notesBody = doc.personal_notes?.trim() ?? '';

  return [
    '---',
    `id: ${yamlEscape(doc.id)}`,
    `title: ${yamlEscape(doc.title)}`,
    `source_type: ${yamlEscape(doc.source_type)}`,
    `platform: ${yamlEscape(doc.platform)}`,
    `canonical_url: ${yamlEscape(doc.canonical_url ?? '')}`,
    `author: ${yamlEscape(doc.author ?? '')}`,
    `published_at: ${yamlEscape(doc.published_at ?? '')}`,
    `captured_at: ${yamlEscape(doc.captured_at)}`,
    `updated_at: ${yamlEscape(doc.updated_at)}`,
    `content_hash: ${yamlEscape(doc.content_hash ?? '')}`,
    `status: ${yamlEscape(doc.status)}`,
    `category: ${yamlEscape(doc.category || '未分类')}`,
    tagLines,
    `summary_model: ${yamlEscape(doc.summary_model ?? '')}`,
    'schema_version: 1',
    '---',
    '',
    `# ${doc.title}`,
    '',
    '> [!summary] 核心摘要',
    summaryBlock,
    '',
    '## AI 提炼要点',
    keyPointLines,
    '',
    '## 个人批注',
    NOTES_START,
    notesBody,
    NOTES_END,
    '',
    '---',
    '',
    '## 原文归档',
    BODY_MARKER,
    doc.body_markdown.trim(),
    '',
  ].join('\n');
}

export function parseVaultMarkdown(raw: string): VaultDocumentModel | null {
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!fmMatch) return null;

  const fmText = fmMatch[1];
  const content = fmMatch[2];

  const meta: Record<string, string> = {};
  const tags: string[] = [];
  let inTags = false;

  for (const line of fmText.split(/\r?\n/)) {
    if (inTags) {
      const item = line.match(/^\s*-\s+(.*)$/);
      if (item) {
        const cleaned = unquoteYaml(item[1]);
        if (cleaned) tags.push(cleaned);
        continue;
      } else {
        inTags = false;
      }
    }
    const kv = line.match(/^([a-zA-Z0-9_]+):\s*(.*)$/);
    if (!kv) continue;
    const [, key, val] = kv;
    if (key === 'tags') {
      const trimmedVal = val.trim();
      if (trimmedVal === '[]') {
        inTags = false;
      } else if (trimmedVal.startsWith('[') && trimmedVal.endsWith(']')) {
        const inner = trimmedVal.slice(1, -1).trim();
        if (inner) {
          for (const part of inner.split(',')) {
            const cleaned = unquoteYaml(part);
            if (cleaned) tags.push(cleaned);
          }
        }
        inTags = false;
      } else {
        inTags = true;
      }
    } else {
      meta[key] = unquoteYaml(val);
    }
  }

  // Extract personal notes
  let personalNotes = '';
  const notesMatch = content.match(
    new RegExp(`${NOTES_START}\\r?\\n?([\\s\\S]*?)\\r?\\n?${NOTES_END}`)
  );
  if (notesMatch) {
    personalNotes = notesMatch[1].trim();
  }

  // Extract body markdown
  let bodyMarkdown = '';
  const bodyIdx = content.indexOf(BODY_MARKER);
  if (bodyIdx >= 0) {
    bodyMarkdown = content.slice(bodyIdx + BODY_MARKER.length).trim();
  } else {
    const fallbackIdx = content.indexOf('## 原文归档');
    bodyMarkdown = fallbackIdx >= 0 ? content.slice(fallbackIdx + '## 原文归档'.length).trim() : content.trim();
  }

  // Extract summary
  let summary = '';
  const summaryMatch = content.match(/> \[!summary\] 核心摘要\r?\n((?:>.*\r?\n?)+)/);
  if (summaryMatch) {
    summary = summaryMatch[1]
      .split(/\r?\n/)
      .map((l) => l.replace(/^>\s?/, ''))
      .join('\n')
      .trim();
  }

  // Extract key points
  const keyPoints: string[] = [];
  const kpMatch = content.match(/## AI 提炼要点\r?\n([\s\S]*?)\r?\n## 个人批注/);
  if (kpMatch) {
    for (const line of kpMatch[1].split(/\r?\n/)) {
      const m = line.match(/^\s*-\s+(.*)$/);
      if (m && m[1].trim() && m[1].trim() !== '暂无提炼要点') {
        keyPoints.push(m[1].trim());
      }
    }
  }

  if (!meta.id) return null;

  return {
    id: meta.id,
    title: meta.title || '未命名文档',
    source_type: (meta.source_type as SourceType) || 'text',
    platform: (meta.platform as Platform) || 'manual',
    canonical_url: meta.canonical_url || null,
    author: meta.author || null,
    published_at: meta.published_at || null,
    captured_at: meta.captured_at || new Date().toISOString(),
    updated_at: meta.updated_at || new Date().toISOString(),
    content_hash: meta.content_hash || null,
    status: (meta.status as DocStatus) || 'inbox',
    category: meta.category || '未分类',
    tags,
    summary_model: meta.summary_model || null,
    summary,
    key_points: keyPoints,
    personal_notes: personalNotes,
    body_markdown: bodyMarkdown,
  };
}

export function writeVaultDocument(relativePath: string, doc: VaultDocumentModel): string {
  const fullPath = resolveVaultFile(relativePath);
  mkdirSync(dirname(fullPath), { recursive: true });
  const md = renderVaultMarkdown(doc);
  writeFileSync(fullPath, md, 'utf-8');
  return md;
}

export function readVaultDocument(relativePath: string): { raw: string; parsed: VaultDocumentModel | null } | null {
  const fullPath = resolveVaultFile(relativePath);
  if (!existsSync(fullPath)) return null;
  const raw = readFileSync(fullPath, 'utf-8');
  return { raw, parsed: parseVaultMarkdown(raw) };
}

export function deleteVaultDocument(relativePath: string, docId: string) {
  const fullPath = resolveVaultFile(relativePath);
  if (existsSync(fullPath)) {
    rmSync(fullPath, { force: true });
  }
  const assetsDir = resolveDocAssetsDir(docId);
  if (existsSync(assetsDir)) {
    rmSync(assetsDir, { recursive: true, force: true });
  }
}

export function listDocAssets(docId: string): string[] {
  const assetsDir = resolveDocAssetsDir(docId);
  if (!existsSync(assetsDir)) return [];
  return readdirSync(assetsDir).filter((f) => {
    const st = statSync(join(assetsDir, f));
    return st.isFile();
  });
}

export function saveDocAsset(docId: string, filename: string, data: Uint8Array): string {
  const dir = resolveDocAssetsDir(docId);
  mkdirSync(dir, { recursive: true });
  const safeName = filename
    .replace(/[/\\:*?"<>|\x00-\x1f]+/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120) || 'asset.bin';
  const target = resolve(dir, safeName);
  if (!target.startsWith(dir + sep)) {
    throw new Error('非法的资产文件名');
  }
  writeFileSync(target, data);
  return safeName;
}

export function walkVaultMarkdownFiles(): string[] {
  const results: string[] = [];
  function walk(dir: string) {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full);
      } else if (entry.endsWith('.md')) {
        results.push(relative(PATHS.VAULT_DIR, full).replace(/\\/g, '/'));
      }
    }
  }
  walk(PATHS.VAULT_DOCS_DIR);
  return results;
}
