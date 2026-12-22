import React, { useEffect, useState } from 'react';
import { DEFAULT_CATEGORIES, extractUrlFromShareText } from '@kb/shared';
import { FileUp, Link2, Loader2, NotebookPen } from 'lucide-react';
import { api } from '../api';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import { Input } from './ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { Textarea } from './ui/textarea';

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
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    if (open && initialUrlText) {
      setTab('url');
      setUrlInput(initialUrlText);
    }
  }, [open, initialUrlText]);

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
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>采集入库</DialogTitle>
          <DialogDescription>支持小红书、抖音（仅文案与封面）、知乎、X 分享文案、网页链接或本地文档</DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto">
          <Tabs
            value={tab}
            onValueChange={(v) => {
              setTab(v as TabMode);
              setError(null);
            }}
            className="space-y-4"
          >
            <TabsList variant="segmented">
              <TabsTrigger value="url" variant="segmented">
                <Link2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>链接</span>
              </TabsTrigger>
              <TabsTrigger value="text" variant="segmented">
                <NotebookPen className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>文本</span>
              </TabsTrigger>
              <TabsTrigger value="file" variant="segmented">
                <FileUp className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>文件</span>
              </TabsTrigger>
            </TabsList>

            <TabsContent value="url" className="space-y-2.5">
              <label className="block text-xs font-medium text-muted-foreground">链接或分享文案</label>
              <Textarea
                rows={4}
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="粘贴 URL 或 App 分享文案，自动提取链接并清理追踪参数"
                className="bg-background"
              />
              {urlInput.trim() && (
                <div className="text-xs px-3 py-2 rounded-lg bg-secondary border border-border flex items-center justify-between gap-3">
                  <span className="truncate kb-mono text-text-secondary">
                    {detectedUrl ? detectedUrl : '未识别到有效链接'}
                  </span>
                  <label className="flex items-center gap-2 shrink-0 cursor-pointer text-text-secondary select-none">
                    <Checkbox
                      checked={forceRefetch}
                      onCheckedChange={(checked) => setForceRefetch(checked === true)}
                    />
                    <span>强制重抓</span>
                  </label>
                </div>
              )}
            </TabsContent>

            <TabsContent value="text" className="space-y-3">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-muted-foreground">
                  标题（可选，留空自动生成）
                </label>
                <Input
                  type="text"
                  value={textTitle}
                  onChange={(e) => setTextTitle(e.target.value)}
                  placeholder="例如：2026 RAG 架构笔记"
                  className="bg-background"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-muted-foreground">
                  正文（支持 Markdown）
                </label>
                <Textarea
                  rows={6}
                  value={textContent}
                  onChange={(e) => setTextContent(e.target.value)}
                  placeholder="粘贴正文、纪要或笔记"
                  className="bg-background text-[13px] kb-mono"
                />
              </div>
            </TabsContent>

            <TabsContent value="file" className="space-y-2">
              <label className="block text-xs font-medium text-muted-foreground">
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
                className={`flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed bg-background p-8 cursor-pointer transition-colors ${
                  dragOver
                    ? 'border-primary bg-accent'
                    : 'border-border-strong hover:border-primary'
                }`}
              >
                <FileUp className="w-6 h-6 text-muted-foreground" strokeWidth={1.5} />
                <span className="text-[14px] font-medium text-foreground">
                  {file ? file.name : '点击或拖拽文件到此上传'}
                </span>
                <span className="text-xs text-muted-foreground kb-tabular">
                  {file ? `${(file.size / 1024).toFixed(1)} KB` : '原件保存至 vault/assets/，正文转为 Markdown'}
                </span>
                <input
                  type="file"
                  accept=".pdf,.docx,.md,.markdown,.txt,.html,.htm,.csv,.json,.png,.jpg,.jpeg,.webp,.gif"
                  className="hidden"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
              </label>
            </TabsContent>
          </Tabs>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-muted-foreground">分类（可选）</label>
              <Select
                value={category || '__auto__'}
                onValueChange={(v) => setCategory(v === '__auto__' ? '' : v)}
              >
                <SelectTrigger className="w-full bg-background">
                  <SelectValue placeholder="自动分类" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__auto__">自动分类</SelectItem>
                  {DEFAULT_CATEGORIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-muted-foreground">
                标签（可选，逗号分隔）
              </label>
              <Input
                type="text"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                placeholder="RAG, 架构设计"
                className="bg-background"
              />
            </div>
          </div>

          {error && (
            <div className="text-xs text-destructive bg-[var(--kb-neg-soft)] rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting && <Loader2 className="animate-spin" strokeWidth={1.5} />}
              <span>提交解析</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
