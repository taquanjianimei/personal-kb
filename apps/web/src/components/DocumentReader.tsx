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
  MessageSquareText,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';

const IS_MAC = typeof navigator !== 'undefined' && /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
const SAVE_KEYCAP = IS_MAC ? '⌘S' : 'Ctrl S';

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

function formatIndexTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}/${m}/${day} ${hh}:${mm}`;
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
  const notesSectionRef = useRef<HTMLElement | null>(null);
  const notesInputRef = useRef<HTMLTextAreaElement | null>(null);
  const reprocessWrapRef = useRef<HTMLDivElement | null>(null);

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

  useEffect(() => {
    if (!reprocessMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (reprocessWrapRef.current && !reprocessWrapRef.current.contains(e.target as Node)) {
        setReprocessMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [reprocessMenuOpen]);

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
      <div className="h-full flex flex-col items-center justify-center text-center p-8 bg-[var(--kb-panel)]">
        <FileText className="w-8 h-8 mb-4 text-[var(--kb-muted)] opacity-50" strokeWidth={1.25} />
        <p className="kb-serif text-lg font-medium text-[var(--kb-text)]">选择一篇文档</p>
        <p className="text-[13px] text-[var(--kb-muted)] mt-2 max-w-sm leading-relaxed">
          所有文档以 Markdown 与 YAML Frontmatter 归档于本地 vault/ 目录，支持全文检索与独立批注。
        </p>
      </div>
    );
  }

  if (loading && !doc) {
    return (
      <div className="h-full flex items-center justify-center bg-[var(--kb-panel)] text-[var(--kb-muted)] gap-2 text-[13px]">
        <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.5} />
        <span>加载中</span>
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="h-full flex items-center justify-center bg-[var(--kb-panel)] text-[13px] text-[var(--kb-neg)]">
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

  const jumpToNotes = () => {
    if (showRaw) setShowRaw(false);
    requestAnimationFrame(() => {
      notesSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      notesInputRef.current?.focus({ preventScroll: true });
    });
  };

  const indexMetaParts = [
    PLATFORM_LABELS[doc.platform] || doc.platform,
    doc.author ? doc.author : null,
    formatIndexTime(doc.created_at),
    doc.summary_model ? doc.summary_model : null,
  ].filter(Boolean);

  return (
    <div className="h-full flex flex-col bg-[var(--kb-panel)]">
      {/* Top Action Bar */}
      <div className="shrink-0 min-h-14 flex flex-wrap items-center justify-between gap-2 px-4 sm:px-6 py-2 border-b border-[var(--kb-border)] bg-[var(--kb-panel)]">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onBackMobile}
            className="lg:hidden w-8 h-8 inline-flex items-center justify-center rounded-lg hover:bg-[var(--kb-subtle)] text-[var(--kb-muted)] hover:text-[var(--kb-text)] transition-colors"
            title="返回列表"
            aria-label="返回列表"
          >
            <ArrowLeft className="w-4 h-4" strokeWidth={1.5} />
          </button>

          <select
            value={doc.status}
            onChange={(e) => void handleStatusChange(e.target.value as DocStatus)}
            aria-label="阅读状态"
            className="h-8 text-xs font-medium rounded-lg bg-[var(--kb-subtle)] border border-[var(--kb-border)] text-[var(--kb-text)] px-2 focus:outline-none focus:border-[var(--kb-accent)] transition-colors"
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
            aria-label="所属分类"
            className="h-8 text-xs rounded-lg bg-[var(--kb-subtle)] border border-[var(--kb-border)] text-[var(--kb-text-secondary)] px-2 focus:outline-none focus:border-[var(--kb-accent)] transition-colors"
          >
            {DEFAULT_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1" ref={reprocessWrapRef}>
          <div className="relative inline-flex items-center">
            <button
              type="button"
              onClick={() => void handleReprocess()}
              disabled={reprocessing}
              className="h-8 inline-flex items-center gap-1.5 px-3 text-xs font-medium rounded-l-lg bg-[var(--kb-subtle)] hover:text-[var(--kb-accent-text)] border border-[var(--kb-border)] text-[var(--kb-text-secondary)] transition-colors disabled:opacity-50"
              title="使用默认路由重新提炼摘要与标签（保留批注）"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${reprocessing ? 'animate-spin' : ''}`} strokeWidth={1.5} />
              <span className="hidden sm:inline">重解析</span>
            </button>
            <button
              type="button"
              onClick={() => void handleOpenReprocessMenu()}
              disabled={reprocessing}
              className="h-8 w-7 inline-flex items-center justify-center rounded-r-lg bg-[var(--kb-subtle)] hover:text-[var(--kb-accent-text)] border-y border-r border-[var(--kb-border)] text-[var(--kb-muted)] transition-colors disabled:opacity-50"
              title="指定模型重解析"
              aria-label="指定模型重解析"
            >
              <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>

            {reprocessMenuOpen && (
              <div className="absolute right-0 top-10 z-30 w-72 rounded-xl border border-[var(--kb-border-strong)] bg-[var(--kb-panel)] shadow-[var(--kb-shadow-float)] p-4 space-y-3 kb-enter">
                <div className="text-[13px] font-medium text-[var(--kb-text)]">指定模型重解析</div>
                <select
                  value={reprocessProviderId}
                  onChange={(e) => {
                    const pid = e.target.value;
                    setReprocessProviderId(pid);
                    const found = providers.find((p) => p.id === pid);
                    setReprocessModel(found?.default_model || found?.models_cache[0] || '');
                  }}
                  className="w-full h-9 text-xs rounded-lg bg-[var(--kb-bg)] border border-[var(--kb-border)] px-3 focus:outline-none focus:border-[var(--kb-accent)]"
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
                      placeholder="模型 ID"
                      className="w-full h-9 text-xs kb-mono rounded-lg bg-[var(--kb-bg)] border border-[var(--kb-border)] px-3 focus:outline-none focus:border-[var(--kb-accent)]"
                    />
                    <datalist id="reprocess-models-list">
                      {(providers.find((p) => p.id === reprocessProviderId)?.models_cache ?? []).map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                  </>
                )}
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setReprocessMenuOpen(false)}
                    className="h-8 px-3 text-xs rounded-lg border border-[var(--kb-border)] hover:bg-[var(--kb-subtle)] text-[var(--kb-text-secondary)] transition-colors"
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
                    className="h-8 px-3 text-xs font-medium rounded-lg bg-[var(--kb-accent)] hover:bg-[var(--kb-accent-hover)] text-[var(--kb-accent-ink)] transition-colors"
                  >
                    开始解析
                  </button>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={jumpToNotes}
            className="relative h-8 inline-flex items-center gap-1.5 px-2.5 text-xs rounded-lg border border-transparent hover:bg-[var(--kb-subtle)] text-[var(--kb-muted)] hover:text-[var(--kb-text)] transition-colors"
            title="跳至批注"
            aria-label="跳至批注"
          >
            <MessageSquareText className="w-4 h-4" strokeWidth={1.5} />
            {(notesDirty || notes.trim().length > 0) && (
              <span
                className={`absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full ${
                  notesDirty ? 'bg-[var(--kb-warn)]' : 'bg-[var(--kb-accent)]'
                }`}
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => setShowRaw((v) => !v)}
            className={`h-8 inline-flex items-center gap-1.5 px-3 text-xs rounded-lg border transition-colors ${
              showRaw
                ? 'bg-[var(--kb-accent-soft)] text-[var(--kb-accent-text)] border-[var(--kb-border-strong)] font-medium'
                : 'border-transparent hover:bg-[var(--kb-subtle)] text-[var(--kb-muted)] hover:text-[var(--kb-text)]'
            }`}
            title="切换查看 Markdown 源码"
          >
            <Code2 className="w-4 h-4" strokeWidth={1.5} />
            <span className="hidden sm:inline">{showRaw ? '阅读' : '源码'}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleCopyMarkdown()}
            className="w-8 h-8 inline-flex items-center justify-center rounded-lg hover:bg-[var(--kb-subtle)] text-[var(--kb-muted)] hover:text-[var(--kb-text)] transition-colors"
            title="复制 Markdown"
            aria-label="复制 Markdown"
          >
            {copied ? (
              <Check className="w-4 h-4 text-[var(--kb-pos)]" strokeWidth={1.5} />
            ) : (
              <Copy className="w-4 h-4" strokeWidth={1.5} />
            )}
          </button>

          {isSafeHttpUrl(doc.canonical_url) && (
            <a
              href={doc.canonical_url!}
              target="_blank"
              rel="noopener noreferrer"
              className="w-8 h-8 inline-flex items-center justify-center rounded-lg hover:bg-[var(--kb-subtle)] text-[var(--kb-muted)] hover:text-[var(--kb-text)] transition-colors"
              title="打开原文链接"
              aria-label="打开原文链接"
            >
              <ExternalLink className="w-4 h-4" strokeWidth={1.5} />
            </a>
          )}

          <button
            type="button"
            onClick={() => void handleDelete()}
            className="w-8 h-8 inline-flex items-center justify-center rounded-lg hover:bg-[var(--kb-neg-soft)] text-[var(--kb-muted)] hover:text-[var(--kb-neg)] transition-colors"
            title="删除文档"
            aria-label="删除文档"
          >
            <Trash2 className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>
      </div>

      {/* Scrollable Reading Sheet */}
      <div className="flex-1 overflow-y-auto px-5 sm:px-8 py-8 sm:py-12">
        <div className="max-w-[720px] mx-auto space-y-8 kb-enter" key={doc.id}>
          {error && (
            <div className="text-[13px] text-[var(--kb-neg)] bg-[var(--kb-neg-soft)] rounded-lg px-4 py-3">
              {error}
            </div>
          )}

          {/* Archival Header */}
          <header className="space-y-4">
            <div className="kb-mono kb-tabular text-xs text-[var(--kb-muted)] leading-relaxed break-all">
              {indexMetaParts.join(' · ')}
            </div>

            {editingTitle ? (
              <form onSubmit={handleSaveTitle} className="flex items-center gap-2">
                <input
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  className="flex-1 kb-serif text-xl sm:text-2xl font-semibold rounded-lg bg-[var(--kb-bg)] border border-[var(--kb-accent)] px-3 py-2 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="h-9 px-3 text-xs font-medium rounded-lg bg-[var(--kb-accent)] hover:bg-[var(--kb-accent-hover)] text-[var(--kb-accent-ink)] disabled:opacity-50 transition-colors"
                >
                  保存
                </button>
                <button
                  type="button"
                  onClick={() => setEditingTitle(false)}
                  className="h-9 px-3 text-xs rounded-lg border border-[var(--kb-border)] text-[var(--kb-text-secondary)] hover:bg-[var(--kb-subtle)] transition-colors"
                >
                  取消
                </button>
              </form>
            ) : (
              <div className="group flex items-start gap-3">
                <h1 className="kb-serif text-2xl sm:text-[28px] font-semibold tracking-[-0.015em] leading-[1.32] [text-wrap:balance] flex-1 text-[var(--kb-text)]">
                  {doc.title}
                </h1>
                <button
                  type="button"
                  onClick={() => {
                    setTitleDraft(doc.title);
                    setEditingTitle(true);
                  }}
                  className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-[var(--kb-muted)] opacity-40 group-hover:opacity-100 hover:bg-[var(--kb-subtle)] hover:text-[var(--kb-text)] transition-[opacity,background-color,color] shrink-0"
                  title="编辑标题"
                  aria-label="编辑标题"
                >
                  <Pencil className="w-4 h-4" strokeWidth={1.5} />
                </button>
              </div>
            )}

            {/* Quiet inline tags */}
            <div className="flex flex-wrap items-center gap-2">
              {doc.tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 h-6 px-2 rounded bg-[var(--kb-subtle)] text-xs text-[var(--kb-text-secondary)]"
                >
                  <span>#{tag}</span>
                  <button
                    type="button"
                    onClick={() => void handleRemoveTag(tag)}
                    aria-label={`移除标签 ${tag}`}
                    className="text-[var(--kb-muted)] hover:text-[var(--kb-neg)] transition-colors"
                  >
                    <X className="w-3 h-3" strokeWidth={1.5} />
                  </button>
                </span>
              ))}
              {addingTag ? (
                <form onSubmit={handleAddTag} className="inline-flex items-center">
                  <input
                    autoFocus
                    value={newTag}
                    onChange={(e) => setNewTag(e.target.value)}
                    onBlur={() => !newTag && setAddingTag(false)}
                    placeholder="回车添加"
                    className="h-6 text-xs px-2 w-28 rounded bg-[var(--kb-bg)] border border-[var(--kb-accent)] focus:outline-none"
                  />
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setAddingTag(true)}
                  className="inline-flex items-center gap-1 h-6 px-2 rounded border border-dashed border-[var(--kb-border-strong)] text-xs text-[var(--kb-muted)] hover:text-[var(--kb-text)] transition-colors"
                >
                  <Plus className="w-3 h-3" strokeWidth={1.5} />
                  <span>标签</span>
                </button>
              )}
            </div>
          </header>

          {showRaw ? (
            <pre className="p-4 rounded-lg bg-[var(--kb-subtle)] border border-[var(--kb-border)] text-[13px] kb-mono whitespace-pre-wrap overflow-x-auto leading-[1.65] text-[var(--kb-text)]">
              {doc.raw_markdown}
            </pre>
          ) : (
            <>
              {/* Quiet Left-Ruled Summary & Key Points */}
              {(doc.summary || doc.key_points.length > 0) && (
                <section className="border-l-2 border-[var(--kb-accent)] pl-4 py-1 space-y-2">
                  <div className="text-xs font-medium text-[var(--kb-muted)]">摘要</div>
                  <p className="text-[15px] leading-[1.7] text-[var(--kb-text-secondary)]">
                    {doc.summary || '暂无摘要'}
                  </p>
                  {doc.key_points.length > 0 && (
                    <ul className="space-y-1.5 pt-1 text-[14px] text-[var(--kb-text-secondary)] list-disc pl-5">
                      {doc.key_points.map((pt, idx) => (
                        <li key={idx} className="leading-[1.65]">
                          {pt}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}

              {/* Full Rendered Archive (Reading Hero) */}
              <section className="pt-8 border-t border-[var(--kb-border)] space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
                    <span className="text-xs font-medium text-[var(--kb-muted)] shrink-0">正文</span>
                    <span className="kb-mono text-xs text-[var(--kb-muted)] truncate" title={doc.file_path}>
                      {doc.file_path}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    {doc.assets.length > 0 && (
                      <span className="text-xs text-[var(--kb-muted)] kb-tabular">
                        {doc.assets.length} 个附件
                      </span>
                    )}
                    {!editingBody && (
                      <button
                        type="button"
                        onClick={() => {
                          setBodyDraft(doc.body_markdown || '');
                          setEditingBody(true);
                        }}
                        className="inline-flex items-center gap-1 h-7 px-2 text-xs rounded border border-[var(--kb-border)] bg-[var(--kb-subtle)] text-[var(--kb-text-secondary)] hover:text-[var(--kb-text)] transition-colors"
                      >
                        <Pencil className="w-3 h-3" strokeWidth={1.5} />
                        <span>编辑</span>
                      </button>
                    )}
                  </div>
                </div>

                {doc.assets.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {doc.assets.map((asset) => (
                      <a
                        key={asset}
                        href={`/api/assets/${encodeURIComponent(doc.id)}/${encodeURIComponent(asset)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 text-xs kb-mono px-2.5 py-1 rounded bg-[var(--kb-subtle)] border border-[var(--kb-border)] text-[var(--kb-text-secondary)] hover:text-[var(--kb-accent-text)] transition-colors max-w-full truncate"
                      >
                        <Paperclip className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
                        <span className="truncate">{asset}</span>
                      </a>
                    ))}
                  </div>
                )}

                {editingBody ? (
                  <div className="space-y-3">
                    <textarea
                      rows={18}
                      value={bodyDraft}
                      onChange={(e) => setBodyDraft(e.target.value)}
                      className="w-full rounded-lg bg-[var(--kb-bg)] border border-[var(--kb-border-strong)] p-4 text-[13px] kb-mono leading-[1.65] focus:outline-none focus:border-[var(--kb-accent)] transition-colors"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingBody(false)}
                        className="h-9 px-4 text-xs rounded-lg border border-[var(--kb-border)] text-[var(--kb-text-secondary)] hover:bg-[var(--kb-subtle)] transition-colors"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={savingEdit}
                        onClick={() => void handleSaveBody()}
                        className="h-9 px-4 text-xs font-medium rounded-lg bg-[var(--kb-accent)] hover:bg-[var(--kb-accent-hover)] text-[var(--kb-accent-ink)] disabled:opacity-50 transition-colors"
                      >
                        {savingEdit ? '保存中' : '保存正文'}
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

              {/* Personal Notes Section (Calm Footer Marginalia) */}
              <section
                ref={notesSectionRef}
                id="kb-notes-section"
                className="pt-8 border-t border-[var(--kb-border)] space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-medium text-[var(--kb-text)]">批注</span>
                    <span className="text-[var(--kb-muted)]">重解析时保留</span>
                    {notesDirty && (
                      <span className="px-1.5 py-0.5 rounded bg-[var(--kb-warn-soft)] text-[var(--kb-warn)]">
                        未保存
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <kbd className="hidden sm:inline-flex kb-kbd">{SAVE_KEYCAP}</kbd>
                    <button
                      type="button"
                      onClick={() => void handleSaveNotes()}
                      disabled={savingNotes}
                      className={`h-8 inline-flex items-center gap-1.5 px-3 text-xs font-medium rounded-lg border transition-colors disabled:opacity-50 ${
                        notesDirty
                          ? 'bg-[var(--kb-accent)] hover:bg-[var(--kb-accent-hover)] text-[var(--kb-accent-ink)] border-transparent'
                          : 'bg-[var(--kb-subtle)] border-[var(--kb-border)] text-[var(--kb-text-secondary)] hover:text-[var(--kb-text)]'
                      }`}
                    >
                      {savingNotes ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                      ) : notesSaved ? (
                        <Check className="w-3.5 h-3.5 text-[var(--kb-pos)]" strokeWidth={1.5} />
                      ) : (
                        <Save className="w-3.5 h-3.5" strokeWidth={1.5} />
                      )}
                      <span>{notesSaved ? '已保存' : '保存'}</span>
                    </button>
                  </div>
                </div>
                <textarea
                  ref={notesInputRef}
                  rows={4}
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
                  placeholder="记录思考、待办或关联（支持 Markdown）"
                  className="w-full rounded-lg bg-[var(--kb-bg)] border border-[var(--kb-border)] px-4 py-3 text-[14px] leading-[1.7] text-[var(--kb-text)] placeholder:text-[var(--kb-muted)] focus:outline-none focus:border-[var(--kb-accent)] transition-colors"
                />
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
