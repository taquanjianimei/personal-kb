export type SourceType = 'web' | 'file' | 'text' | 'clip';

export type JobInputType = SourceType | 'reprocess';

export type Platform =
  | 'blog'
  | 'zhihu'
  | 'x'
  | 'xiaohongshu'
  | 'douyin'
  | 'wechat'
  | 'github'
  | 'youtube'
  | 'pdf'
  | 'docx'
  | 'markdown'
  | 'manual';

export type DocStatus = 'inbox' | 'reading' | 'archived';

export type JobStage =
  | 'QUEUED'
  | 'NORMALIZED'
  | 'FETCHING'
  | 'ASSET_LOCALIZING'
  | 'AI_ENRICHING'
  | 'INDEXING'
  | 'READY'
  | 'FAILED';

export type ProviderType = 'openai-compatible' | 'anthropic' | 'gemini' | 'ollama';

export type ModelTaskRole = 'summary_model' | 'tagging_model' | 'vision_model' | 'embedding_model';

export const DEFAULT_CATEGORIES = [
  'AI工程',
  '前端开发',
  '后端架构',
  '产品设计',
  '效率工具',
  '商业认知',
  '阅读笔记',
  '生活杂记',
  '未分类',
] as const;

export const PLATFORM_LABELS: Record<Platform, string> = {
  blog: '博客/网页',
  zhihu: '知乎',
  x: 'X / Twitter',
  xiaohongshu: '小红书',
  douyin: '抖音',
  wechat: '微信公众号',
  github: 'GitHub',
  youtube: 'YouTube',
  pdf: 'PDF 文档',
  docx: 'Word 文档',
  markdown: 'Markdown',
  manual: '纯文本笔记',
};

export const STATUS_LABELS: Record<DocStatus, string> = {
  inbox: '收件箱',
  reading: '阅读中',
  archived: '已归档',
};

export const STAGE_LABELS: Record<JobStage, string> = {
  QUEUED: '排队中',
  NORMALIZED: '链接清洗与去重',
  FETCHING: '内容抓取与提取',
  ASSET_LOCALIZING: '媒体资产本地化',
  AI_ENRICHING: '大模型摘要与打标',
  INDEXING: '落盘与索引构建',
  READY: '已完成',
  FAILED: '处理失败',
};

export interface StageLogEntry {
  stage: JobStage;
  message: string;
  at: string;
  durationMs?: number;
}

export interface DocumentRecord {
  id: string;
  title: string;
  source_type: SourceType;
  platform: Platform;
  canonical_url: string | null;
  content_hash: string | null;
  file_path: string;
  status: DocStatus;
  category: string;
  summary: string;
  key_points: string[];
  author: string | null;
  published_at: string | null;
  summary_model: string | null;
  tags: string[];
  created_at: string;
  updated_at: string;
}

export interface DocumentDetail extends DocumentRecord {
  raw_markdown: string;
  personal_notes: string;
  body_markdown: string;
  assets: string[];
}

export interface TagRecord {
  id: number;
  name: string;
  doc_count: number;
  aliases: string[];
}

export interface JobRecord {
  id: string;
  doc_id: string | null;
  input_type: JobInputType;
  input_preview: string;
  stage: JobStage;
  retry_count: number;
  error_stage: JobStage | null;
  error_message: string | null;
  stage_logs: StageLogEntry[];
  created_at: string;
  updated_at: string;
}

export interface ProviderConfig {
  id: string;
  name: string;
  type: ProviderType;
  base_url: string;
  api_key: string;
  enabled: boolean;
  default_model: string | null;
  models_cache: string[];
  created_at: string;
  updated_at: string;
}

export interface ProviderPublicConfig extends Omit<ProviderConfig, 'api_key'> {
  has_api_key: boolean;
  api_key_masked: string;
}

export interface ModelRouteBinding {
  role: ModelTaskRole;
  provider_id: string | null;
  model: string | null;
}

