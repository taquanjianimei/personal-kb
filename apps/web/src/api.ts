import type {
  DocStatus,
  DocumentDetail,
  DocumentRecord,
  JobRecord,
  ModelInfo,
  ModelRouteBinding,
  ProviderPublicConfig,
  ProviderType,
  TagRecord,
} from '@kb/shared';

const LEGACY_TOKEN_KEY = 'personal_kb_api_token';

export function consumeLegacyToken(): string {
  const token = localStorage.getItem(LEGACY_TOKEN_KEY) || '';
  if (token) {
    localStorage.removeItem(LEGACY_TOKEN_KEY);
  }
  return token;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers || {});
  if (!(init?.body instanceof FormData) && !headers.has('Content-Type') && init?.body) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(path, { credentials: 'same-origin', ...init, headers });
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const data: any = await res.json();
      if (data?.error) msg = data.error;
    } catch {
      // ignore
    }
    throw new ApiError(res.status, msg);
  }
  return res.json() as Promise<T>;
}

export interface StatsResponse {
  total_documents: number;
  inbox_count: number;
  reading_count: number;
  archived_count: number;
  tag_count: number;
  active_jobs: number;
  categories: Array<{ category: string; count: number }>;
  platforms: Array<{ platform: string; count: number }>;
  default_categories: string[];
}

export const api = {
  health: () =>
    req<{ ok: boolean; version: string; auth_required: boolean; wecom_enabled?: boolean; vault_dir?: string }>(
      '/api/health'
    ),
  createSession: (token: string) =>
    req<{ ok: boolean; auth_required: boolean }>('/api/auth/session', {
      method: 'POST',
      body: JSON.stringify({ token: token.trim() }),
    }),
  clearSession: () =>
    req<{ ok: boolean }>('/api/auth/session', {
      method: 'DELETE',
    }),
  stats: () => req<StatsResponse>('/api/stats'),

  listDocuments: (params: {
    q?: string;
    status?: string;
    category?: string;
    platform?: string;
    tag?: string;
    limit?: number;
    offset?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params.q) sp.set('q', params.q);
    if (params.status && params.status !== 'all') sp.set('status', params.status);
    if (params.category && params.category !== 'all') sp.set('category', params.category);
    if (params.platform && params.platform !== 'all') sp.set('platform', params.platform);
    if (params.tag) sp.set('tag', params.tag);
    if (params.limit) sp.set('limit', String(params.limit));
    if (params.offset) sp.set('offset', String(params.offset));
    const qs = sp.toString();
    return req<{ items: DocumentRecord[]; total: number }>(`/api/documents${qs ? `?${qs}` : ''}`);
  },

  getDocument: (id: string) => req<DocumentDetail>(`/api/documents/${encodeURIComponent(id)}`),

  updateDocument: (
    id: string,
    patch: Partial<{
      title: string;
      status: DocStatus;
      category: string;
      tags: string[];
      summary: string;
      key_points: string[];
      body_markdown: string;
    }>
  ) =>
    req<DocumentRecord>(`/api/documents/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  saveNotes: (id: string, personal_notes: string) =>
    req<{ ok: boolean; personal_notes: string; updated_at: string }>(
      `/api/documents/${encodeURIComponent(id)}/notes`,
      {
        method: 'PUT',
        body: JSON.stringify({ personal_notes }),
      }
    ),

  reprocessDocument: (id: string, opts?: { provider_id?: string; model?: string }) =>
    req<JobRecord>(`/api/documents/${encodeURIComponent(id)}/reprocess`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    }),

  deleteDocument: (id: string) =>
    req<{ ok: boolean }>(`/api/documents/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  ingestUrl: (payload: { input: string; title?: string; tags?: string[]; category?: string; force?: boolean }) =>
    req<JobRecord>('/api/ingest/url', { method: 'POST', body: JSON.stringify(payload) }),

  ingestText: (payload: { title?: string; content: string; tags?: string[]; category?: string }) =>
    req<JobRecord>('/api/ingest/text', { method: 'POST', body: JSON.stringify(payload) }),

  ingestFile: (file: File, opts?: { tags?: string[]; category?: string }) => {
    const form = new FormData();
    form.append('file', file);
    if (opts?.tags?.length) form.append('tags', opts.tags.join(','));
    if (opts?.category) form.append('category', opts.category);
    return req<JobRecord>('/api/ingest/file', { method: 'POST', body: form });
  },

  listJobs: () => req<{ items: JobRecord[] }>('/api/jobs'),
  retryJob: (id: string) => req<JobRecord>(`/api/jobs/${encodeURIComponent(id)}/retry`, { method: 'POST' }),
  deleteJob: (id: string) =>
    req<{ ok: boolean; id: string }>(`/api/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  listTags: () => req<{ items: TagRecord[] }>('/api/tags'),
  mergeTags: (source: string, target: string) =>
    req<{ ok: boolean; affected: number; items: TagRecord[] }>('/api/tags/merge', {
      method: 'POST',
      body: JSON.stringify({ source, target }),
    }),
  addTagAlias: (alias: string, target: string) =>
    req<{ ok: boolean; items: TagRecord[] }>('/api/tags/alias', {
      method: 'POST',
      body: JSON.stringify({ alias, target }),
    }),

  getProviders: () =>
    req<{ providers: ProviderPublicConfig[]; routes: ModelRouteBinding[] }>('/api/providers'),

  saveProvider: (payload: {
    id?: string;
    name: string;
    type: ProviderType;
    base_url: string;
    api_key?: string;
    enabled?: boolean;
    default_model?: string | null;
    models_cache?: string[];
  }) => req<ProviderPublicConfig>('/api/providers', { method: 'POST', body: JSON.stringify(payload) }),

  deleteProvider: (id: string) =>
    req<{ ok: boolean }>(`/api/providers/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  previewProviderModels: (payload: {
    provider_id?: string;
    type: ProviderType;
    base_url: string;
    api_key?: string;
  }) =>
    req<{ models: ModelInfo[] }>('/api/providers/models', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  fetchModels: (id: string) =>
    req<{ models: ModelInfo[]; provider: ProviderPublicConfig }>(
      `/api/providers/${encodeURIComponent(id)}/models`,
      { method: 'POST' }
    ),

  testProvider: (id: string, model?: string) =>
    req<{ ok: boolean; model: string; reply: string; latencyMs: number }>(
      `/api/providers/${encodeURIComponent(id)}/test`,
      { method: 'POST', body: JSON.stringify(model ? { model } : {}) }
    ),

  saveRoutes: (routes: ModelRouteBinding[]) =>
    req<{ routes: ModelRouteBinding[] }>('/api/routes', {
      method: 'PUT',
      body: JSON.stringify({ routes }),
    }),

  reindexVault: () =>
    req<{ ok: boolean; indexed: number; skipped: number; removed?: number; errors?: string[] }>(
      '/api/vault/reindex',
      { method: 'POST' }
    ),
};

export function createEventStream(): EventSource {
  // Uses same-origin HttpOnly kb_session cookie when auth is enabled (never exposes token in URL)
  return new EventSource('/api/events');
}
