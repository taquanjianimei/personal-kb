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
import { toast } from 'sonner';
import { api, ApiError, consumeLegacyToken, createEventStream, type StatsResponse } from './api';
import { CaptureModal } from './components/CaptureModal';
import { DocumentReader } from './components/DocumentReader';
import { SettingsModal } from './components/SettingsModal';
import { Button } from './components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './components/ui/dialog';
import { Input } from './components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from './components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './components/ui/select';
import { Separator } from './components/ui/separator';
import { Toaster } from './components/ui/sonner';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from './components/ui/tooltip';

const IS_MAC =
  typeof navigator !== 'undefined' &&
  /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
const SEARCH_KEYCAP = IS_MAC ? '⌘K' : 'Ctrl K';

const PIPELINE_STAGES: JobStage[] = [
  'NORMALIZED',
  'FETCHING',
  'ASSET_LOCALIZING',
  'AI_ENRICHING',
  'INDEXING',
  'READY',
];

function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 128 128" aria-hidden="true" className="shrink-0">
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
    const docParam = sp.get('doc')?.trim();
    const shared = [sp.get('share_title'), sp.get('share_text'), sp.get('share_url')]
      .filter(Boolean)
      .join(' ')
      .trim();
    if (docParam) {
      setSelectedDocId(docParam);
    }
    if (shared) {
      setInitialShareText(shared);
      setCaptureOpen(true);
    }
    if (docParam || shared) {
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
      toast.error(err?.message || '加载更多文档失败');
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
    const timer = setTimeout(
      () => {
        void refreshDocuments();
      },
      hasLoadedDocs ? 150 : 0
    );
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
    es.addEventListener('job_deleted', (evt) => {
      try {
        const data = JSON.parse((evt as MessageEvent).data);
        if (data?.job_id) {
          setJobs((prev) => prev.filter((j) => j.id !== data.job_id));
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
      toast.success('已重新触发解析任务');
    } catch (err: any) {
      toast.error(err?.message || '重试任务失败');
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    try {
      await api.deleteJob(jobId);
      setJobs((prev) => prev.filter((j) => j.id !== jobId));
      toast.success('已删除任务记录');
    } catch (err: any) {
      toast.error(err?.message || '删除任务失败');
    }
  };

  return (
    <TooltipProvider delayDuration={300}>
      <div className="h-screen w-screen overflow-hidden flex flex-col bg-background text-foreground">
        {/* Main 3-Column Desktop Shell */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Column 1: Left Navigation Rail (Desktop) */}
          <aside className="hidden md:flex w-60 shrink-0 flex-col border-r border-border bg-rail">
            <div className="h-14 px-4 border-b border-border flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <BrandMark size={24} />
                <span className="kb-serif text-[16px] font-semibold leading-none tracking-[-0.01em] truncate">
                  Personal KB
                </span>
              </div>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => setDark((d) => !d)}
                    aria-label="切换明暗主题"
                  >
                    {dark ? <Sun strokeWidth={1.5} /> : <Moon strokeWidth={1.5} />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right">{dark ? '浅色主题' : '深色主题'}</TooltipContent>
              </Tooltip>
            </div>

            <div className="p-3">
              <Button
                className="w-full"
                onClick={() => {
                  setJobsPanelOpen(false);
                  setInitialShareText(undefined);
                  setCaptureOpen(true);
                }}
              >
                <Plus strokeWidth={1.75} />
                <span>采集</span>
              </Button>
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
                      className={`w-full h-8 flex items-center justify-between px-2 rounded-lg text-[13px] transition-[background-color,color,box-shadow] duration-150 ${
                        active
                          ? 'bg-card text-foreground font-medium shadow-surface border border-border'
                          : 'border border-transparent text-text-secondary hover:bg-secondary hover:text-foreground'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <Icon
                          className={`w-4 h-4 shrink-0 ${
                            active ? 'text-accent-foreground' : 'text-muted-foreground'
                          }`}
                          strokeWidth={1.5}
                        />
                        <span className="truncate">{item.label}</span>
                      </span>
                      <span className="kb-mono kb-tabular text-xs text-muted-foreground">{item.count}</span>
                    </button>
                  );
                })}
              </div>

              {/* Categories */}
              {visibleCategories.length > 0 && (
                <div className="mt-6">
                  <div className="px-2 mb-2 text-xs font-medium text-muted-foreground">分类</div>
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
                          className={`w-full h-8 flex items-center justify-between px-2 rounded-lg text-[13px] transition-[background-color,color,box-shadow] duration-150 ${
                            active
                              ? 'bg-card text-foreground font-medium shadow-surface border border-border'
                              : 'border border-transparent text-text-secondary hover:bg-secondary hover:text-foreground'
                          }`}
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <FolderOpen
                              className={`w-4 h-4 shrink-0 ${
                                active ? 'text-accent-foreground' : 'text-muted-foreground'
                              }`}
                              strokeWidth={1.5}
                            />
                            <span className="truncate">{cat}</span>
                          </span>
                          <span className="kb-mono kb-tabular text-xs text-muted-foreground">{count}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Controlled Tags */}
              <div className="mt-6">
                <div className="px-2 mb-2 flex items-center justify-between text-xs font-medium text-muted-foreground">
                  <span>标签</span>
                  {tagFilter && (
                    <button
                      type="button"
                      onClick={() => setTagFilter(null)}
                      className="text-accent-foreground hover:underline"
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
                        className={`inline-flex items-center gap-1 h-6 px-2 rounded border text-xs transition-colors ${
                          active
                            ? 'bg-accent text-accent-foreground border-primary/25 font-medium'
                            : 'bg-secondary/80 border-border text-text-secondary hover:text-foreground hover:border-border-strong'
                        }`}
                      >
                        <span>{t.name}</span>
                        <span className="kb-mono kb-tabular text-muted-foreground">{t.doc_count}</span>
                      </button>
                    );
                  })}
                  {visibleTags.length === 0 && (
                    <span className="text-xs text-muted-foreground">暂无标签</span>
                  )}
                </div>
              </div>
            </nav>

            {/* Footer Utilities */}
            <div className="p-3 border-t border-border space-y-0.5 shrink-0">
              <Popover open={jobsPanelOpen} onOpenChange={setJobsPanelOpen}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className={`w-full h-8 flex items-center justify-between px-2 rounded-lg text-[13px] transition-[background-color,color,box-shadow] duration-150 ${
                      jobsPanelOpen
                        ? 'bg-card text-foreground font-medium shadow-surface border border-border'
                        : 'border border-transparent text-text-secondary hover:bg-secondary hover:text-foreground'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <Activity
                        className={`w-4 h-4 shrink-0 ${
                          activeJobsCount > 0 ? 'text-accent-foreground' : 'text-muted-foreground'
                        }`}
                        strokeWidth={1.5}
                      />
                      <span>解析队列</span>
                    </span>
                    {activeJobsCount > 0 ? (
                      <span className="inline-flex items-center gap-1.5 kb-mono kb-tabular text-xs text-accent-foreground">
                        <span className="w-1.5 h-1.5 rounded-full bg-primary" />
                        {activeJobsCount}
                      </span>
                    ) : (
                      <span className="kb-mono kb-tabular text-xs text-muted-foreground">{jobs.length}</span>
                    )}
                  </button>
                </PopoverTrigger>
                <PopoverContent
                  side="right"
                  align="end"
                  sideOffset={12}
                  className="z-40 w-[380px] p-0 overflow-hidden"
                >
                  <div className="h-11 px-4 border-b border-border flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-medium text-foreground">解析队列</span>
                      <span className="kb-mono kb-tabular text-xs text-muted-foreground">
                        {activeJobsCount > 0 ? `${activeJobsCount} 运行中` : `${jobs.length} 条`}
                      </span>
                    </div>
                  </div>
                  <div className="max-h-[60vh] overflow-y-auto p-3 space-y-2">
                    {jobs.map((job) => (
                      <JobCard
                        key={job.id}
                        job={job}
                        onRetry={handleRetryJob}
                        onDelete={handleDeleteJob}
                        onOpenDoc={(id) => {
                          setSelectedDocId(id);
                          setJobsPanelOpen(false);
                        }}
                      />
                    ))}
                    {jobs.length === 0 && (
                      <div className="py-8 text-center text-[13px] text-muted-foreground">暂无任务</div>
                    )}
                  </div>
                </PopoverContent>
              </Popover>

              <button
                type="button"
                onClick={() => {
                  setJobsPanelOpen(false);
                  setSettingsOpen(true);
                }}
                className="w-full h-8 flex items-center gap-2 px-2 rounded-lg border border-transparent text-[13px] text-text-secondary hover:bg-secondary hover:text-foreground transition-colors"
              >
                <Settings className="w-4 h-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
                <span>设置</span>
              </button>
            </div>
          </aside>

          {/* Column 2: Document Stream / Mobile Jobs View */}
          <section
            className={`${
              selectedDocId ? 'hidden lg:flex' : 'flex'
            } w-full lg:w-[360px] xl:w-[400px] shrink-0 flex-col border-r border-border bg-background`}
          >
            {/* Mobile Header */}
            <div className="md:hidden h-14 flex items-center justify-between px-4 border-b border-border bg-rail shrink-0">
              <div className="flex items-center gap-2">
                <BrandMark size={24} />
                <span className="kb-serif text-[16px] font-semibold leading-none tracking-[-0.01em]">
                  Personal KB
                </span>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setDark((d) => !d)}
                  aria-label="切换明暗主题"
                >
                  {dark ? <Sun strokeWidth={1.5} /> : <Moon strokeWidth={1.5} />}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => {
                    setJobsPanelOpen(false);
                    setSettingsOpen(true);
                  }}
                  aria-label="设置"
                >
                  <Settings strokeWidth={1.5} />
                </Button>
              </div>
            </div>

            {mobileNav === 'jobs' ? (
              <div className="flex-1 overflow-y-auto p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-medium text-foreground">解析队列</h2>
                  <span className="kb-mono kb-tabular text-xs text-muted-foreground">{jobs.length} 条</span>
                </div>
                {jobs.map((job) => (
                  <JobCard
                    key={job.id}
                    job={job}
                    onRetry={handleRetryJob}
                    onDelete={handleDeleteJob}
                    onOpenDoc={(id) => {
                      setSelectedDocId(id);
                      setMobileNav('library');
                    }}
                  />
                ))}
                {jobs.length === 0 && (
                  <div className="text-center py-12 text-[13px] text-muted-foreground">暂无解析记录</div>
                )}
              </div>
            ) : (
              <>
                {/* Search & Filter Bar */}
                <div className="p-3 space-y-2 border-b border-border bg-background shrink-0">
                  <div className="relative flex items-center">
                    <Search
                      className="w-4 h-4 absolute left-3 text-muted-foreground pointer-events-none"
                      strokeWidth={1.5}
                    />
                    <Input
                      ref={searchInputRef}
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="搜索"
                      aria-label="搜索文档"
                      className="pl-9 pr-14"
                    />
                    {query ? (
                      <button
                        type="button"
                        onClick={() => setQuery('')}
                        aria-label="清空搜索"
                        className="absolute right-2 w-6 h-6 inline-flex items-center justify-center rounded text-muted-foreground hover:text-foreground transition-colors"
                      >
                        <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                      </button>
                    ) : (
                      <kbd className="hidden sm:inline-flex kb-kbd absolute right-2 pointer-events-none">
                        {SEARCH_KEYCAP}
                      </kbd>
                    )}
                  </div>

                  <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
                    <Select value={platformFilter} onValueChange={setPlatformFilter}>
                      <SelectTrigger size="xs" className="min-w-[96px]" aria-label="按来源筛选">
                        <SelectValue placeholder="全部来源" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">全部来源</SelectItem>
                        {Object.entries(PLATFORM_LABELS).map(([k, label]) => (
                          <SelectItem key={k} value={k}>
                            {label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    <div className="md:hidden flex items-center gap-1.5">
                      <Select value={statusFilter} onValueChange={setStatusFilter}>
                        <SelectTrigger size="xs" className="min-w-[84px]" aria-label="按状态筛选">
                          <SelectValue placeholder="状态" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">全部状态</SelectItem>
                          <SelectItem value="inbox">收件箱</SelectItem>
                          <SelectItem value="reading">阅读中</SelectItem>
                          <SelectItem value="archived">已归档</SelectItem>
                        </SelectContent>
                      </Select>

                      <Select value={categoryFilter} onValueChange={setCategoryFilter}>
                        <SelectTrigger size="xs" className="min-w-[84px]" aria-label="按分类筛选">
                          <SelectValue placeholder="分类" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">全部分类</SelectItem>
                          {DEFAULT_CATEGORIES.map((cat) => (
                            <SelectItem key={cat} value={cat}>
                              {cat}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>

                      <Select
                        value={tagFilter || '__all__'}
                        onValueChange={(v) => setTagFilter(v === '__all__' ? null : v)}
                      >
                        <SelectTrigger size="xs" className="min-w-[84px]" aria-label="按标签筛选">
                          <SelectValue placeholder="标签" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__all__">全部标签</SelectItem>
                          {tags
                            .filter((t) => t.doc_count > 0)
                            .slice(0, 40)
                            .map((t) => (
                              <SelectItem key={t.id} value={t.name}>
                                {t.name} ({t.doc_count})
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <span className="ml-auto kb-mono kb-tabular text-xs text-muted-foreground shrink-0">
                      {!hasLoadedDocs || loadingDocs ? '检索中' : `${totalDocs} 篇`}
                    </span>
                  </div>
                </div>

                {/* Document Cards List */}
                <div className="flex-1 overflow-y-auto divide-y divide-border">
                  {!hasLoadedDocs && (
                    <div className="p-4 space-y-4">
                      {[0, 1, 2].map((i) => (
                        <div key={i} className="space-y-2 py-2">
                          <div className="h-3 w-28 rounded bg-secondary" />
                          <div className="h-4 w-4/5 rounded bg-secondary" />
                          <div className="h-3 w-full rounded bg-secondary" />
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
                              ? 'bg-card shadow-[inset_2px_0_0_var(--kb-accent)]'
                              : 'hover:bg-card/65'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground kb-tabular">
                            <span className="truncate">
                              {PLATFORM_LABELS[doc.platform] || doc.platform} · {doc.category}
                            </span>
                            <span className="kb-mono shrink-0">{formatShortDate(doc.updated_at)}</span>
                          </div>
                          <h3 className="text-[15px] font-medium leading-[1.45] line-clamp-2 text-foreground mt-1">
                            {doc.title}
                          </h3>
                          {doc.summary && (
                            <p className="text-[13px] text-text-secondary line-clamp-2 mt-1 leading-[1.55]">
                              {doc.summary}
                            </p>
                          )}
                          {doc.tags.length > 0 && (
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-2 text-xs text-muted-foreground">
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
                      <Button
                        variant="outline"
                        className="w-full"
                        onClick={() => void handleLoadMore()}
                        disabled={loadingMore}
                      >
                        {loadingMore ? '加载中' : `加载更多（${docs.length} / ${totalDocs}）`}
                      </Button>
                    </div>
                  )}

                  {hasLoadedDocs && !loadingDocs && docs.length === 0 && (
                    <div className="py-16 px-6 text-center space-y-3">
                      <p className="kb-serif text-base font-medium text-foreground">暂无匹配文档</p>
                      <p className="text-[13px] text-muted-foreground leading-relaxed">
                        粘贴网页链接、平台分享文案，或上传本地 Markdown 与 PDF 文件开始归档。
                      </p>
                      <Button
                        onClick={() => {
                          setInitialShareText(undefined);
                          setCaptureOpen(true);
                        }}
                      >
                        <Plus strokeWidth={1.75} />
                        采集文档
                      </Button>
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
              syncVersion={docSyncVersion + authVersion}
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
              onReprocessQueued={() => {
                if (window.innerWidth >= 768) {
                  setJobsPanelOpen(true);
                }
                toast.success('重解析任务已加入解析队列');
                void refreshMeta();
              }}
            />
          </main>
        </div>

        {/* Mobile Bottom Tab Bar */}
        <div className="md:hidden shrink-0 grid grid-cols-3 border-t border-border bg-rail pb-[env(safe-area-inset-bottom)]">
          <button
            type="button"
            onClick={() => {
              setMobileNav('library');
              setSelectedDocId(null);
            }}
            className={`h-14 flex flex-col items-center justify-center text-xs gap-1 transition-colors ${
              mobileNav === 'library' ? 'text-accent-foreground font-medium' : 'text-muted-foreground'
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
            className="h-14 flex flex-col items-center justify-center text-xs gap-1 text-accent-foreground font-medium transition-colors"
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
              mobileNav === 'jobs' ? 'text-accent-foreground font-medium' : 'text-muted-foreground'
            }`}
          >
            <Activity className="w-4 h-4" strokeWidth={1.5} />
            <span className="kb-tabular">{activeJobsCount > 0 ? `队列 ${activeJobsCount}` : '队列'}</span>
          </button>
        </div>

        {/* Modals */}
        <CaptureModal
          open={captureOpen}
          initialUrlText={initialShareText}
          onClose={() => setCaptureOpen(false)}
          onSubmitted={() => {
            if (window.innerWidth < 768) {
              setSelectedDocId(null);
              setMobileNav('jobs');
              toast.success('采集任务已入队');
            } else {
              setJobsPanelOpen(true);
            }
            void refreshMeta();
          }}
        />

        <SettingsModal
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          onUpdated={() => {
            setAuthVersion((v) => v + 1);
            void refreshMeta();
            void refreshDocuments();
          }}
        />

        <Dialog open={authRequired}>
          <DialogContent hideClose className="sm:max-w-sm">
            <DialogHeader className="pr-5">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-secondary border border-border text-accent-foreground flex items-center justify-center shrink-0">
                  <KeyRound className="w-4 h-4" strokeWidth={1.5} />
                </div>
                <div className="space-y-0.5">
                  <DialogTitle>访问验证</DialogTitle>
                  <DialogDescription>已开启 KB_API_TOKEN 鉴权</DialogDescription>
                </div>
              </div>
            </DialogHeader>
            <form onSubmit={handleUnlock} className="p-5 space-y-4">
              <Input
                type="password"
                autoFocus
                value={authTokenInput}
                onChange={(e) => setAuthTokenInput(e.target.value)}
                placeholder="输入访问 Token"
                className="h-10 kb-mono"
              />
              {authError && (
                <div className="text-xs text-destructive bg-[var(--kb-neg-soft)] rounded-lg px-3 py-2">
                  {authError}
                </div>
              )}
              <Button type="submit" size="lg" className="w-full" disabled={authSubmitting}>
                {authSubmitting ? '验证中' : '解锁知识库'}
              </Button>
            </form>
          </DialogContent>
        </Dialog>

        <Toaster dark={dark} />
      </div>
    </TooltipProvider>
  );
}

const JobCard: React.FC<{
  job: JobRecord;
  onRetry: (id: string) => void;
  onDelete: (id: string) => void;
  onOpenDoc: (docId: string) => void;
}> = ({ job, onRetry, onDelete, onOpenDoc }) => {
  const isDone = job.stage === 'READY';
  const isFailed = job.stage === 'FAILED';
  const lastLog = job.stage_logs[job.stage_logs.length - 1];
  const activeStageIdx = isDone
    ? PIPELINE_STAGES.length - 1
    : isFailed
      ? PIPELINE_STAGES.indexOf(job.error_stage || 'NORMALIZED')
      : PIPELINE_STAGES.indexOf(job.stage);

  return (
    <div className="rounded-lg border border-border bg-background p-3 space-y-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium truncate text-foreground">{job.input_preview}</span>
        <span
          className={`shrink-0 inline-flex items-center gap-1 text-xs ${
            isDone ? 'text-positive' : isFailed ? 'text-destructive' : 'text-accent-foreground'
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
          let fillClass = 'bg-border-strong';
          if (isFailed) {
            if (idx < activeStageIdx) fillClass = 'bg-primary';
            else if (idx === activeStageIdx) fillClass = 'bg-destructive';
          } else if (isDone || idx <= activeStageIdx) {
            fillClass = 'bg-primary';
          }
          return <span key={stage} className={`h-1 rounded-[2px] ${fillClass}`} />;
        })}
      </div>

      {lastLog && (
        <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">{lastLog.message}</p>
      )}

      <Separator />

      <div className="flex items-center justify-between">
        <span className="kb-mono kb-tabular text-xs text-muted-foreground">
          {new Date(job.updated_at).toLocaleTimeString('zh-CN', { hour12: false })}
        </span>
        <div className="flex items-center gap-3">
          {job.doc_id && (
            <button
              type="button"
              onClick={() => onOpenDoc(job.doc_id!)}
              className="text-xs font-medium text-accent-foreground hover:underline"
            >
              打开
            </button>
          )}
          {isFailed && (
            <button
              type="button"
              onClick={() => onRetry(job.id)}
              className="inline-flex items-center gap-1 text-xs font-medium text-warning hover:underline"
            >
              <RefreshCw className="w-3 h-3" strokeWidth={1.5} />
              重试
            </button>
          )}
          {(isDone || isFailed) && (
            <button
              type="button"
              onClick={() => onDelete(job.id)}
              className="text-xs text-muted-foreground hover:text-destructive hover:underline"
            >
              删除
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
