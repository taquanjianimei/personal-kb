import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  DEFAULT_CATEGORIES,
  isSafeHttpUrl,
  PLATFORM_LABELS,
  STATUS_LABELS,
  type DocStatus,
  type DocumentDetail,
  type ProviderPublicConfig,
} from '@kb/shared';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Code2,
  Copy,
  ExternalLink,
  FileText,
  Loader2,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';

interface DocumentReaderProps {
  docId: string | null;
  syncVersion?: number;
  onBackMobile: () => void;
  onChanged: () => void;
  onDeleted: () => void;
}

function resolveAssetSrc(src?: string): string | undefined {
  if (!src) return src;
  if (src.startsWith('../../assets/')) {
    return `/api/assets/${src.slice('../../assets/'.length)}`;
  }
  return src;
}

function copyTextFallback(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text);
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  document.body.removeChild(ta);
  return Promise.resolve();
}

export const DocumentReader: React.FC<DocumentReaderProps> = ({
  docId,
  syncVersion = 0,
  onBackMobile,
  onChanged,
  onDeleted,
}) => {
  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [notes, setNotes] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);
  const [notesSaved, setNotesSaved] = useState(false);
  const [reprocessing, setReprocessing] = useState(false);
  const [reprocessMenuOpen, setReprocessMenuOpen] = useState(false);
  const [providers, setProviders] = useState<ProviderPublicConfig[]>([]);
  const [reprocessProviderId, setReprocessProviderId] = useState('');
  const [reprocessModel, setReprocessModel] = useState('');
  const [showRaw, setShowRaw] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [editingBody, setEditingBody] = useState(false);
  const [bodyDraft, setBodyDraft] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [newTag, setNewTag] = useState('');
  const [addingTag, setAddingTag] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);
  const draftNotesRef = useRef<Map<string, string>>(new Map());
  const activeDocIdRef = useRef<string | null>(null);

  const load = async (id: string, opts?: { silent?: boolean }) => {
    const seq = ++loadSeqRef.current;
    if (!opts?.silent) {
      setLoading(true);
      setError(null);
      setEditingTitle(false);
      setEditingBody(false);
      setReprocessMenuOpen(false);
    }
    try {
      const detail = await api.getDocument(id);
      if (seq !== loadSeqRef.current) return;
      setDoc(detail);
      const cachedDraft = draftNotesRef.current.get(id);
      setNotes(cachedDraft !== undefined ? cachedDraft : detail.personal_notes || '');
      activeDocIdRef.current = id;
    } catch (err: any) {
      if (seq !== loadSeqRef.current) return;
      if (!opts?.silent) {
        setError(err?.message || '加载文档失败');
      }
    } finally {
      if (seq === loadSeqRef.current && !opts?.silent) {
        setLoading(false);
      }
    }
  };

  const prevDocIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (docId) {
      const isSameDocRefresh = prevDocIdRef.current === docId;
      prevDocIdRef.current = docId;
      void load(docId, { silent: isSameDocRefresh });
    } else {
      prevDocIdRef.current = null;
      loadSeqRef.current += 1;
      activeDocIdRef.current = null;
      setDoc(null);
    }
  }, [docId, syncVersion]);

  const notesDirty = Boolean(doc && notes !== (doc.personal_notes || ''));

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (notesDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [notesDirty]);

  if (!docId) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center p-8 text-[var(--kb-muted)]">
        <FileText className="w-10 h-10 mb-3 opacity-40" />
        <p className="text-sm font-medium text-[var(--kb-text)]">选择一篇文档开始阅读</p>
        <p className="text-xs mt-1 max-w-xs">
          所有内容以标准 Markdown + YAML Frontmatter 存储在本地 vault/ 目录，支持实时搜索与 AI 重解析。
        </p>
      </div>
    );
  }

  if (loading && !doc) {
    return (
      <div className="h-full flex items-center justify-center text-[var(--kb-muted)] gap-2 text-sm">
        <Loader2 className="w-4 h-4 animate-spin" />
        加载文档中...
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="h-full flex items-center justify-center text-sm text-red-500">
        {error || '文档不存在'}
      </div>
    );
  }

  const handleStatusChange = async (status: DocStatus) => {
    setError(null);
    try {
      const updated = await api.updateDocument(doc.id, { status });
      setDoc({ ...doc, status: updated.status });
      onChanged();
    } catch (err: any) {
      setError(err?.message || '更新状态失败');
    }
  };

  const handleCategoryChange = async (category: string) => {
    setError(null);
    try {
      const updated = await api.updateDocument(doc.id, { category });
      setDoc({ ...doc, category: updated.category });
      onChanged();
    } catch (err: any) {
      setError(err?.message || '更新分类失败');
    }
  };

  const handleRemoveTag = async (tagToRemove: string) => {
    setError(null);
    try {
      const nextTags = doc.tags.filter((t) => t !== tagToRemove);
      const updated = await api.updateDocument(doc.id, { tags: nextTags });
      setDoc({ ...doc, tags: updated.tags });
      onChanged();
    } catch (err: any) {
      setError(err?.message || '移除标签失败');
    }
  };

  const handleAddTag = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newTag.trim().replace(/^#+/, '');
    if (!cleaned) return;
    setError(null);
    try {
      const nextTags = Array.from(new Set([...doc.tags, cleaned]));
      const updated = await api.updateDocument(doc.id, { tags: nextTags });
      setDoc({ ...doc, tags: updated.tags });
      setNewTag('');
      setAddingTag(false);
      onChanged();
    } catch (err: any) {
      setError(err?.message || '添加标签失败');
    }
  };

  const handleSaveTitle = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = titleDraft.trim();
    if (!trimmed) return;
    setSavingEdit(true);
    setError(null);
    try {
      const updated = await api.updateDocument(doc.id, { title: trimmed });
      setDoc({ ...doc, title: updated.title });
      setEditingTitle(false);
      onChanged();
    } catch (err: any) {
      setError(err?.message || '保存标题失败');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleSaveBody = async () => {
    setSavingEdit(true);
    setError(null);
    try {
      await api.updateDocument(doc.id, { body_markdown: bodyDraft });
      await load(doc.id);
      setEditingBody(false);
      onChanged();
    } catch (err: any) {
      setError(err?.message || '保存正文失败');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleSaveNotes = async () => {
    setSavingNotes(true);
    setError(null);
    try {
      await api.saveNotes(doc.id, notes);
      draftNotesRef.current.delete(doc.id);
      setDoc({ ...doc, personal_notes: notes });
      setNotesSaved(true);
      setTimeout(() => setNotesSaved(false), 1800);
      onChanged();
    } catch (err: any) {
      setError(err?.message || '保存批注失败');
    } finally {
      setSavingNotes(false);
    }
  };

  const handleOpenReprocessMenu = async () => {
    const next = !reprocessMenuOpen;
    setReprocessMenuOpen(next);
    if (next && providers.length === 0) {
      try {
        const res = await api.getProviders();
        setProviders(res.providers.filter((p) => p.enabled));
      } catch {
        // ignore
      }
    }
  };

  const handleReprocess = async (opts?: { provider_id?: string; model?: string }) => {
    setReprocessing(true);
    setReprocessMenuOpen(false);
    setError(null);
    try {
      await api.reprocessDocument(doc.id, opts);
      await load(doc.id);
      onChanged();
    } catch (err: any) {
      setError(err?.message || '重新解析失败');
    } finally {
      setReprocessing(false);
    }
  };

  const handleDelete = async () => {
    if (!window.confirm(`确认删除文档《${doc.title}》及其本地 Vault 文件？`)) return;
    setError(null);
    try {
      await api.deleteDocument(doc.id);
      draftNotesRef.current.delete(doc.id);
      onDeleted();
    } catch (err: any) {
      setError(err?.message || '删除文档失败');
    }
  };

  const handleCopyMarkdown = async () => {
    setError(null);
    try {
      await copyTextFallback(doc.raw_markdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setError('复制失败，请手动选中复制');
    }
  };

  return (
    <div className="h-full flex flex-col bg-[var(--kb-panel)]">
      {/* Top Action Bar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-[var(--kb-border)] bg-[var(--kb-panel)]">
        <div className="flex items-center gap-2">
          <button
            onClick={onBackMobile}
            className="lg:hidden p-1.5 rounded-lg hover:bg-[var(--kb-subtle)] text-[var(--kb-muted)]"
            title="返回列表"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <select
            value={doc.status}
            onChange={(e) => void handleStatusChange(e.target.value as DocStatus)}
            className="text-xs font-medium rounded-lg bg-[var(--kb-subtle)] border border-[var(--kb-border)] px-2.5 py-1.5 focus:outline-none"
          >
            {(['inbox', 'reading', 'archived'] as DocStatus[]).map((st) => (
              <option key={st} value={st}>
                {STATUS_LABELS[st]}
              </option>
            ))}
          </select>

          <select
            value={doc.category}
            onChange={(e) => void handleCategoryChange(e.target.value)}
            className="text-xs rounded-lg bg-[var(--kb-subtle)] border border-[var(--kb-border)] px-2.5 py-1.5 focus:outline-none"
          >
            {DEFAULT_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1.5 relative">
          <div className="inline-flex items-center">
            <button
              onClick={() => void handleReprocess()}
              disabled={reprocessing}
              className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-l-lg bg-[var(--kb-subtle)] hover:bg-blue-500/10 hover:text-blue-600 dark:hover:text-blue-400 border border-[var(--kb-border)] transition disabled:opacity-50"
              title="调用当前配置的模型重新提炼摘要与标签（不会覆盖个人批注）"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${reprocessing ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">重新 AI 解析</span>
            </button>
            <button
              onClick={() => void handleOpenReprocessMenu()}
              disabled={reprocessing}
              className="px-1.5 py-1.5 text-xs rounded-r-lg bg-[var(--kb-subtle)] hover:bg-blue-500/10 hover:text-blue-600 border-y border-r border-[var(--kb-border)] transition disabled:opacity-50"
              title="选择指定模型重解析"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
          </div>

          {reprocessMenuOpen && (
            <div className="absolute right-0 top-10 z-30 w-72 rounded-xl border border-[var(--kb-border)] bg-[var(--kb-panel)] shadow-2xl p-3 space-y-2.5">
              <div className="text-xs font-semibold">指定模型重新解析</div>
              <select
                value={reprocessProviderId}
                onChange={(e) => {
                  const pid = e.target.value;
                  setReprocessProviderId(pid);
                  const found = providers.find((p) => p.id === pid);
                  setReprocessModel(found?.default_model || found?.models_cache[0] || '');
                }}
                className="w-full text-xs rounded-lg bg-[var(--kb-bg)] border border-[var(--kb-border)] px-2.5 py-1.5"
              >
                <option value="">使用默认摘要路由</option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.type})
                  </option>
                ))}
              </select>
              {reprocessProviderId && (
                <>
                  <input
                    list="reprocess-models-list"
                    value={reprocessModel}
                    onChange={(e) => setReprocessModel(e.target.value)}
                    placeholder="输入或选择模型 ID"
                    className="w-full text-xs font-mono rounded-lg bg-[var(--kb-bg)] border border-[var(--kb-border)] px-2.5 py-1.5"
                  />
                  <datalist id="reprocess-models-list">
                    {(providers.find((p) => p.id === reprocessProviderId)?.models_cache ?? []).map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </>
              )}
              <div className="flex justify-end gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => setReprocessMenuOpen(false)}
                  className="px-2.5 py-1 text-xs rounded-lg border border-[var(--kb-border)] hover:bg-[var(--kb-subtle)]"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void handleReprocess(
                      reprocessProviderId
                        ? { provider_id: reprocessProviderId, model: reprocessModel.trim() || undefined }
                        : undefined
                    )
                  }
                  className="px-2.5 py-1 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
                >
                  开始解析
                </button>
              </div>
            </div>
          )}

          <button
            onClick={() => setShowRaw((v) => !v)}
            className={`flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-lg border transition ${
              showRaw
                ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/30'
                : 'bg-[var(--kb-subtle)] border-[var(--kb-border)] text-[var(--kb-muted)] hover:text-[var(--kb-text)]'
            }`}
            title="切换查看完整 Vault Markdown 源码"
          >
            <Code2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{showRaw ? '阅读视图' : 'MD 源码'}</span>
          </button>

          <button
            onClick={() => void handleCopyMarkdown()}
            className="p-1.5 rounded-lg bg-[var(--kb-subtle)] border border-[var(--kb-border)] text-[var(--kb-muted)] hover:text-[var(--kb-text)]"
            title="复制完整 Markdown"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
          </button>

          {isSafeHttpUrl(doc.canonical_url) && (
            <a
              href={doc.canonical_url!}
              target="_blank"
              rel="noopener noreferrer"
              className="p-1.5 rounded-lg bg-[var(--kb-subtle)] border border-[var(--kb-border)] text-[var(--kb-muted)] hover:text-[var(--kb-text)]"
              title="打开原始链接"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}

          <button
            onClick={() => void handleDelete()}
            className="p-1.5 rounded-lg bg-[var(--kb-subtle)] border border-[var(--kb-border)] text-[var(--kb-muted)] hover:text-red-500"
            title="删除文档"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Scrollable Content */}
      <div className="flex-1 overflow-y-auto px-5 sm:px-8 py-6">
        <div className="max-w-3xl mx-auto space-y-6">
          {error && (
            <div className="text-xs text-red-500 bg-red-500/10 border border-red-500/20 rounded-xl px-3.5 py-2.5">
              {error}
            </div>
          )}

          {/* Header Metadata */}
          <header className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--kb-muted)] font-mono">
              <span className="px-2 py-0.5 rounded-md bg-[var(--kb-subtle)] border border-[var(--kb-border)] text-[var(--kb-text)]">
                {PLATFORM_LABELS[doc.platform] || doc.platform}
              </span>
              {doc.author && <span>作者: {doc.author}</span>}
              <span>入库: {new Date(doc.created_at).toLocaleString('zh-CN')}</span>
              {doc.summary_model && (
                <span className="text-blue-600 dark:text-blue-400">模型: {doc.summary_model}</span>
              )}
            </div>

            {editingTitle ? (
              <form onSubmit={handleSaveTitle} className="flex items-center gap-2">
                <input
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  className="flex-1 text-lg sm:text-xl font-semibold rounded-xl bg-[var(--kb-bg)] border border-blue-500 px-3 py-1.5 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg bg-blue-600 text-white disabled:opacity-50"
                >
                  保存
                </button>
                <button
                  type="button"
                  onClick={() => setEditingTitle(false)}
                  className="px-2.5 py-1.5 text-xs rounded-lg border border-[var(--kb-border)]"
                >
                  取消
                </button>
              </form>
            ) : (
              <div className="group flex items-start gap-2">
                <h1 className="text-xl sm:text-2xl font-semibold tracking-tight leading-snug flex-1">
                  {doc.title}
                </h1>
                <button
                  onClick={() => {
                    setTitleDraft(doc.title);
                    setEditingTitle(true);
                  }}
                  className="p-1.5 rounded-lg text-[var(--kb-muted)] opacity-60 group-hover:opacity-100 hover:bg-[var(--kb-subtle)] hover:text-[var(--kb-text)] transition shrink-0"
                  title="编辑标题"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Tags */}
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {doc.tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 text-xs px-2.5 py-0.5 rounded-full bg-[var(--kb-subtle)] border border-[var(--kb-border)]"
                >
                  <Tag className="w-3 h-3 text-[var(--kb-muted)]" />
                  {tag}
                  <button
                    onClick={() => void handleRemoveTag(tag)}
                    className="ml-0.5 text-[var(--kb-muted)] hover:text-red-500"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
              {addingTag ? (
                <form onSubmit={handleAddTag} className="inline-flex items-center gap-1">
                  <input
                    autoFocus
                    value={newTag}
                    onChange={(e) => setNewTag(e.target.value)}
                    onBlur={() => !newTag && setAddingTag(false)}
                    placeholder="输入标签回车"
                    className="text-xs px-2 py-0.5 w-28 rounded-full bg-[var(--kb-bg)] border border-blue-500 focus:outline-none"
                  />
                </form>
              ) : (
                <button
                  onClick={() => setAddingTag(true)}
                  className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border border-dashed border-[var(--kb-border)] text-[var(--kb-muted)] hover:text-[var(--kb-text)]"
                >
                  <Plus className="w-3 h-3" />
                  标签
                </button>
              )}
            </div>
          </header>

          {showRaw ? (
            <pre className="p-4 rounded-xl bg-[var(--kb-subtle)] border border-[var(--kb-border)] text-xs font-mono whitespace-pre-wrap overflow-x-auto leading-relaxed">
              {doc.raw_markdown}
            </pre>
          ) : (
            <>
              {/* AI Summary & Key Points Card */}
              <section className="rounded-2xl bg-blue-500/[0.04] dark:bg-blue-400/[0.06] border border-blue-500/20 p-4 sm:p-5 space-y-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-blue-600 dark:text-blue-400 uppercase tracking-wider">
                  <Sparkles className="w-3.5 h-3.5" />
                  AI 提炼摘要与核心要点
                </div>
                <p className="text-sm leading-relaxed text-[var(--kb-text)]">
                  {doc.summary || '暂无摘要'}
                </p>
                {doc.key_points.length > 0 && (
                  <ul className="space-y-1.5 pt-1 text-sm text-[var(--kb-text)]/90 list-disc pl-5">
                    {doc.key_points.map((pt, idx) => (
                      <li key={idx} className="leading-relaxed">
                        {pt}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {/* Personal Notes Section */}
              <section className="rounded-2xl bg-[var(--kb-subtle)]/60 border border-[var(--kb-border)] p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--kb-muted)] uppercase tracking-wider flex items-center gap-2">
                    个人批注（独立持久化，AI 重解析不会覆盖）
                    {notesDirty && (
                      <span className="text-[10px] font-normal px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400">
                        未保存
                      </span>
                    )}
                  </span>
                  <button
                    onClick={() => void handleSaveNotes()}
                    disabled={savingNotes}
                    className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg bg-[var(--kb-panel)] border border-[var(--kb-border)] hover:border-blue-500/50 transition"
                  >
                    {savingNotes ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : notesSaved ? (
                      <Check className="w-3 h-3 text-emerald-500" />
                    ) : (
                      <Save className="w-3 h-3" />
                    )}
                    {notesSaved ? '已保存' : '保存批注'}
                  </button>
                </div>
                <textarea
                  rows={3}
                  value={notes}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setNotes(nextVal);
                    if (activeDocIdRef.current) {
                      if (nextVal !== (doc.personal_notes || '')) {
                        draftNotesRef.current.set(activeDocIdRef.current, nextVal);
                      } else {
                        draftNotesRef.current.delete(activeDocIdRef.current);
                      }
                    }
                  }}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                      e.preventDefault();
                      void handleSaveNotes();
                    }
                  }}
                  placeholder="在这里记录你的思考、待办或与其他知识的关联（支持 Markdown，Ctrl+S 保存）..."
                  className="w-full rounded-xl bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                />
              </section>

              {/* Full Rendered Archive */}
              <section className="pt-2">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-4 border-b border-[var(--kb-border)]">
                  <span className="text-xs font-semibold text-[var(--kb-muted)] uppercase tracking-wider">
                    原文归档 ({doc.file_path})
                  </span>
                  <div className="flex items-center gap-2">
                    {doc.assets.length > 0 && (
                      <span className="text-xs text-[var(--kb-muted)] font-mono">
                        已本地化 {doc.assets.length} 个附件/图片
                      </span>
                    )}
                    {!editingBody && (
                      <button
                        onClick={() => {
                          setBodyDraft(doc.body_markdown || '');
                          setEditingBody(true);
                        }}
                        className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-subtle)] text-[var(--kb-muted)] hover:text-[var(--kb-text)]"
                      >
                        <Pencil className="w-3 h-3" />
                        编辑正文
                      </button>
                    )}
                  </div>
                </div>

                {doc.assets.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mb-4">
                    {doc.assets.map((asset) => (
                      <a
                        key={asset}
                        href={`/api/assets/${encodeURIComponent(doc.id)}/${encodeURIComponent(asset)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-mono px-2.5 py-1 rounded-lg bg-[var(--kb-subtle)] border border-[var(--kb-border)] text-[var(--kb-muted)] hover:text-blue-600 dark:hover:text-blue-400 hover:border-blue-500/40 transition max-w-full truncate"
                      >
                        <Paperclip className="w-3 h-3 shrink-0" />
                        <span className="truncate">{asset}</span>
                      </a>
                    ))}
                  </div>
                )}

                {editingBody ? (
                  <div className="space-y-2.5">
                    <textarea
                      rows={16}
                      value={bodyDraft}
                      onChange={(e) => setBodyDraft(e.target.value)}
                      className="w-full rounded-xl bg-[var(--kb-bg)] border border-[var(--kb-border)] p-3 text-xs font-mono leading-relaxed focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingBody(false)}
                        className="px-3 py-1.5 text-xs rounded-lg border border-[var(--kb-border)]"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={savingEdit}
                        onClick={() => void handleSaveBody()}
                        className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
                      >
                        {savingEdit ? '保存中...' : '保存正文并同步索引'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <article className="kb-markdown">
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm]}
                      components={{
                        a: ({ href, children, ...props }) => (
                          <a
                            {...props}
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {children}
                          </a>
                        ),
                        img: ({ src, alt, ...props }) => (
                          <img
                            {...props}
                            src={resolveAssetSrc(src)}
                            alt={alt || ''}
                            loading="lazy"
                          />
                        ),
                      }}
                    >
                      {doc.body_markdown || '（无正文内容）'}
                    </ReactMarkdown>
                  </article>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
