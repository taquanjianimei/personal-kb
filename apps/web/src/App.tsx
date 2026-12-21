import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_CATEGORIES,
  PLATFORM_LABELS,
  STAGE_LABELS,
  STATUS_LABELS,
  type DocumentRecord,
  type JobRecord,
  type JobStage,
  type TagRecord,
} from '@kb/shared';
import {
  Activity,
  Archive,
  BookOpen,
  CheckCircle2,
  FolderOpen,
  Inbox,
  KeyRound,
  Layers,
  Loader2,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sun,
  X,
  XCircle,
} from 'lucide-react';
import { api, ApiError, consumeLegacyToken, createEventStream, type StatsResponse } from './api';
import { CaptureModal } from './components/CaptureModal';
import { DocumentReader } from './components/DocumentReader';
import { SettingsModal } from './components/SettingsModal';

const IS_MAC = typeof navigator !== 'undefined' && /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
const SEARCH_KEYCAP = IS_MAC ? '⌘K' : 'Ctrl K';

const PIPELINE_STAGES: JobStage[] = [
  'NORMALIZED',
  'FETCHING',
  'ASSET_LOCALIZING',
  'AI_ENRICHING',
  'INDEXING',
  'READY',
];

function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 128 128"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect width="128" height="128" rx="28" fill="var(--kb-accent)" />
      <rect x="30" y="24" width="68" height="80" rx="6" fill="var(--kb-bg)" />
      <path d="M74 24v28l8-6 8 6V24Z" fill="var(--kb-accent)" />
      <rect x="42" y="62" width="44" height="5" rx="2.5" fill="var(--kb-text)" fillOpacity="0.72" />
      <rect x="42" y="75" width="36" height="5" rx="2.5" fill="var(--kb-text)" fillOpacity="0.45" />
      <rect x="42" y="88" width="24" height="5" rx="2.5" fill="var(--kb-text)" fillOpacity="0.3" />
    </svg>
  );
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}/${m}/${day}`;
}

export function App() {
  const [dark, setDark] = useState(() => {
    const saved = localStorage.getItem('kb_theme');
    if (saved) return saved === 'dark';
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });

  const [docs, setDocs] = useState<DocumentRecord[]>([]);
  const [totalDocs, setTotalDocs] = useState(0);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [tags, setTags] = useState<TagRecord[]>([]);
  const [jobs, setJobs] = useState<JobRecord[]>([]);

  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [docSyncVersion, setDocSyncVersion] = useState(0);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [platformFilter, setPlatformFilter] = useState<string>('all');
  const [tagFilter, setTagFilter] = useState<string | null>(null);

  const [captureOpen, setCaptureOpen] = useState(false);
  const [initialShareText, setInitialShareText] = useState<string | undefined>(undefined);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [jobsPanelOpen, setJobsPanelOpen] = useState(false);
  const [mobileNav, setMobileNav] = useState<'library' | 'jobs'>('library');
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [hasLoadedDocs, setHasLoadedDocs] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);
  const [authTokenInput, setAuthTokenInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authVersion, setAuthVersion] = useState(0);

  const PAGE_SIZE = 40;
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const selectedDocIdRef = useRef<string | null>(null);
  const refreshMetaRef = useRef<() => Promise<void>>(async () => {});
  const refreshDocumentsRef = useRef<() => Promise<void>>(async () => {});
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3200);
  }, []);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) setMobileNav('library');
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('kb_theme', dark ? 'dark' : 'light');
  }, [dark]);

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const shared = [sp.get('share_title'), sp.get('share_text'), sp.get('share_url')]
      .filter(Boolean)
      .join(' ')
      .trim();
    if (shared) {
      setInitialShareText(shared);
      setCaptureOpen(true);
      window.history.replaceState({}, '', '/');
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const refreshMeta = useCallback(async () => {
    try {
      const [s, t, j] = await Promise.all([api.stats(), api.listTags(), api.listJobs()]);
      setStats(s);
      setTags(t.items);
      setJobs(j.items);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthRequired(true);
      }
    }
  }, []);

  const refreshDocuments = useCallback(async () => {
    setLoadingDocs(true);
    try {
      const res = await api.listDocuments({
        q: query.trim() || undefined,
        status: statusFilter,
        category: categoryFilter,
        platform: platformFilter,
        tag: tagFilter || undefined,
        limit: PAGE_SIZE,
        offset: 0,
      });
      setDocs(res.items);
      setTotalDocs(res.total);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthRequired(true);
      }
    } finally {
      setLoadingDocs(false);
      setHasLoadedDocs(true);
    }
  }, [query, statusFilter, categoryFilter, platformFilter, tagFilter]);

  const handleLoadMore = async () => {
    if (loadingMore || docs.length >= totalDocs) return;
    setLoadingMore(true);
    try {
      const res = await api.listDocuments({
        q: query.trim() || undefined,
        status: statusFilter,
        category: categoryFilter,
        platform: platformFilter,
        tag: tagFilter || undefined,
        limit: PAGE_SIZE,
        offset: docs.length,
      });
      setDocs((prev) => {
        const seen = new Set(prev.map((d) => d.id));
        const extra = res.items.filter((d) => !seen.has(d.id));
        return [...prev, ...extra];
      });
      setTotalDocs(res.total);
    } catch (err: any) {
      showToast(err?.message || '加载更多文档失败');
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const health = await api.health();
        if (cancelled) return;
        if (health.auth_required) {
          const legacyToken = consumeLegacyToken();
          if (legacyToken) {
            try {
              await api.createSession(legacyToken);
              if (!cancelled) {
                setAuthRequired(false);
                setAuthVersion((v) => v + 1);
              }
            } catch {
              if (!cancelled) setAuthRequired(true);
            }
          } else {
            try {
              await api.stats();
              if (!cancelled) setAuthRequired(false);
            } catch (err) {
              if (!cancelled && err instanceof ApiError && err.status === 401) {
                setAuthRequired(true);
              }
            }
          }
        }
      } catch {
        // ignore network errors during initial health check
      } finally {
        if (!cancelled) setAuthReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = authTokenInput.trim();
    if (!token) {
      setAuthError('请输入访问 Token');
      return;
    }
    setAuthSubmitting(true);
    setAuthError(null);
    try {
      await api.createSession(token);
      setAuthTokenInput('');
      setAuthRequired(false);
      setAuthVersion((v) => v + 1);
    } catch (err: any) {
      setAuthError(err?.message || 'Token 验证失败');
    } finally {
      setAuthSubmitting(false);
    }
  };

  useEffect(() => {
    if (!authReady || authRequired) return;
    void refreshMeta();
  }, [authReady, authRequired, authVersion, refreshMeta]);

  useEffect(() => {
    if (!authReady || authRequired) return;
    const timer = setTimeout(() => {
      void refreshDocuments();
    }, hasLoadedDocs ? 150 : 0);
    return () => clearTimeout(timer);
  }, [authReady, authRequired, authVersion, hasLoadedDocs, refreshDocuments]);

  useEffect(() => {
    selectedDocIdRef.current = selectedDocId;
  }, [selectedDocId]);

  useEffect(() => {
    refreshMetaRef.current = refreshMeta;
  }, [refreshMeta]);

  useEffect(() => {
    refreshDocumentsRef.current = refreshDocuments;
  }, [refreshDocuments]);

  useEffect(() => {
    if (!authReady || authRequired) return;
    let closed = false;
    const es = createEventStream();
    es.addEventListener('job_updated', (evt) => {
      try {
        const data = JSON.parse((evt as MessageEvent).data);
        const job: JobRecord = data.job;
        setJobs((prev) => {
          const exists = prev.some((j) => j.id === job.id);
          return exists ? prev.map((j) => (j.id === job.id ? job : j)) : [job, ...prev].slice(0, 40);
        });
        if (job.stage === 'READY' || job.stage === 'FAILED') {
          void refreshMetaRef.current();
          void refreshDocumentsRef.current();
        }
      } catch {
        // ignore
      }
    });
    es.addEventListener('document_updated', (evt) => {
      try {
        const data = JSON.parse((evt as MessageEvent).data);
        if (data?.doc?.id && data.doc.id === selectedDocIdRef.current) {
          setDocSyncVersion((v) => v + 1);
        }
      } catch {
        // ignore
      }
      void refreshMetaRef.current();
      void refreshDocumentsRef.current();
    });
    es.addEventListener('document_deleted', (evt) => {
      try {
        const data = JSON.parse((evt as MessageEvent).data);
        if (data?.doc_id) {
          setSelectedDocId((prev) => (prev === data.doc_id ? null : prev));
        }
      } catch {
        // ignore
      }
      void refreshMetaRef.current();
      void refreshDocumentsRef.current();
    });
    es.onerror = () => {
      if (closed) return;
      void api.stats().catch((err) => {
        if (!closed && err instanceof ApiError && err.status === 401) {
          es.close();
          setAuthRequired(true);
        }
      });
    };
    return () => {
      closed = true;
      es.close();
    };
  }, [authReady, authRequired, authVersion]);

  const activeJobsCount = jobs.filter((j) => j.stage !== 'READY' && j.stage !== 'FAILED').length;
  const visibleTags = tags.filter((t) => t.doc_count > 0).slice(0, 24);
  const visibleCategories = DEFAULT_CATEGORIES.filter((cat) => {
    const count = stats?.categories.find((c) => c.category === cat)?.count ?? 0;
    return count > 0 || categoryFilter === cat;
  });

  const handleRetryJob = async (jobId: string) => {
    try {
      await api.retryJob(jobId);
      showToast('已重新触发解析任务');
    } catch (err: any) {
      showToast(err?.message || '重试任务失败');
    }
  };

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-[var(--kb-bg)] text-[var(--kb-text)]">
      {/* Main 3-Column Desktop Shell */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Column 1: Left Navigation Rail (Desktop) */}
        <aside className="hidden md:flex w-60 shrink-0 flex-col border-r border-[var(--kb-border)] bg-[var(--kb-rail)]">
          <div className="h-14 px-4 border-b border-[var(--kb-border)] flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <BrandMark size={24} />
              <span className="kb-serif text-[16px] font-semibold leading-none tracking-[-0.01em] truncate">
                Personal KB
              </span>
            </div>
            <button
              type="button"
              onClick={() => setDark((d) => !d)}
              className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-[var(--kb-muted)] hover:bg-[var(--kb-subtle)] hover:text-[var(--kb-text)] transition-colors"
              title="切换明暗主题"
              aria-label="切换明暗主题"
            >
              {dark ? <Sun className="w-4 h-4" strokeWidth={1.5} /> : <Moon className="w-4 h-4" strokeWidth={1.5} />}
            </button>
          </div>

          <div className="p-3">
            <button
              type="button"
              onClick={() => {
                setInitialShareText(undefined);
                setCaptureOpen(true);
              }}
              className="w-full h-9 flex items-center justify-center gap-2 px-3 rounded-lg bg-[var(--kb-accent)] hover:bg-[var(--kb-accent-hover)] text-[var(--kb-accent-ink)] text-[13px] font-medium shadow-[var(--kb-shadow-sm)] transition-colors active:scale-[0.98]"
            >
              <Plus className="w-4 h-4" strokeWidth={1.75} />
              <span>采集</span>
            </button>
          </div>

          <nav className="flex-1 overflow-y-auto px-3 pb-4">
            {/* Status Views */}
            <div className="space-y-0.5">
              {[
                { id: 'all', label: '全部文档', icon: Layers, count: stats?.total_documents ?? 0 },
                { id: 'inbox', label: STATUS_LABELS.inbox, icon: Inbox, count: stats?.inbox_count ?? 0 },
                { id: 'reading', label: STATUS_LABELS.reading, icon: BookOpen, count: stats?.reading_count ?? 0 },
                { id: 'archived', label: STATUS_LABELS.archived, icon: Archive, count: stats?.archived_count ?? 0 },
              ].map((item) => {
                const Icon = item.icon;
                const active = statusFilter === item.id && categoryFilter === 'all' && !tagFilter;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setStatusFilter(item.id);
                      setCategoryFilter('all');
                      setTagFilter(null);
                    }}
                    className={`w-full h-8 flex items-center justify-between px-2 rounded-lg text-[13px] transition-colors ${
                      active
                        ? 'bg-[var(--kb-panel)] text-[var(--kb-text)] font-medium shadow-[var(--kb-shadow-sm)]'
                        : 'text-[var(--kb-text-secondary)] hover:bg-[var(--kb-subtle)] hover:text-[var(--kb-text)]'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          active ? 'text-[var(--kb-accent-text)]' : 'text-[var(--kb-muted)]'
                        }`}
                        strokeWidth={1.5}
                      />
                      <span className="truncate">{item.label}</span>
                    </span>
                    <span className="kb-mono kb-tabular text-xs text-[var(--kb-muted)]">{item.count}</span>
                  </button>
                );
              })}
            </div>

            {/* Categories */}
            {visibleCategories.length > 0 && (
              <div className="mt-6">
                <div className="px-2 mb-2 text-xs font-medium text-[var(--kb-muted)]">分类</div>
                <div className="space-y-0.5">
                  {visibleCategories.map((cat) => {
                    const count = stats?.categories.find((c) => c.category === cat)?.count ?? 0;
                    const active = categoryFilter === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => {
                          setCategoryFilter(active ? 'all' : cat);
                          setTagFilter(null);
                        }}
                        className={`w-full h-8 flex items-center justify-between px-2 rounded-lg text-[13px] transition-colors ${
                          active
                            ? 'bg-[var(--kb-panel)] text-[var(--kb-text)] font-medium shadow-[var(--kb-shadow-sm)]'
                            : 'text-[var(--kb-text-secondary)] hover:bg-[var(--kb-subtle)] hover:text-[var(--kb-text)]'
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <FolderOpen
                            className={`w-4 h-4 shrink-0 ${
                              active ? 'text-[var(--kb-accent-text)]' : 'text-[var(--kb-muted)]'
                            }`}
                            strokeWidth={1.5}
                          />
                          <span className="truncate">{cat}</span>
                        </span>
                        <span className="kb-mono kb-tabular text-xs text-[var(--kb-muted)]">{count}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Controlled Tags */}
            <div className="mt-6">
              <div className="px-2 mb-2 flex items-center justify-between text-xs font-medium text-[var(--kb-muted)]">
                <span>标签</span>
                {tagFilter && (
                  <button
                    type="button"
                    onClick={() => setTagFilter(null)}
                    className="text-[var(--kb-accent-text)] hover:underline"
                  >
                    清除
                  </button>
                )}
              </div>
              <div className="px-2 flex flex-wrap gap-1.5">
                {visibleTags.map((t) => {
                  const active = tagFilter === t.name;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setTagFilter(active ? null : t.name)}
                      className={`inline-flex items-center gap-1 h-6 px-2 rounded text-xs transition-colors ${
                        active
                          ? 'bg-[var(--kb-accent-soft)] text-[var(--kb-accent-text)] font-medium'
                          : 'bg-[var(--kb-subtle)] text-[var(--kb-text-secondary)] hover:text-[var(--kb-text)]'
                      }`}
                    >
                      <span>{t.name}</span>
                      <span className="kb-mono kb-tabular text-[var(--kb-muted)]">{t.doc_count}</span>
                    </button>
                  );
                })}
                {visibleTags.length === 0 && (
                  <span className="text-xs text-[var(--kb-muted)]">暂无标签</span>
                )}
              </div>
            </div>
          </nav>

          {/* Footer Utilities */}
          <div className="p-3 border-t border-[var(--kb-border)] space-y-0.5 shrink-0">
            <button
              type="button"
              onClick={() => setJobsPanelOpen((v) => !v)}
              className={`w-full h-8 flex items-center justify-between px-2 rounded-lg text-[13px] transition-colors ${
                jobsPanelOpen
                  ? 'bg-[var(--kb-panel)] text-[var(--kb-text)] font-medium shadow-[var(--kb-shadow-sm)]'
                  : 'text-[var(--kb-text-secondary)] hover:bg-[var(--kb-subtle)] hover:text-[var(--kb-text)]'
              }`}
            >
              <span className="flex items-center gap-2">
                <Activity
                  className={`w-4 h-4 shrink-0 ${
                    activeJobsCount > 0 ? 'text-[var(--kb-accent-text)]' : 'text-[var(--kb-muted)]'
                  }`}
                  strokeWidth={1.5}
                />
                <span>解析队列</span>
              </span>
              {activeJobsCount > 0 ? (
                <span className="inline-flex items-center gap-1.5 kb-mono kb-tabular text-xs text-[var(--kb-accent-text)]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--kb-accent)]" />
                  {activeJobsCount}
                </span>
              ) : (
                <span className="kb-mono kb-tabular text-xs text-[var(--kb-muted)]">{jobs.length}</span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="w-full h-8 flex items-center gap-2 px-2 rounded-lg text-[13px] text-[var(--kb-text-secondary)] hover:bg-[var(--kb-subtle)] hover:text-[var(--kb-text)] transition-colors"
            >
              <Settings className="w-4 h-4 shrink-0 text-[var(--kb-muted)]" strokeWidth={1.5} />
              <span>设置</span>
            </button>
          </div>
        </aside>

        {/* Column 2: Document Stream / Mobile Jobs View */}
        <section
          className={`${
            selectedDocId ? 'hidden lg:flex' : 'flex'
          } w-full lg:w-[360px] xl:w-[400px] shrink-0 flex-col border-r border-[var(--kb-border)] bg-[var(--kb-bg)]`}
        >
          {/* Mobile Header */}
          <div className="md:hidden h-14 flex items-center justify-between px-4 border-b border-[var(--kb-border)] bg-[var(--kb-rail)] shrink-0">
            <div className="flex items-center gap-2">
              <BrandMark size={24} />
              <span className="kb-serif text-[16px] font-semibold leading-none tracking-[-0.01em]">
                Personal KB
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setDark((d) => !d)}
                className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-[var(--kb-muted)] hover:bg-[var(--kb-subtle)] hover:text-[var(--kb-text)] transition-colors"
                aria-label="切换明暗主题"
              >
                {dark ? <Sun className="w-4 h-4" strokeWidth={1.5} /> : <Moon className="w-4 h-4" strokeWidth={1.5} />}
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-[var(--kb-muted)] hover:bg-[var(--kb-subtle)] hover:text-[var(--kb-text)] transition-colors"
                aria-label="设置"
              >
                <Settings className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>
          </div>

          {mobileNav === 'jobs' ? (
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-medium text-[var(--kb-text)]">解析队列</h2>
                <span className="kb-mono kb-tabular text-xs text-[var(--kb-muted)]">{jobs.length} 条</span>
              </div>
              {jobs.map((job) => (
                <JobCard
                  key={job.id}
                  job={job}
                  onRetry={handleRetryJob}
                  onOpenDoc={(id) => {
                    setSelectedDocId(id);
                    setMobileNav('library');
                  }}
                />
              ))}
              {jobs.length === 0 && (
                <div className="text-center py-12 text-[13px] text-[var(--kb-muted)]">暂无解析记录</div>
              )}
            </div>
          ) : (
            <>
              {/* Search & Filter Bar */}
              <div className="p-3 space-y-2 border-b border-[var(--kb-border)] bg-[var(--kb-bg)] shrink-0">
                <div className="relative flex items-center">
                  <Search
                    className="w-4 h-4 absolute left-3 text-[var(--kb-muted)] pointer-events-none"
                    strokeWidth={1.5}
                  />
                  <input
                    ref={searchInputRef}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜索"
                    aria-label="搜索文档"
                    className="w-full h-9 pl-9 pr-14 text-[13px] rounded-lg bg-[var(--kb-panel)] border border-[var(--kb-border)] placeholder:text-[var(--kb-muted)] focus:outline-none focus:border-[var(--kb-accent)] transition-colors"
                  />
                  {query ? (
                    <button
                      type="button"
                      onClick={() => setQuery('')}
                      aria-label="清空搜索"
                      className="absolute right-2 w-6 h-6 inline-flex items-center justify-center rounded text-[var(--kb-muted)] hover:text-[var(--kb-text)] transition-colors"
                    >
                      <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                    </button>
                  ) : (
                    <kbd className="hidden sm:inline-flex kb-kbd absolute right-2 pointer-events-none">
                      {SEARCH_KEYCAP}
                    </kbd>
                  )}
                </div>

                <div className="flex items-center gap-2 overflow-x-auto">
                  <select
                    value={platformFilter}
                    onChange={(e) => setPlatformFilter(e.target.value)}
                    aria-label="按来源筛选"
                    className="h-7 px-2 text-xs rounded bg-[var(--kb-subtle)] border border-[var(--kb-border)] text-[var(--kb-text-secondary)] focus:outline-none focus:border-[var(--kb-accent)] transition-colors"
                  >
                    <option value="all">全部来源</option>
                    {Object.entries(PLATFORM_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>

                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    aria-label="按状态筛选"
                    className="md:hidden h-7 px-2 text-xs rounded bg-[var(--kb-subtle)] border border-[var(--kb-border)] text-[var(--kb-text-secondary)] focus:outline-none"
                  >
                    <option value="all">全部状态</option>
                    <option value="inbox">收件箱</option>
                    <option value="reading">阅读中</option>
                    <option value="archived">已归档</option>
                  </select>

                  <select
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                    aria-label="按分类筛选"
                    className="md:hidden h-7 px-2 text-xs rounded bg-[var(--kb-subtle)] border border-[var(--kb-border)] text-[var(--kb-text-secondary)] focus:outline-none"
                  >
                    <option value="all">全部分类</option>
                    {DEFAULT_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>

                  <select
                    value={tagFilter || ''}
                    onChange={(e) => setTagFilter(e.target.value || null)}
                    aria-label="按标签筛选"
                    className="md:hidden h-7 px-2 text-xs rounded bg-[var(--kb-subtle)] border border-[var(--kb-border)] text-[var(--kb-text-secondary)] focus:outline-none max-w-[112px]"
                  >
                    <option value="">全部标签</option>
                    {tags
                      .filter((t) => t.doc_count > 0)
                      .slice(0, 40)
                      .map((t) => (
                        <option key={t.id} value={t.name}>
                          {t.name} ({t.doc_count})
                        </option>
                      ))}
                  </select>

                  <span className="ml-auto kb-mono kb-tabular text-xs text-[var(--kb-muted)] shrink-0">
                    {!hasLoadedDocs || loadingDocs ? '检索中' : `${totalDocs} 篇`}
                  </span>
                </div>
              </div>

              {/* Document Cards List */}
              <div className="flex-1 overflow-y-auto divide-y divide-[var(--kb-border)]">
                {!hasLoadedDocs && (
                  <div className="p-4 space-y-4">
                    {[0, 1, 2].map((i) => (
                      <div key={i} className="space-y-2 py-2">
                        <div className="h-3 w-28 rounded bg-[var(--kb-subtle)]" />
                        <div className="h-4 w-4/5 rounded bg-[var(--kb-subtle)]" />
                        <div className="h-3 w-full rounded bg-[var(--kb-subtle)]" />
                      </div>
                    ))}
                  </div>
                )}

                {hasLoadedDocs &&
                  docs.map((doc) => {
                    const selected = doc.id === selectedDocId;
                    return (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => setSelectedDocId(doc.id)}
                        className={`w-full text-left px-4 py-4 transition-colors ${
                          selected
                            ? 'bg-[var(--kb-panel)] shadow-[inset_2px_0_0_var(--kb-accent)]'
                            : 'hover:bg-[var(--kb-panel)]/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs text-[var(--kb-muted)] kb-tabular">
                          <span className="truncate">
                            {PLATFORM_LABELS[doc.platform] || doc.platform} · {doc.category}
                          </span>
                          <span className="kb-mono shrink-0">{formatShortDate(doc.updated_at)}</span>
                        </div>
                        <h3 className="text-[15px] font-medium leading-[1.45] line-clamp-2 text-[var(--kb-text)] mt-1">
                          {doc.title}
                        </h3>
                        {doc.summary && (
                          <p className="text-[13px] text-[var(--kb-text-secondary)] line-clamp-2 mt-1 leading-[1.55]">
                            {doc.summary}
                          </p>
                        )}
                        {doc.tags.length > 0 && (
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-2 text-xs text-[var(--kb-muted)]">
                            {doc.tags.slice(0, 4).map((tag) => (
                              <span key={tag}>#{tag}</span>
                            ))}
                          </div>
                        )}
                      </button>
                    );
                  })}

                {hasLoadedDocs && docs.length < totalDocs && (
                  <div className="p-4">
                    <button
                      type="button"
                      onClick={() => void handleLoadMore()}
                      disabled={loadingMore}
                      className="w-full h-9 text-[13px] font-medium rounded-lg border border-[var(--kb-border)] bg-[var(--kb-panel)] hover:bg-[var(--kb-subtle)] text-[var(--kb-text-secondary)] hover:text-[var(--kb-text)] disabled:opacity-50 transition-colors"
                    >
                      {loadingMore ? '加载中' : `加载更多（${docs.length} / ${totalDocs}）`}
                    </button>
                  </div>
                )}

                {hasLoadedDocs && !loadingDocs && docs.length === 0 && (
                  <div className="py-16 px-6 text-center space-y-3">
                    <p className="kb-serif text-base font-medium text-[var(--kb-text)]">暂无匹配文档</p>
                    <p className="text-[13px] text-[var(--kb-muted)] leading-relaxed">
                      粘贴网页链接、平台分享文案，或上传本地 Markdown 与 PDF 文件开始归档。
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setInitialShareText(undefined);
                        setCaptureOpen(true);
                      }}
                      className="inline-flex items-center gap-2 h-9 px-4 text-[13px] font-medium rounded-lg bg-[var(--kb-accent)] hover:bg-[var(--kb-accent-hover)] text-[var(--kb-accent-ink)] transition-colors"
                    >
                      <Plus className="w-4 h-4" strokeWidth={1.75} />
                      采集文档
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </section>

        {/* Column 3: Document Reader */}
        <main className={`${selectedDocId ? 'flex' : 'hidden lg:flex'} flex-1 min-w-0 flex-col`}>
          <DocumentReader
            docId={selectedDocId}
            syncVersion={docSyncVersion}
            onBackMobile={() => setSelectedDocId(null)}
            onChanged={() => {
              void refreshDocuments();
              void refreshMeta();
            }}
            onDeleted={() => {
              setSelectedDocId(null);
              void refreshDocuments();
              void refreshMeta();
            }}
          />
        </main>
      </div>

      {/* Mobile Bottom Tab Bar */}
      <div className="md:hidden shrink-0 grid grid-cols-3 border-t border-[var(--kb-border)] bg-[var(--kb-rail)] pb-[env(safe-area-inset-bottom)]">
        <button
          type="button"
          onClick={() => {
            setMobileNav('library');
            setSelectedDocId(null);
          }}
          className={`h-14 flex flex-col items-center justify-center text-xs gap-1 transition-colors ${
            mobileNav === 'library' ? 'text-[var(--kb-accent-text)] font-medium' : 'text-[var(--kb-muted)]'
          }`}
        >
          <Layers className="w-4 h-4" strokeWidth={1.5} />
          <span>文档</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setInitialShareText(undefined);
            setCaptureOpen(true);
          }}
          className="h-14 flex flex-col items-center justify-center text-xs gap-1 text-[var(--kb-accent-text)] font-medium transition-colors"
        >
          <Plus className="w-4 h-4" strokeWidth={1.75} />
          <span>采集</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setSelectedDocId(null);
            setMobileNav('jobs');
          }}
          className={`h-14 flex flex-col items-center justify-center text-xs gap-1 transition-colors ${
            mobileNav === 'jobs' ? 'text-[var(--kb-accent-text)] font-medium' : 'text-[var(--kb-muted)]'
          }`}
        >
          <Activity className="w-4 h-4" strokeWidth={1.5} />
          <span className="kb-tabular">{activeJobsCount > 0 ? `队列 ${activeJobsCount}` : '队列'}</span>
        </button>
      </div>

      {/* Desktop Floating Jobs Drawer */}
      {jobsPanelOpen && (
        <div className="hidden md:flex fixed bottom-4 left-[252px] z-40 w-[380px] max-h-[64vh] flex-col rounded-xl bg-[var(--kb-panel)] border border-[var(--kb-border-strong)] shadow-[var(--kb-shadow-float)] overflow-hidden kb-enter">
          <div className="h-12 px-4 border-b border-[var(--kb-border)] flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-medium text-[var(--kb-text)]">解析队列</span>
              <span className="kb-mono kb-tabular text-xs text-[var(--kb-muted)]">
                {activeJobsCount > 0 ? `${activeJobsCount} 运行中` : `${jobs.length} 条`}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setJobsPanelOpen(false)}
              aria-label="关闭解析队列"
              className="w-7 h-7 inline-flex items-center justify-center rounded text-[var(--kb-muted)] hover:bg-[var(--kb-subtle)] hover:text-[var(--kb-text)] transition-colors"
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {jobs.map((job) => (
              <JobCard
                key={job.id}
                job={job}
                onRetry={handleRetryJob}
                onOpenDoc={(id) => {
                  setSelectedDocId(id);
                  setJobsPanelOpen(false);
                }}
              />
            ))}
            {jobs.length === 0 && (
              <div className="py-8 text-center text-[13px] text-[var(--kb-muted)]">暂无任务</div>
            )}
          </div>
        </div>
      )}

      {/* Modals */}
      <CaptureModal
        open={captureOpen}
        initialUrlText={initialShareText}
        onClose={() => setCaptureOpen(false)}
        onSubmitted={() => {
          if (window.innerWidth < 768) {
            setSelectedDocId(null);
            setMobileNav('jobs');
            showToast('采集任务已入队');
          } else {
            setJobsPanelOpen(true);
          }
          void refreshMeta();
        }}
      />

      {toast && (
        <div
          role="status"
          className="fixed top-4 right-4 z-[70] max-w-xs rounded-lg border border-[var(--kb-border-strong)] bg-[var(--kb-panel)] px-4 py-2 text-[13px] text-[var(--kb-text)] shadow-[var(--kb-shadow-float)] kb-enter"
        >
          {toast}
        </div>
      )}

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onUpdated={() => {
          setAuthVersion((v) => v + 1);
          void refreshMeta();
          void refreshDocuments();
        }}
      />

      {authRequired && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleUnlock}
            className="w-full max-w-sm rounded-2xl border border-[var(--kb-border-strong)] bg-[var(--kb-panel)] p-6 shadow-[var(--kb-shadow-float)] space-y-4 kb-enter"
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-[var(--kb-subtle)] border border-[var(--kb-border)] text-[var(--kb-accent-text)] flex items-center justify-center shrink-0">
                <KeyRound className="w-4 h-4" strokeWidth={1.5} />
              </div>
              <div>
                <h2 className="kb-serif text-base font-semibold text-[var(--kb-text)]">访问验证</h2>
                <p className="text-xs text-[var(--kb-muted)]">已开启 KB_API_TOKEN 鉴权</p>
              </div>
            </div>
            <input
              type="password"
              autoFocus
              value={authTokenInput}
              onChange={(e) => setAuthTokenInput(e.target.value)}
              placeholder="输入访问 Token"
              className="w-full h-10 rounded-lg bg-[var(--kb-bg)] border border-[var(--kb-border)] px-3 text-[13px] kb-mono focus:outline-none focus:border-[var(--kb-accent)] transition-colors"
            />
            {authError && (
              <div className="text-xs text-[var(--kb-neg)] bg-[var(--kb-neg-soft)] rounded-lg px-3 py-2">
                {authError}
              </div>
            )}
            <button
              type="submit"
              disabled={authSubmitting}
              className="w-full h-10 rounded-lg bg-[var(--kb-accent)] hover:bg-[var(--kb-accent-hover)] disabled:opacity-60 text-[var(--kb-accent-ink)] text-[13px] font-medium transition-colors"
            >
              {authSubmitting ? '验证中' : '解锁知识库'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

const JobCard: React.FC<{
  job: JobRecord;
  onRetry: (id: string) => void;
  onOpenDoc: (docId: string) => void;
}> = ({ job, onRetry, onOpenDoc }) => {
  const isDone = job.stage === 'READY';
  const isFailed = job.stage === 'FAILED';
  const lastLog = job.stage_logs[job.stage_logs.length - 1];
  const activeStageIdx = isDone
    ? PIPELINE_STAGES.length - 1
    : isFailed
      ? PIPELINE_STAGES.indexOf(job.error_stage || 'NORMALIZED')
      : PIPELINE_STAGES.indexOf(job.stage);

  return (
    <div className="rounded-lg border border-[var(--kb-border)] bg-[var(--kb-bg)] p-3 space-y-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium truncate text-[var(--kb-text)]">{job.input_preview}</span>
        <span
          className={`shrink-0 inline-flex items-center gap-1 text-xs ${
            isDone
              ? 'text-[var(--kb-pos)]'
              : isFailed
                ? 'text-[var(--kb-neg)]'
                : 'text-[var(--kb-accent-text)]'
          }`}
        >
          {isDone ? (
            <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={1.5} />
          ) : isFailed ? (
            <XCircle className="w-3.5 h-3.5" strokeWidth={1.5} />
          ) : (
            <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
          )}
          {STAGE_LABELS[job.stage] || job.stage}
        </span>
      </div>

      {/* 6-step archival pipeline progress track */}
      <div className="grid grid-cols-6 gap-1" aria-hidden="true">
        {PIPELINE_STAGES.map((stage, idx) => {
          let fillClass = 'bg-[var(--kb-border-strong)]';
          if (isFailed) {
            if (idx < activeStageIdx) fillClass = 'bg-[var(--kb-accent)]';
            else if (idx === activeStageIdx) fillClass = 'bg-[var(--kb-neg)]';
          } else if (isDone || idx <= activeStageIdx) {
            fillClass = 'bg-[var(--kb-accent)]';
          }
          return <span key={stage} className={`h-1 rounded-[2px] ${fillClass}`} />;
        })}
      </div>

      {lastLog && (
        <p className="text-xs text-[var(--kb-muted)] line-clamp-2 leading-relaxed">{lastLog.message}</p>
      )}

      <div className="flex items-center justify-between pt-0.5">
        <span className="kb-mono kb-tabular text-xs text-[var(--kb-muted)]">
          {new Date(job.updated_at).toLocaleTimeString('zh-CN', { hour12: false })}
        </span>
        <div className="flex items-center gap-3">
          {job.doc_id && (
            <button
              type="button"
              onClick={() => onOpenDoc(job.doc_id!)}
              className="text-xs font-medium text-[var(--kb-accent-text)] hover:underline"
            >
              打开
            </button>
          )}
          {isFailed && (
            <button
              type="button"
              onClick={() => onRetry(job.id)}
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--kb-warn)] hover:underline"
            >
              <RefreshCw className="w-3 h-3" strokeWidth={1.5} />
              重试
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
