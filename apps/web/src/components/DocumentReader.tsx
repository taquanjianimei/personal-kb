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
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from './ui/alert-dialog';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui/select';
import { Textarea } from './ui/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';

const IS_MAC =
  typeof navigator !== 'undefined' &&
  /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
const SAVE_KEYCAP = IS_MAC ? '⌘S' : 'Ctrl S';

interface DocumentReaderProps {
  docId: string | null;
  syncVersion?: number;
  onBackMobile: () => void;
  onChanged: () => void;
  onDeleted: () => void;
  onReprocessQueued?: () => void;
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
  onReprocessQueued,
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
      <div className="h-full flex flex-col items-center justify-center text-center p-8 bg-card">
        <FileText className="w-8 h-8 mb-4 text-muted-foreground opacity-50" strokeWidth={1.25} />
        <p className="kb-serif text-lg font-medium text-foreground">选择一篇文档</p>
        <p className="text-[13px] text-muted-foreground mt-2 max-w-md leading-relaxed">
          所有文档以 Markdown 与 YAML Frontmatter 归档于本地 vault/ 目录，支持全文检索与独立批注。
        </p>
      </div>
    );
  }

  if (loading && !doc) {
    return (
      <div className="h-full flex items-center justify-center bg-card text-muted-foreground gap-2 text-[13px]">
        <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.5} />
        <span>加载中</span>
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="h-full flex items-center justify-center bg-card text-[13px] text-destructive">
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

  const handleReprocessOpenChange = async (next: boolean) => {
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
      onReprocessQueued?.();
    } catch (err: any) {
      setError(err?.message || '重新解析失败');
    } finally {
      setReprocessing(false);
    }
  };

  const handleDelete = async () => {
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
    <div className="h-full flex flex-col bg-card">
      {/* Top Action Bar */}
      <div className="shrink-0 min-h-14 flex flex-wrap items-center justify-between gap-2 px-4 sm:px-6 py-2 border-b border-border bg-card">
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            onClick={onBackMobile}
            className="lg:hidden"
            aria-label="返回列表"
          >
            <ArrowLeft strokeWidth={1.5} />
          </Button>

          <Select
            value={doc.status}
            onValueChange={(v) => void handleStatusChange(v as DocStatus)}
          >
            <SelectTrigger size="sm" className="min-w-[88px] font-medium" aria-label="阅读状态">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(['inbox', 'reading', 'archived'] as DocStatus[]).map((st) => (
                <SelectItem key={st} value={st}>
                  {STATUS_LABELS[st]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={doc.category} onValueChange={(v) => void handleCategoryChange(v)}>
            <SelectTrigger size="sm" className="min-w-[96px]" aria-label="所属分类">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DEFAULT_CATEGORIES.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center gap-1">
          <div className="inline-flex items-center">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleReprocess()}
              disabled={reprocessing}
              className="rounded-r-none border-r-0"
            >
              <RefreshCw
                className={reprocessing ? 'animate-spin' : ''}
                strokeWidth={1.5}
              />
              <span className="hidden sm:inline">重解析</span>
            </Button>
            <Popover open={reprocessMenuOpen} onOpenChange={(v) => void handleReprocessOpenChange(v)}>
              <PopoverTrigger asChild>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={reprocessing}
                  className="rounded-l-none px-1.5"
                  aria-label="指定模型重解析"
                >
                  <ChevronDown strokeWidth={1.5} />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="space-y-3">
                <div className="text-[13px] font-medium text-foreground">指定模型重解析</div>
                <Select
                  value={reprocessProviderId || '__default__'}
                  onValueChange={(v) => {
                    const pid = v === '__default__' ? '' : v;
                    setReprocessProviderId(pid);
                    const found = providers.find((p) => p.id === pid);
                    setReprocessModel(found?.default_model || found?.models_cache[0] || '');
                  }}
                >
                  <SelectTrigger size="sm" className="w-full bg-background">
                    <SelectValue placeholder="使用默认摘要路由" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__default__">使用默认摘要路由</SelectItem>
                    {providers.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name} ({p.type})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {reprocessProviderId && (
                  <>
                    <Input
                      list="reprocess-models-list"
                      value={reprocessModel}
                      onChange={(e) => setReprocessModel(e.target.value)}
                      placeholder="模型 ID"
                      className="h-8 text-xs kb-mono bg-background"
                    />
                    <datalist id="reprocess-models-list">
                      {(providers.find((p) => p.id === reprocessProviderId)?.models_cache ?? []).map(
                        (m) => (
                          <option key={m} value={m} />
                        )
                      )}
                    </datalist>
                  </>
                )}
                <div className="flex justify-end gap-2 pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setReprocessMenuOpen(false)}
                  >
                    取消
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() =>
                      void handleReprocess(
                        reprocessProviderId
                          ? {
                              provider_id: reprocessProviderId,
                              model: reprocessModel.trim() || undefined,
                            }
                          : undefined
                      )
                    }
                  >
                    开始解析
                  </Button>
                </div>
              </PopoverContent>
            </Popover>
          </div>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={jumpToNotes}
                className="relative"
                aria-label="跳至批注"
              >
                <MessageSquareText strokeWidth={1.5} />
                {(notesDirty || notes.trim().length > 0) && (
                  <span
                    className={`absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full ${
                      notesDirty ? 'bg-warning' : 'bg-primary'
                    }`}
                  />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent>跳至批注</TooltipContent>
          </Tooltip>

          <Button
            variant={showRaw ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => setShowRaw((v) => !v)}
            className={showRaw ? 'text-accent-foreground border-primary/25 bg-accent' : ''}
          >
            <Code2 strokeWidth={1.5} />
            <span className="hidden sm:inline">{showRaw ? '阅读' : '源码'}</span>
          </Button>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => void handleCopyMarkdown()}
                aria-label="复制 Markdown"
              >
                {copied ? (
                  <Check className="text-positive" strokeWidth={1.5} />
                ) : (
                  <Copy strokeWidth={1.5} />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{copied ? '已复制' : '复制 Markdown'}</TooltipContent>
          </Tooltip>

          {isSafeHttpUrl(doc.canonical_url) && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon" asChild>
                  <a
                    href={doc.canonical_url!}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="打开原文链接"
                  >
                    <ExternalLink strokeWidth={1.5} />
                  </a>
                </Button>
              </TooltipTrigger>
              <TooltipContent>打开原文</TooltipContent>
            </Tooltip>
          )}

          <AlertDialog>
            <Tooltip>
              <TooltipTrigger asChild>
                <AlertDialogTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="hover:bg-[var(--kb-neg-soft)] hover:text-destructive"
                    aria-label="删除文档"
                  >
                    <Trash2 strokeWidth={1.5} />
                  </Button>
                </AlertDialogTrigger>
              </TooltipTrigger>
              <TooltipContent>删除文档</TooltipContent>
            </Tooltip>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>删除文档</AlertDialogTitle>
                <AlertDialogDescription>
                  确认删除《{doc.title}》及其本地 Vault 文件与附件？此操作无法撤销。
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>取消</AlertDialogCancel>
                <AlertDialogAction destructive onClick={() => void handleDelete()}>
                  确认删除
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </div>

      {/* Scrollable Reading Sheet */}
      <div className="flex-1 overflow-y-auto px-5 sm:px-8 py-8 sm:py-12">
        <div className="max-w-[720px] mx-auto space-y-8 kb-enter" key={doc.id}>
          {error && (
            <div className="text-[13px] text-destructive bg-[var(--kb-neg-soft)] rounded-lg px-4 py-3">
              {error}
            </div>
          )}

          {/* Archival Header */}
          <header className="space-y-4">
            <div className="kb-mono kb-tabular text-xs text-muted-foreground leading-relaxed break-all">
              {indexMetaParts.join(' · ')}
            </div>

            {editingTitle ? (
              <form onSubmit={handleSaveTitle} className="flex items-center gap-2">
                <Input
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  className="flex-1 h-11 kb-serif text-xl sm:text-2xl font-semibold bg-background"
                />
                <Button type="submit" disabled={savingEdit}>
                  保存
                </Button>
                <Button type="button" variant="outline" onClick={() => setEditingTitle(false)}>
                  取消
                </Button>
              </form>
            ) : (
              <div className="group flex items-start gap-3">
                <h1 className="kb-serif text-2xl sm:text-[28px] font-semibold tracking-[-0.015em] leading-[1.32] [text-wrap:balance] flex-1 text-foreground">
                  {doc.title}
                </h1>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => {
                        setTitleDraft(doc.title);
                        setEditingTitle(true);
                      }}
                      className="opacity-45 group-hover:opacity-100 shrink-0"
                      aria-label="编辑标题"
                    >
                      <Pencil strokeWidth={1.5} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>编辑标题</TooltipContent>
                </Tooltip>
              </div>
            )}

            {/* Quiet inline tags */}
            <div className="flex flex-wrap items-center gap-2">
              {doc.tags.map((tag) => (
                <Badge key={tag} className="h-6 px-2 gap-1">
                  <span>#{tag}</span>
                  <button
                    type="button"
                    onClick={() => void handleRemoveTag(tag)}
                    aria-label={`移除标签 ${tag}`}
                    className="text-muted-foreground hover:text-destructive transition-colors"
                  >
                    <X className="w-3 h-3" strokeWidth={1.5} />
                  </button>
                </Badge>
              ))}
              {addingTag ? (
                <form onSubmit={handleAddTag} className="inline-flex items-center">
                  <Input
                    autoFocus
                    value={newTag}
                    onChange={(e) => setNewTag(e.target.value)}
                    onBlur={() => !newTag && setAddingTag(false)}
                    placeholder="回车添加"
                    className="h-6 text-xs px-2 w-28 rounded bg-background"
                  />
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setAddingTag(true)}
                  className="inline-flex items-center gap-1 h-6 px-2 rounded border border-dashed border-border-strong text-xs text-muted-foreground hover:text-foreground hover:border-foreground/30 transition-colors"
                >
                  <Plus className="w-3 h-3" strokeWidth={1.5} />
                  <span>标签</span>
                </button>
              )}
            </div>
          </header>

          {showRaw ? (
            <pre className="p-4 rounded-lg bg-secondary border border-border text-[13px] kb-mono whitespace-pre-wrap overflow-x-auto leading-[1.65] text-foreground">
              {doc.raw_markdown}
            </pre>
          ) : (
            <>
              {/* Quiet Left-Ruled Summary & Key Points */}
              {(doc.summary || doc.key_points.length > 0) && (
                <section className="border-l-2 border-primary pl-4 py-1 space-y-2">
                  <div className="text-xs font-medium text-muted-foreground">摘要</div>
                  <p className="text-[15px] leading-[1.7] text-text-secondary">
                    {doc.summary || '暂无摘要'}
                  </p>
                  {doc.key_points.length > 0 && (
                    <ul className="space-y-1.5 pt-1 text-[14px] text-text-secondary list-disc pl-5">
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
              <section className="pt-8 border-t border-border space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
                    <span className="text-xs font-medium text-muted-foreground shrink-0">正文</span>
                    <span className="kb-mono text-xs text-muted-foreground truncate" title={doc.file_path}>
                      {doc.file_path}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    {doc.assets.length > 0 && (
                      <span className="text-xs text-muted-foreground kb-tabular">
                        {doc.assets.length} 个附件
                      </span>
                    )}
                    {!editingBody && (
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => {
                          setBodyDraft(doc.body_markdown || '');
                          setEditingBody(true);
                        }}
                      >
                        <Pencil strokeWidth={1.5} />
                        <span>编辑</span>
                      </Button>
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
                        className="inline-flex items-center gap-1.5 text-xs kb-mono px-2.5 py-1 rounded-md bg-secondary border border-border text-text-secondary hover:text-accent-foreground hover:border-border-strong transition-colors max-w-full truncate"
                      >
                        <Paperclip className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
                        <span className="truncate">{asset}</span>
                      </a>
                    ))}
                  </div>
                )}

                {editingBody ? (
                  <div className="space-y-3">
                    <Textarea
                      rows={18}
                      value={bodyDraft}
                      onChange={(e) => setBodyDraft(e.target.value)}
                      className="bg-background text-[13px] kb-mono resize-y"
                    />
                    <div className="flex justify-end gap-2">
                      <Button variant="outline" size="sm" onClick={() => setEditingBody(false)}>
                        取消
                      </Button>
                      <Button size="sm" disabled={savingEdit} onClick={() => void handleSaveBody()}>
                        {savingEdit ? '保存中' : '保存正文'}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <article className="kb-markdown">
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm]}
                      components={{
                        a: ({ href, children, ...props }) => (
                          <a {...props} href={href} target="_blank" rel="noopener noreferrer">
                            {children}
                          </a>
                        ),
                        img: ({ src, alt, ...props }) => (
                          <img {...props} src={resolveAssetSrc(src)} alt={alt || ''} loading="lazy" />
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
                className="pt-8 border-t border-border space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-medium text-foreground">批注</span>
                    <span className="text-muted-foreground">重解析时保留</span>
                    {notesDirty && <Badge variant="warning">未保存</Badge>}
                  </div>
                  <div className="flex items-center gap-2">
                    <kbd className="hidden sm:inline-flex kb-kbd">{SAVE_KEYCAP}</kbd>
                    <Button
                      variant={notesDirty ? 'default' : 'secondary'}
                      size="sm"
                      onClick={() => void handleSaveNotes()}
                      disabled={savingNotes}
                    >
                      {savingNotes ? (
                        <Loader2 className="animate-spin" strokeWidth={1.5} />
                      ) : notesSaved ? (
                        <Check className={notesDirty ? '' : 'text-positive'} strokeWidth={1.5} />
                      ) : (
                        <Save strokeWidth={1.5} />
                      )}
                      <span>{notesSaved ? '已保存' : '保存'}</span>
                    </Button>
                  </div>
                </div>
                <Textarea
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
                  className="bg-background"
                />
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
