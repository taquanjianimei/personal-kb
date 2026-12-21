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
        if (!urlInput.trim()) throw new Error('请输入网页链接或平台分享文案');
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
        if (!file) throw new Error('请选择要上传的文档');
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
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-xl rounded-t-2xl sm:rounded-2xl bg-[var(--kb-panel)] border border-[var(--kb-border)] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--kb-border)]">
          <div>
            <h2 className="text-base font-semibold">快捷采集入库</h2>
            <p className="text-xs text-[var(--kb-muted)] mt-0.5">
              支持直接粘贴小红书 / 知乎 / X 分享文案、博客链接或上传本地文档
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-[var(--kb-subtle)] text-[var(--kb-muted)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-4">
          <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[var(--kb-subtle)] border border-[var(--kb-border)]">
            {[
              { id: 'url' as const, label: '链接 / 分享', icon: Link2 },
              { id: 'text' as const, label: '文本 / 笔记', icon: NotebookPen },
              { id: 'file' as const, label: '上传文档', icon: FileUp },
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
                  className={`flex items-center justify-center gap-1.5 py-2 text-xs font-medium rounded-lg transition ${
                    active
                      ? 'bg-[var(--kb-panel)] text-[var(--kb-text)] shadow-xs border border-[var(--kb-border)]'
                      : 'text-[var(--kb-muted)] hover:text-[var(--kb-text)]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {tab === 'url' && (
            <div className="space-y-2">
              <label className="block text-xs font-medium text-[var(--kb-muted)]">
                粘贴网页链接或 App 分享口令
              </label>
              <textarea
                rows={4}
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="直接粘贴分享文本或文章 URL，系统会自动提取链接、展开短链并清理追踪参数..."
                className="w-full rounded-xl bg-[var(--kb-bg)] border border-[var(--kb-border)] px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
              {urlInput.trim() && (
                <div className="text-xs px-3 py-2 rounded-lg bg-[var(--kb-subtle)] border border-[var(--kb-border)] flex items-center justify-between gap-2">
                  <span className="truncate text-[var(--kb-muted)]">
                    {detectedUrl ? `识别链接：${detectedUrl}` : '未检测到有效链接'}
                  </span>
                  <label className="flex items-center gap-1.5 shrink-0 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={forceRefetch}
                      onChange={(e) => setForceRefetch(e.target.checked)}
                      className="rounded"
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
                  标题（可选，留空由 AI 自动提炼）
                </label>
                <input
                  type="text"
                  value={textTitle}
                  onChange={(e) => setTextTitle(e.target.value)}
                  placeholder="例如：2026 RAG 架构实践笔记"
                  className="w-full rounded-xl bg-[var(--kb-bg)] border border-[var(--kb-border)] px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--kb-muted)] mb-1">
                  正文内容（支持 Markdown）
                </label>
                <textarea
                  rows={6}
                  value={textContent}
                  onChange={(e) => setTextContent(e.target.value)}
                  placeholder="粘贴文章正文、会议纪要或个人灵感笔记..."
                  className="w-full rounded-xl bg-[var(--kb-bg)] border border-[var(--kb-border)] px-3.5 py-2.5 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                />
              </div>
            </div>
          )}

          {tab === 'file' && (
            <div className="space-y-2">
              <label className="block text-xs font-medium text-[var(--kb-muted)]">
                支持 PDF / DOCX / Markdown / TXT / HTML 及截图图片（PNG/JPG/WebP，单文件最大 50MB）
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
                className={`flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed bg-[var(--kb-bg)] p-8 cursor-pointer transition ${
                  dragOver ? 'border-blue-500 bg-blue-500/5' : 'border-[var(--kb-border)] hover:border-blue-500/60'
                }`}
              >
                <FileUp className="w-7 h-7 text-[var(--kb-muted)]" />
                <span className="text-sm font-medium">
                  {file ? file.name : '点击或拖拽本地文件到此处上传'}
                </span>
                <span className="text-xs text-[var(--kb-muted)]">
                  {file
                    ? `${(file.size / 1024).toFixed(1)} KB`
                    : '原件将安全保存在 vault/assets/，正文自动转为统一 Markdown'}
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
                预设大类（可选）
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full rounded-xl bg-[var(--kb-bg)] border border-[var(--kb-border)] px-3 py-2 text-sm focus:outline-none"
              >
                <option value="">由大模型自动分类</option>
                {DEFAULT_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--kb-muted)] mb-1">
                指定必含标签（可选，逗号分隔）
              </label>
              <input
                type="text"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                placeholder="例如：RAG, 架构设计"
                className="w-full rounded-xl bg-[var(--kb-bg)] border border-[var(--kb-border)] px-3 py-2 text-sm focus:outline-none"
              />
            </div>
          </div>

          {error && (
            <div className="text-xs text-red-500 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm rounded-xl border border-[var(--kb-border)] hover:bg-[var(--kb-subtle)]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-xl bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50 transition"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              提交异步解析
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
