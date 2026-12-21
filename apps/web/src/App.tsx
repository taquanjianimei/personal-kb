import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_CATEGORIES,
  PLATFORM_LABELS,
  STAGE_LABELS,
  STATUS_LABELS,
  type DocumentRecord,
  type JobRecord,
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
  Tag,
  XCircle,
} from 'lucide-react';
import { api, ApiError, consumeLegacyToken, createEventStream, type StatsResponse } from './api';
import { CaptureModal } from './components/CaptureModal';
import { DocumentReader } from './components/DocumentReader';
import { SettingsModal } from './components/SettingsModal';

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

  // Reset mobile-only jobs nav when resizing back to desktop breakpoint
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

  // Handle Android PWA Web Share Target parameters (?share_url=...&share_text=...)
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

  // Keyboard shortcut Cmd/Ctrl + K for quick search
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

  // Bootstrap session cookie on initial load so <img> assets & SSE work when KB_API_TOKEN is enabled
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
            // Check whether an existing HttpOnly session cookie is already valid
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
    }, 150);
    return () => clearTimeout(timer);
  }, [authReady, authRequired, authVersion, refreshDocuments]);

  useEffect(() => {
    selectedDocIdRef.current = selectedDocId;
  }, [selectedDocId]);

  useEffect(() => {
    refreshMetaRef.current = refreshMeta;
  }, [refreshMeta]);

  useEffect(() => {
    refreshDocumentsRef.current = refreshDocuments;
  }, [refreshDocuments]);

  // Live SSE stream for async pipeline progress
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
        {/* Column 1: Left Sidebar (Desktop) */}
        <aside className="hidden md:flex w-60 shrink-0 flex-col border-r border-[var(--kb-border)] bg-[var(--kb-panel)]">
          <div className="px-4 py-3.5 border-b border-[var(--kb-border)] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-blue-600 text-white flex items-center justify-center font-mono text-xs font-bold">
                KB
              </div>
              <div>
                <div className="text-sm font-semibold leading-tight">Personal KB</div>
                <div className="text-[10px] text-[var(--kb-muted)] font-mono">LOCAL-FIRST VAULT</div>
              </div>
            </div>
            <button
              onClick={() => setDark((d) => !d)}
              className="p-1.5 rounded-lg hover:bg-[var(--kb-subtle)] text-[var(--kb-muted)]"
              title="切换明暗主题"
            >
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>

          <div className="p-3">
            <button
              onClick={() => {
                setInitialShareText(undefined);
                setCaptureOpen(true);
              }}
              className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium shadow-xs transition"
            >
              <Plus className="w-4 h-4" />
              新建采集 / 上传
            </button>
          </div>

          <nav className="flex-1 overflow-y-auto px-2.5 pb-4 space-y-5">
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
                    onClick={() => {
                      setStatusFilter(item.id);
                      setCategoryFilter('all');
                      setTagFilter(null);
                    }}
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition ${
                      active
                        ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400 font-medium'
                        : 'text-[var(--kb-muted)] hover:bg-[var(--kb-subtle)] hover:text-[var(--kb-text)]'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <Icon className="w-3.5 h-3.5" />
                      {item.label}
                    </span>
                    <span className="font-mono text-[11px] opacity-75">{item.count}</span>
                  </button>
                );
              })}
            </div>

            {/* Categories */}
            <div className="space-y-1">
              <div className="px-2.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--kb-muted)]">
                一级分类
              </div>
              {DEFAULT_CATEGORIES.map((cat) => {
                const count = stats?.categories.find((c) => c.category === cat)?.count ?? 0;
                if (count === 0 && categoryFilter !== cat) return null;
                const active = categoryFilter === cat;
                return (
                  <button
                    key={cat}
                    onClick={() => {
                      setCategoryFilter(active ? 'all' : cat);
                      setTagFilter(null);
                    }}
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition ${
                      active
                        ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400 font-medium'
                        : 'text-[var(--kb-muted)] hover:bg-[var(--kb-subtle)] hover:text-[var(--kb-text)]'
                    }`}
                  >
                    <span className="flex items-center gap-2 truncate">
                      <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                      {cat}
                    </span>
                    <span className="font-mono text-[11px] opacity-75">{count}</span>
                  </button>
                );
              })}
            </div>

            {/* Controlled Tags */}
            <div className="space-y-1.5">
              <div className="px-2.5 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[var(--kb-muted)]">
                <span>高频标签</span>
                {tagFilter && (
                  <button
                    onClick={() => setTagFilter(null)}
                    className="text-blue-600 dark:text-blue-400 hover:underline normal-case"
                  >
                    清除
                  </button>
                )}
              </div>
              <div className="px-2 flex flex-wrap gap-1.5">
                {tags
                  .filter((t) => t.doc_count > 0)
                  .slice(0, 24)
                  .map((t) => {
                    const active = tagFilter === t.name;
                    return (
                      <button
                        key={t.id}
                        onClick={() => setTagFilter(active ? null : t.name)}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] border transition ${
                          active
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'bg-[var(--kb-subtle)] border-[var(--kb-border)] text-[var(--kb-muted)] hover:text-[var(--kb-text)]'
                        }`}
                      >
                        <Tag className="w-2.5 h-2.5" />
                        {t.name}
                        <span className="opacity-70 font-mono">{t.doc_count}</span>
                      </button>
                    );
                  })}
                {tags.filter((t) => t.doc_count > 0).length === 0 && (
                  <span className="text-[11px] text-[var(--kb-muted)] px-1">暂无标签</span>
                )}
              </div>
            </div>
          </nav>

          {/* Footer Utilities */}
          <div className="p-2.5 border-t border-[var(--kb-border)] space-y-1">
            <button
              onClick={() => setJobsPanelOpen((v) => !v)}
              className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs hover:bg-[var(--kb-subtle)] text-[var(--kb-muted)] hover:text-[var(--kb-text)] transition"
            >
              <span className="flex items-center gap-2">
                <Activity className={`w-3.5 h-3.5 ${activeJobsCount > 0 ? 'text-blue-500 animate-pulse' : ''}`} />
                解析任务队列
              </span>
              {activeJobsCount > 0 ? (
                <span className="px-1.5 py-0.5 rounded-full bg-blue-600 text-white text-[10px] font-mono">
                  {activeJobsCount} 运行中
                </span>
              ) : (
                <span className="font-mono text-[11px] opacity-70">{jobs.length}</span>
              )}
            </button>
            <button
              onClick={() => setSettingsOpen(true)}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs hover:bg-[var(--kb-subtle)] text-[var(--kb-muted)] hover:text-[var(--kb-text)] transition"
            >
              <Settings className="w-3.5 h-3.5" />
              模型路由与治理设置
            </button>
          </div>
        </aside>

        {/* Column 2: Document Stream / Mobile Jobs View */}
        <section
          className={`${
            selectedDocId ? 'hidden lg:flex' : 'flex'
          } w-full lg:w-96 xl:w-[420px] shrink-0 flex-col border-r border-[var(--kb-border)] bg-[var(--kb-bg)]`}
        >
          {/* Mobile Header */}
          <div className="md:hidden flex items-center justify-between px-4 py-3 border-b border-[var(--kb-border)] bg-[var(--kb-panel)]">
            <div className="flex items-center gap-2">
              <div className="w-6 h-6 rounded-md bg-blue-600 text-white flex items-center justify-center font-mono text-[11px] font-bold">
                KB
              </div>
              <span className="font-semibold text-sm">Personal KB</span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setDark((d) => !d)}
                className="p-1.5 rounded-lg hover:bg-[var(--kb-subtle)] text-[var(--kb-muted)]"
              >
                {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>
              <button
                onClick={() => setSettingsOpen(true)}
                className="p-1.5 rounded-lg hover:bg-[var(--kb-subtle)] text-[var(--kb-muted)]"
              >
                <Settings className="w-4 h-4" />
              </button>
            </div>
          </div>

          {mobileNav === 'jobs' ? (
            <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--kb-muted)] px-1">
                异步采集与解析队列
              </h2>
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
                <div className="text-center py-12 text-xs text-[var(--kb-muted)]">暂无解析任务记录</div>
              )}
            </div>
          ) : (
            <>
              {/* Search & Platform Filter Bar */}
              <div className="p-3 space-y-2 border-b border-[var(--kb-border)] bg-[var(--kb-panel)]">
                <div className="relative">
                  <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--kb-muted)]" />
                  <input
                    ref={searchInputRef}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="中文全文搜索标题、摘要、正文... (Ctrl+K)"
                    className="w-full pl-9 pr-3 py-2 text-xs rounded-xl bg-[var(--kb-bg)] border border-[var(--kb-border)] focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                  />
                </div>
                <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                  <select
                    value={platformFilter}
                    onChange={(e) => setPlatformFilter(e.target.value)}
                    className="text-[11px] rounded-lg bg-[var(--kb-bg)] border border-[var(--kb-border)] px-2 py-1 focus:outline-none"
                  >
                    <option value="all">全部平台</option>
                    {Object.entries(PLATFORM_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>

                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="md:hidden text-[11px] rounded-lg bg-[var(--kb-bg)] border border-[var(--kb-border)] px-2 py-1 focus:outline-none"
                  >
                    <option value="all">全部状态</option>
                    <option value="inbox">收件箱</option>
                    <option value="reading">阅读中</option>
                    <option value="archived">已归档</option>
                  </select>

                  <select
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                    className="md:hidden text-[11px] rounded-lg bg-[var(--kb-bg)] border border-[var(--kb-border)] px-2 py-1 focus:outline-none"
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
                    className="md:hidden text-[11px] rounded-lg bg-[var(--kb-bg)] border border-[var(--kb-border)] px-2 py-1 focus:outline-none max-w-[110px]"
                  >
                    <option value="">全部标签</option>
                    {tags
                      .filter((t) => t.doc_count > 0)
                      .slice(0, 40)
                      .map((t) => (
                        <option key={t.id} value={t.name}>
                          #{t.name} ({t.doc_count})
                        </option>
                      ))}
                  </select>

                  <span className="ml-auto text-[11px] font-mono text-[var(--kb-muted)] shrink-0">
                    {loadingDocs ? '检索中...' : `${totalDocs} 篇`}
                  </span>
                </div>
              </div>

              {/* Document Cards List */}
              <div className="flex-1 overflow-y-auto divide-y divide-[var(--kb-border)]">
                {docs.map((doc) => {
                  const selected = doc.id === selectedDocId;
                  return (
                    <button
                      key={doc.id}
                      onClick={() => setSelectedDocId(doc.id)}
                      className={`w-full text-left p-3.5 transition ${
                        selected
                          ? 'bg-blue-500/[0.08] border-l-2 border-l-blue-600'
                          : 'hover:bg-[var(--kb-panel)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--kb-muted)] font-mono mb-1">
                        <span className="px-1.5 py-0.5 rounded bg-[var(--kb-subtle)] border border-[var(--kb-border)] text-[var(--kb-text)]">
                          {PLATFORM_LABELS[doc.platform] || doc.platform}
                        </span>
                        <span>{doc.category}</span>
                      </div>
                      <h3 className="text-sm font-medium leading-snug line-clamp-2 text-[var(--kb-text)]">
                        {doc.title}
                      </h3>
                      {doc.summary && (
                        <p className="text-xs text-[var(--kb-muted)] line-clamp-2 mt-1.5 leading-relaxed">
                          {doc.summary}
                        </p>
                      )}
                      <div className="flex flex-wrap items-center gap-1 mt-2">
                        {doc.tags.slice(0, 4).map((tag) => (
                          <span
                            key={tag}
                            className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--kb-subtle)] text-[var(--kb-muted)]"
                          >
                            #{tag}
                          </span>
                        ))}
                        <span className="ml-auto text-[10px] font-mono text-[var(--kb-muted)]">
                          {new Date(doc.updated_at).toLocaleDateString('zh-CN')}
                        </span>
                      </div>
                    </button>
                  );
                })}

                {docs.length < totalDocs && (
                  <div className="p-3 text-center">
                    <button
                      onClick={() => void handleLoadMore()}
                      disabled={loadingMore}
                      className="w-full py-2 text-xs font-medium rounded-xl border border-[var(--kb-border)] bg-[var(--kb-panel)] hover:bg-[var(--kb-subtle)] text-[var(--kb-muted)] hover:text-[var(--kb-text)] disabled:opacity-50 transition"
                    >
                      {loadingMore
                        ? '加载中...'
                        : `加载更多（已显示 ${docs.length} / ${totalDocs} 篇）`}
                    </button>
                  </div>
                )}

                {!loadingDocs && docs.length === 0 && (
                  <div className="py-16 px-6 text-center space-y-3">
                    <p className="text-sm font-medium">知识库还是空的</p>
                    <p className="text-xs text-[var(--kb-muted)]">
                      粘贴一个博客/知乎/小红书/X 链接，或上传一份 PDF/Markdown 文档试试吧。
                    </p>
                    <button
                      onClick={() => setCaptureOpen(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl bg-blue-600 hover:bg-blue-700 text-white"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      立即采集第一篇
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
      <div className="md:hidden shrink-0 grid grid-cols-3 border-t border-[var(--kb-border)] bg-[var(--kb-panel)] pb-[env(safe-area-inset-bottom)]">
        <button
          onClick={() => {
            setMobileNav('library');
            setSelectedDocId(null);
          }}
          className={`flex flex-col items-center py-2.5 text-[11px] gap-0.5 ${
            mobileNav === 'library' ? 'text-blue-600 dark:text-blue-400 font-medium' : 'text-[var(--kb-muted)]'
          }`}
        >
          <Layers className="w-4 h-4" />
          知识库
        </button>
        <button
          onClick={() => {
            setInitialShareText(undefined);
            setCaptureOpen(true);
          }}
          className="flex flex-col items-center py-2.5 text-[11px] gap-0.5 text-blue-600 dark:text-blue-400 font-medium"
        >
          <Plus className="w-5 h-5" />
          采集入库
        </button>
        <button
          onClick={() => {
            setSelectedDocId(null);
            setMobileNav('jobs');
          }}
          className={`flex flex-col items-center py-2.5 text-[11px] gap-0.5 ${
            mobileNav === 'jobs' ? 'text-blue-600 dark:text-blue-400 font-medium' : 'text-[var(--kb-muted)]'
          }`}
        >
          <Activity className={`w-4 h-4 ${activeJobsCount > 0 ? 'animate-pulse text-blue-500' : ''}`} />
          队列{activeJobsCount > 0 ? ` (${activeJobsCount})` : ''}
        </button>
      </div>

      {/* Desktop Floating Jobs Drawer */}
      {jobsPanelOpen && (
        <div className="hidden md:flex fixed bottom-4 left-64 z-40 w-96 max-h-[65vh] flex-col rounded-2xl bg-[var(--kb-panel)] border border-[var(--kb-border)] shadow-2xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--kb-border)] flex items-center justify-between">
            <span className="text-xs font-semibold">异步解析任务队列（SSE 实时推送）</span>
            <button
              onClick={() => setJobsPanelOpen(false)}
              className="text-xs text-[var(--kb-muted)] hover:text-[var(--kb-text)]"
            >
              关闭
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
              <div className="py-8 text-center text-xs text-[var(--kb-muted)]">暂无任务</div>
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
            showToast('采集任务已入队，正在后台解析');
          } else {
            setJobsPanelOpen(true);
          }
          void refreshMeta();
        }}
      />

      {toast && (
        <div className="fixed top-4 right-4 z-[70] max-w-xs rounded-xl border border-[var(--kb-border)] bg-[var(--kb-panel)] px-3.5 py-2.5 text-xs shadow-xl">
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
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <form
            onSubmit={handleUnlock}
            className="w-full max-w-sm rounded-2xl border border-[var(--kb-border)] bg-[var(--kb-panel)] p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-blue-600/15 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                <KeyRound className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold">访问验证</h2>
                <p className="text-xs text-[var(--kb-muted)]">此实例已开启 KB_API_TOKEN 鉴权</p>
              </div>
            </div>
            <input
              type="password"
              autoFocus
              value={authTokenInput}
              onChange={(e) => setAuthTokenInput(e.target.value)}
              placeholder="输入服务端 KB_API_TOKEN"
              className="w-full rounded-xl bg-[var(--kb-bg)] border border-[var(--kb-border)] px-3.5 py-2.5 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-500/40"
            />
            {authError && (
              <div className="text-xs text-red-500 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
                {authError}
              </div>
            )}
            <button
              type="submit"
              disabled={authSubmitting}
              className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-medium transition"
            >
              {authSubmitting ? '验证中...' : '解锁知识库'}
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

  return (
    <div className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] p-3 space-y-1.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium truncate">{job.input_preview}</span>
        <span className="shrink-0 flex items-center gap-1 font-mono text-[11px]">
          {isDone ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
          ) : isFailed ? (
            <XCircle className="w-3.5 h-3.5 text-red-500" />
          ) : (
            <Loader2 className="w-3.5 h-3.5 text-blue-500 animate-spin" />
          )}
          {STAGE_LABELS[job.stage] || job.stage}
        </span>
      </div>
      {lastLog && <p className="text-[11px] text-[var(--kb-muted)] line-clamp-2">{lastLog.message}</p>}
      <div className="flex items-center justify-between pt-1">
        <span className="text-[10px] font-mono text-[var(--kb-muted)]">
          {new Date(job.updated_at).toLocaleTimeString('zh-CN')}
        </span>
        <div className="flex items-center gap-2">
          {job.doc_id && (
            <button
              onClick={() => onOpenDoc(job.doc_id!)}
              className="text-[11px] text-blue-600 dark:text-blue-400 hover:underline"
            >
              查看文档
            </button>
          )}
          {isFailed && (
            <button
              onClick={() => onRetry(job.id)}
              className="inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400 hover:underline"
            >
              <RefreshCw className="w-3 h-3" />
              重试
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
