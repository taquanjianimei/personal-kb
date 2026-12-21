import React, { useEffect, useState } from 'react';
import { DEFAULT_CATEGORIES, extractUrlFromShareText } from '@kb/shared';
import { FileUp, Link2, Loader2, NotebookPen, X } from 'lucide-react';
import { api } from '../api';

interface CaptureModalProps {
  open: boolean;
  initialUrlText?: string;
  onClose: () => void;
  onSubmitted: (jobId: string) => void;
}

type TabMode = 'url' | 'text' | 'file';

export const CaptureModal: React.FC<CaptureModalProps> = ({
  open,
  initialUrlText,
  onClose,
  onSubmitted,
}) => {
  const [tab, setTab] = useState<TabMode>('url');
  const [urlInput, setUrlInput] = useState('');
  const [textTitle, setTextTitle] = useState('');
  const [textContent, setTextContent] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [category, setCategory] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [forceRefetch, setForceRefetch] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open && initialUrlText) {
      setTab('url');
      setUrlInput(initialUrlText);
    }
  }, [open, initialUrlText]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const [dragOver, setDragOver] = useState(false);

  if (!open) return null;

  const detectedUrl = extractUrlFromShareText(urlInput);

  const parseTags = () =>
    tagsInput
      .split(/[,，\s]+/)
      .map((s) => s.trim().replace(/^#+/, ''))
      .filter(Boolean);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const tags = parseTags();
      const cat = category || undefined;

      if (tab === 'url') {
        if (!urlInput.trim()) throw new Error('请输入网页链接或分享文案');
        const job = await api.ingestUrl({
          input: urlInput.trim(),
          tags: tags.length ? tags : undefined,
          category: cat,
          force: forceRefetch,
        });
        setUrlInput('');
        setTagsInput('');
        setCategory('');
        setForceRefetch(false);
        onSubmitted(job.id);
        onClose();
      } else if (tab === 'text') {
        if (!textContent.trim()) throw new Error('请输入正文或 Markdown 笔记');
        const job = await api.ingestText({
          title: textTitle.trim() || undefined,
          content: textContent.trim(),
          tags: tags.length ? tags : undefined,
          category: cat,
        });
        setTextTitle('');
        setTextContent('');
        setTagsInput('');
        setCategory('');
        onSubmitted(job.id);
        onClose();
      } else {
        if (!file) throw new Error('请选择要上传的文件');
        const job = await api.ingestFile(file, {
          tags: tags.length ? tags : undefined,
          category: cat,
        });
        setFile(null);
        setTagsInput('');
        setCategory('');
        onSubmitted(job.id);
        onClose();
      }
    } catch (err: any) {
      setError(err?.message || '提交失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/45 p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-xl rounded-t-2xl sm:rounded-2xl bg-[var(--kb-panel)] border border-[var(--kb-border-strong)] shadow-[var(--kb-shadow-float)] overflow-hidden kb-enter">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--kb-border)]">
          <div>
            <h2 className="kb-serif text-base font-semibold text-[var(--kb-text)]">采集入库</h2>
            <p className="text-xs text-[var(--kb-muted)] mt-1">
              支持小红书、知乎、X 分享文案、网页链接或本地文档
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭采集窗口"
            className="w-8 h-8 inline-flex items-center justify-center rounded-lg hover:bg-[var(--kb-subtle)] text-[var(--kb-muted)] hover:text-[var(--kb-text)] transition-colors"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="px-5 pt-4">
          <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[var(--kb-subtle)] border border-[var(--kb-border)]">
            {[
              { id: 'url' as const, label: '链接', icon: Link2 },
              { id: 'text' as const, label: '文本', icon: NotebookPen },
              { id: 'file' as const, label: '文件', icon: FileUp },
            ].map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setTab(item.id);
                    setError(null);
                  }}
                  className={`h-8 flex items-center justify-center gap-2 text-xs font-medium rounded-[4px] transition-colors ${
                    active
                      ? 'bg-[var(--kb-panel)] text-[var(--kb-text)] shadow-[var(--kb-shadow-sm)]'
                      : 'text-[var(--kb-muted)] hover:text-[var(--kb-text)]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {tab === 'url' && (
            <div className="space-y-2">
              <label className="block text-xs font-medium text-[var(--kb-muted)]">
                链接或分享文案
              </label>
              <textarea
                rows={4}
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="粘贴 URL 或 App 分享文案，自动提取链接并清理追踪参数"
                className="w-full rounded-lg bg-[var(--kb-bg)] border border-[var(--kb-border)] px-3 py-2 text-[14px] leading-relaxed placeholder:text-[var(--kb-muted)] focus:outline-none focus:border-[var(--kb-accent)] transition-colors"
              />
              {urlInput.trim() && (
                <div className="text-xs px-3 py-2 rounded-lg bg-[var(--kb-subtle)] border border-[var(--kb-border)] flex items-center justify-between gap-3">
                  <span className="truncate kb-mono text-[var(--kb-text-secondary)]">
                    {detectedUrl ? detectedUrl : '未识别到有效链接'}
                  </span>
                  <label className="flex items-center gap-2 shrink-0 cursor-pointer text-[var(--kb-text-secondary)]">
                    <input
                      type="checkbox"
                      checked={forceRefetch}
                      onChange={(e) => setForceRefetch(e.target.checked)}
                      className="accent-[var(--kb-accent)]"
                    />
                    <span>强制重抓</span>
                  </label>
                </div>
              )}
            </div>
          )}

          {tab === 'text' && (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[var(--kb-muted)] mb-1">
                  标题（可选，留空自动生成）
                </label>
                <input
                  type="text"
                  value={textTitle}
                  onChange={(e) => setTextTitle(e.target.value)}
                  placeholder="例如：2026 RAG 架构笔记"
                  className="w-full h-9 rounded-lg bg-[var(--kb-bg)] border border-[var(--kb-border)] px-3 text-[14px] placeholder:text-[var(--kb-muted)] focus:outline-none focus:border-[var(--kb-accent)] transition-colors"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--kb-muted)] mb-1">
                  正文（支持 Markdown）
                </label>
                <textarea
                  rows={6}
                  value={textContent}
                  onChange={(e) => setTextContent(e.target.value)}
                  placeholder="粘贴正文、纪要或笔记"
                  className="w-full rounded-lg bg-[var(--kb-bg)] border border-[var(--kb-border)] px-3 py-2 text-[13px] kb-mono leading-relaxed placeholder:text-[var(--kb-muted)] focus:outline-none focus:border-[var(--kb-accent)] transition-colors"
                />
              </div>
            </div>
          )}

          {tab === 'file' && (
            <div className="space-y-2">
              <label className="block text-xs font-medium text-[var(--kb-muted)]">
                支持 PDF、DOCX、Markdown、TXT、HTML 与截图（单文件上限 50MB）
              </label>
              <label
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  const dropped = e.dataTransfer.files?.[0];
                  if (dropped) setFile(dropped);
                }}
                className={`flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed bg-[var(--kb-bg)] p-8 cursor-pointer transition-colors ${
                  dragOver
                    ? 'border-[var(--kb-accent)] bg-[var(--kb-accent-soft)]'
                    : 'border-[var(--kb-border-strong)] hover:border-[var(--kb-accent)]'
                }`}
              >
                <FileUp className="w-6 h-6 text-[var(--kb-muted)]" strokeWidth={1.5} />
                <span className="text-[14px] font-medium text-[var(--kb-text)]">
                  {file ? file.name : '点击或拖拽文件到此上传'}
                </span>
                <span className="text-xs text-[var(--kb-muted)] kb-tabular">
                  {file ? `${(file.size / 1024).toFixed(1)} KB` : '原件保存至 vault/assets/，正文转为 Markdown'}
                </span>
                <input
                  type="file"
                  accept=".pdf,.docx,.md,.markdown,.txt,.html,.htm,.csv,.json,.png,.jpg,.jpeg,.webp,.gif"
                  className="hidden"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
              </label>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div>
              <label className="block text-xs font-medium text-[var(--kb-muted)] mb-1">
                分类（可选）
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full h-9 rounded-lg bg-[var(--kb-bg)] border border-[var(--kb-border)] px-3 text-[13px] focus:outline-none focus:border-[var(--kb-accent)] transition-colors"
              >
                <option value="">自动分类</option>
                {DEFAULT_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--kb-muted)] mb-1">
                标签（可选，逗号分隔）
              </label>
              <input
                type="text"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                placeholder="RAG, 架构设计"
                className="w-full h-9 rounded-lg bg-[var(--kb-bg)] border border-[var(--kb-border)] px-3 text-[13px] placeholder:text-[var(--kb-muted)] focus:outline-none focus:border-[var(--kb-accent)] transition-colors"
              />
            </div>
          </div>

          {error && (
            <div className="text-xs text-[var(--kb-neg)] bg-[var(--kb-neg-soft)] rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 text-[13px] rounded-lg border border-[var(--kb-border)] text-[var(--kb-text-secondary)] hover:bg-[var(--kb-subtle)] transition-colors"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="h-9 inline-flex items-center gap-2 px-4 text-[13px] font-medium rounded-lg bg-[var(--kb-accent)] hover:bg-[var(--kb-accent-hover)] text-[var(--kb-accent-ink)] disabled:opacity-50 transition-colors active:scale-[0.98]"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.5} />}
              <span>提交解析</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