export interface ModelInfo {
  id: string;
  name: string;
}

export interface IngestUrlPayload {
  input: string;
  title?: string;
  tags?: string[];
  category?: string;
  force?: boolean;
}

export interface IngestTextPayload {
  title?: string;
  content: string;
  platform?: Platform;
  tags?: string[];
  category?: string;
}

export interface IngestClipPayload {
  url: string;
  title?: string;
  author?: string;
  html?: string;
  markdown?: string;
  text?: string;
  images?: string[];
  published_at?: string;
  tags?: string[];
  category?: string;
  force?: boolean;
}

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  'fbclid',
  'gclid',
  'spm',
  'spm_id_from',
  'from',
  'isappinstalled',
  'xsec_token',
  'xsec_source',
  'xhsshare',
  'appuid',
  'apptime',
  'share_id',
  'share_source',
  'share_medium',
  's',
  't',
  'vd_source',
  'chksm',
  'scene',
  'subscene',
]);

const joinDomain = (...parts: string[]) => parts.join('.');

const PLATFORM_HOST_RULES: Array<{ platform: Platform; exact?: string[]; contains?: string[] }> = [
  { platform: 'zhihu', contains: [joinDomain('zhihu', 'com')] },
  {
    platform: 'x',
    exact: [joinDomain('x', 'com'), joinDomain('t', 'co')],
    contains: ['.' + joinDomain('x', 'com'), joinDomain('twitter', 'com')],
  },
  {
    platform: 'xiaohongshu',
    contains: [joinDomain('xiaohongshu', 'com'), joinDomain('xhslink', 'com')],
  },
  {
    platform: 'douyin',
    contains: [joinDomain('douyin', 'com'), joinDomain('iesdouyin', 'com')],
  },
  {
    platform: 'wechat',
    contains: [joinDomain('mp', 'weixin', 'qq', 'com'), joinDomain('weixin', 'qq', 'com')],
  },
  { platform: 'github', contains: [joinDomain('github', 'com')] },
  {
    platform: 'youtube',
    exact: [joinDomain('youtu', 'be')],
    contains: [joinDomain('youtube', 'com')],
  },
];

export function extractUrlFromShareText(raw: string): string | null {
  const trimmed = raw.trim();
  const match = trimmed.match(/https?:\/\/[^\s<>"'\]）】」》]+/i);
  if (!match) return null;
  return match[0].replace(/[.,;!?，。；！？、]+$/, '');
}

export function isSafeHttpUrl(rawUrl?: string | null): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function normalizeUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    parsed.hash = '';
    const toDelete: string[] = [];
    parsed.searchParams.forEach((_, key) => {
      if (TRACKING_PARAMS.has(key.toLowerCase()) || key.toLowerCase().startsWith('utm_')) {
        toDelete.push(key);
      }
    });
    for (const key of toDelete) {
      parsed.searchParams.delete(key);
    }
    parsed.searchParams.sort();
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }
    return parsed.toString();
  } catch {
    return rawUrl.trim();
  }
}

export function detectPlatform(url?: string | null, filename?: string | null): Platform {
  if (url) {
    try {
      const host = new URL(url).hostname.toLowerCase();
      for (const rule of PLATFORM_HOST_RULES) {
        if (rule.exact?.includes(host)) return rule.platform;
        if (rule.contains?.some((part) => host.includes(part))) return rule.platform;
      }
      return 'blog';
    } catch {
      return 'blog';
    }
  }
  if (filename) {
    const lower = filename.toLowerCase();
    if (lower.endsWith('.pdf')) return 'pdf';
    if (lower.endsWith('.docx') || lower.endsWith('.doc')) return 'docx';
    if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  }
  return 'manual';
}

export function slugifyFilename(input: string, maxLen = 48): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]+/gu, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-');
  const slice = cleaned.slice(0, maxLen).replace(/^-+|-+$/g, '');
  return slice || 'untitled';
}
