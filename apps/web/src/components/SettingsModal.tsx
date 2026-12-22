import React, { useEffect, useState } from 'react';
import type {
  ModelRouteBinding,
  ModelTaskRole,
  ProviderPublicConfig,
  ProviderType,
  TagRecord,
} from '@kb/shared';
import {
  Check,
  ChevronDown,
  Copy,
  Cpu,
  Database,
  GitMerge,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Smartphone,
  Tags,
  Trash2,
  Zap,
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import { Input } from './ui/input';
import { Popover, PopoverAnchor, PopoverContent } from './ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui/select';
import { Switch } from './ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  onUpdated: () => void;
}

type SettingsTab = 'providers' | 'routes' | 'tags' | 'mobile';

const ROLE_LABELS: Record<ModelTaskRole, { title: string; desc: string }> = {
  summary_model: {
    title: '主摘要与提炼模型',
    desc: '生成摘要、要点列表与正文清洗，建议选择长上下文模型',
  },
  tagging_model: {
    title: '标签分类模型（可选）',
    desc: '单独执行标签归一化；留空则复用主摘要模型',
  },
  vision_model: {
    title: '多模态识图模型（可选）',
    desc: '对图文笔记或正文较短的截图提取图内文字',
  },
  embedding_model: {
    title: '向量检索模型（预留）',
    desc: '预留用于后续语义向量化扩展',
  },
};

function defaultBaseUrl(type: ProviderType): string {
  const https = 'https' + '://';
  const http = 'http' + '://';
  switch (type) {
    case 'openai-compatible':
      return `${https}${['api', 'openai', 'com'].join('.')}/v1`;
    case 'gemini':
      return `${https}${['generativelanguage', 'googleapis', 'com'].join('.')}/v1beta`;
    case 'anthropic':
      return `${https}${['api', 'anthropic', 'com'].join('.')}/v1`;
    case 'ollama':
      return `${http}127.0.0.1:11434`;
  }
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ open, onClose, onUpdated }) => {
  const [tab, setTab] = useState<SettingsTab>('providers');
  const [providers, setProviders] = useState<ProviderPublicConfig[]>([]);
  const [routes, setRoutes] = useState<ModelRouteBinding[]>([]);
  const [tags, setTags] = useState<TagRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [fetchingId, setFetchingId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [pName, setPName] = useState('');
  const [pType, setPType] = useState<ProviderType>('openai-compatible');
  const [pBaseUrl, setPBaseUrl] = useState(defaultBaseUrl('openai-compatible'));
  const [pApiKey, setPApiKey] = useState('');
  const [pDefaultModel, setPDefaultModel] = useState('');
  const [pModelsList, setPModelsList] = useState<string[]>([]);
  const [fetchingFormModels, setFetchingFormModels] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelSearch, setModelSearch] = useState('');

  const [mergeSource, setMergeSource] = useState('');
  const [mergeTarget, setMergeTarget] = useState('');
  const [aliasInput, setAliasInput] = useState('');
  const [aliasTarget, setAliasTarget] = useState('');

  const [apiToken, setApiToken] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadAll = async () => {
    setLoading(true);
    setError(null);
    try {
      const [provRes, tagsRes] = await Promise.all([api.getProviders(), api.listTags()]);
      setProviders(provRes.providers);
      setRoutes(provRes.routes);
      setTags(tagsRes.items);
    } catch (err: any) {
      setError(err?.message || '加载设置失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      void loadAll();
      setNotice(null);
      setError(null);
      setEditingProviderId(null);
    }
  }, [open]);

  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 2600);
  };

  const resetProviderForm = () => {
    setEditingProviderId(null);
    setPName('');
    setPType('openai-compatible');
    setPBaseUrl(defaultBaseUrl('openai-compatible'));
    setPApiKey('');
    setPDefaultModel('');
    setPModelsList([]);
    setModelPickerOpen(false);
    setModelSearch('');
  };

  const handleStartEditProvider = (p: ProviderPublicConfig) => {
    setEditingProviderId(p.id);
    setPName(p.name);
    setPType(p.type);
    setPBaseUrl(p.base_url);
    setPApiKey('');
    setPDefaultModel(p.default_model || '');
    setPModelsList(p.models_cache ?? []);
    setModelPickerOpen(false);
    setModelSearch('');
    setError(null);
  };

  const handleFetchFormModels = async () => {
    setFetchingFormModels(true);
    setError(null);
    try {
      const res = await api.previewProviderModels({
        provider_id: editingProviderId ?? undefined,
        type: pType,
        base_url: pBaseUrl.trim() || defaultBaseUrl(pType),
        api_key: pApiKey.trim() || undefined,
      });
      const ids = res.models.map((m) => m.id);
      setPModelsList(ids);
      setModelSearch('');
      if (!pDefaultModel.trim() && ids.length > 0) {
        setPDefaultModel(ids[0]!);
      }
      if (ids.length > 0) {
        setModelPickerOpen(true);
        flash(`已拉取 ${ids.length} 个模型，请在下拉列表中选择`);
      } else {
        flash('接口未返回可用模型，请手动输入模型 ID');
      }
    } catch (err: any) {
      setError(err?.message || '拉取模型列表失败');
    } finally {
      setFetchingFormModels(false);
    }
  };

  const handleAddProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.saveProvider({
        id: editingProviderId ?? undefined,
        name: pName.trim() || pType,
        type: pType,
        base_url: pBaseUrl.trim() || defaultBaseUrl(pType),
        api_key: pApiKey.trim() || undefined,
        default_model: pDefaultModel.trim() || null,
        models_cache: pModelsList.length > 0 ? pModelsList : undefined,
        enabled: editingProviderId
          ? (providers.find((x) => x.id === editingProviderId)?.enabled ?? true)
          : true,
      });
      const wasEdit = Boolean(editingProviderId);
      resetProviderForm();
      await loadAll();
      onUpdated();
      flash(wasEdit ? '渠道已更新' : '渠道已保存');
    } catch (err: any) {
      setError(err?.message || '保存渠道失败');
    }
  };

  const handleToggleProvider = async (p: ProviderPublicConfig) => {
    setError(null);
    try {
      await api.saveProvider({
        id: p.id,
        name: p.name,
        type: p.type,
        base_url: p.base_url,
        default_model: p.default_model,
        enabled: !p.enabled,
      });
      await loadAll();
      onUpdated();
      flash(`${p.name} 已${p.enabled ? '禁用' : '启用'}`);
    } catch (err: any) {
      setError(err?.message || '切换状态失败');
    }
  };

  const handleTestProvider = async (p: ProviderPublicConfig) => {
    setTestingId(p.id);
    setError(null);
    try {
      const res = await api.testProvider(p.id);
      flash(`${p.name}（${res.model}）连通成功，耗时 ${res.latencyMs}ms`);
    } catch (err: any) {
      setError(err?.message || '连通性测试失败');
    } finally {
      setTestingId(null);
    }
  };

  const handleFetchModels = async (id: string) => {
    setFetchingId(id);
    setError(null);
    try {
      const res = await api.fetchModels(id);
      await loadAll();
      flash(`已拉取 ${res.models.length} 个模型`);
    } catch (err: any) {
      setError(err?.message || '拉取模型列表失败');
    } finally {
      setFetchingId(null);
    }
  };

  const handleDeleteProvider = async (p: ProviderPublicConfig) => {
    setError(null);
    try {
      await api.deleteProvider(p.id);
      if (editingProviderId === p.id) resetProviderForm();
      await loadAll();
      onUpdated();
      flash('渠道已删除');
    } catch (err: any) {
      setError(err?.message || '删除渠道失败');
    }
  };

  const handleSaveRoutes = async () => {
    setError(null);
    try {
      await api.saveRoutes(routes);
      flash('任务路由已保存');
      onUpdated();
    } catch (err: any) {
      setError(err?.message || '保存路由失败');
    }
  };

  const handleMergeTags = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mergeSource) {
      setError('请选择源标签');
      return;
    }
    setError(null);
    try {
      const res = await api.mergeTags(mergeSource, mergeTarget);
      setTags(res.items);
      setMergeSource('');
      setMergeTarget('');
      onUpdated();
      flash(`已合并并更新 ${res.affected} 篇文档，旧标签已加入同义词表`);
    } catch (err: any) {
      setError(err?.message || '合并标签失败');
    }
  };

  const handleAddAlias = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await api.addTagAlias(aliasInput, aliasTarget);
      setTags(res.items);
      setAliasInput('');
      setAliasTarget('');
      flash('同义词规则已添加');
    } catch (err: any) {
      setError(err?.message || '添加同义词失败');
    }
  };

  const handleReindex = async () => {
    setError(null);
    try {
      const res = await api.reindexVault();
      onUpdated();
      const removedPart = res.removed ? `，清理 ${res.removed} 篇` : '';
      flash(`索引重建完成：已索引 ${res.indexed} 篇${removedPart}，跳过 ${res.skipped} 篇`);
    } catch (err: any) {
      setError(err?.message || '重建索引失败');
    }
  };

  const copyText = async (key: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const origin = window.location.origin;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>设置</DialogTitle>
          <DialogDescription>模型渠道、任务路由、标签治理与接入配置</DialogDescription>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as SettingsTab)}
          className="flex flex-col min-h-0 flex-1"
        >
          <div className="shrink-0 px-5">
            <TabsList variant="underline">
              <TabsTrigger value="providers" variant="underline">
                <Cpu className="w-4 h-4" strokeWidth={1.5} />
                <span>模型渠道</span>
              </TabsTrigger>
              <TabsTrigger value="routes" variant="underline">
                <GitMerge className="w-4 h-4" strokeWidth={1.5} />
                <span>任务路由</span>
              </TabsTrigger>
              <TabsTrigger value="tags" variant="underline">
                <Tags className="w-4 h-4" strokeWidth={1.5} />
                <span>标签治理</span>
              </TabsTrigger>
              <TabsTrigger value="mobile" variant="underline">
                <Smartphone className="w-4 h-4" strokeWidth={1.5} />
                <span>接入与索引</span>
              </TabsTrigger>
            </TabsList>
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-6">
            {notice && (
              <div className="text-[13px] text-positive bg-[var(--kb-pos-soft)] rounded-lg px-4 py-2 kb-tabular">
                {notice}
              </div>
            )}
            {error && (
              <div className="text-[13px] text-destructive bg-[var(--kb-neg-soft)] rounded-lg px-4 py-2">
                {error}
              </div>
            )}

            {loading ? (
              <div className="py-12 flex items-center justify-center gap-2 text-[13px] text-muted-foreground">
                <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.5} />
                <span>加载中</span>
              </div>
            ) : (
              <>
                <TabsContent value="providers" className="space-y-6">
                  <div className="space-y-2.5">
                    <h3 className="text-xs font-medium text-muted-foreground kb-tabular">
                      已配置渠道（{providers.length}）
                    </h3>
                    {providers.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-border-strong p-5 text-center text-[13px] text-muted-foreground">
                        暂未配置外部模型渠道，当前使用内置本地规则生成基础摘要与标签。
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {providers.map((p) => (
                          <div
                            key={p.id}
                            className={`rounded-xl border border-border bg-background p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                              p.enabled ? '' : 'opacity-65'
                            }`}
                          >
                            <div className="space-y-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-medium text-[14px] text-foreground">{p.name}</span>
                                <Badge className="kb-mono">{p.type}</Badge>
                                {!p.enabled && <Badge variant="warning">已禁用</Badge>}
                                {p.default_model && (
                                  <span className="text-xs kb-mono text-accent-foreground">
                                    {p.default_model}
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-muted-foreground kb-mono kb-tabular truncate">
                                {p.base_url} · Key {p.has_api_key ? p.api_key_masked : '未填写'} ·{' '}
                                {p.models_cache.length} 个模型
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => void handleTestProvider(p)}
                                disabled={testingId === p.id}
                              >
                                {testingId === p.id ? (
                                  <Loader2 className="animate-spin" strokeWidth={1.5} />
                                ) : (
                                  <Zap strokeWidth={1.5} />
                                )}
                                <span>测试</span>
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => void handleFetchModels(p.id)}
                                disabled={fetchingId === p.id}
                              >
                                <RefreshCw
                                  className={fetchingId === p.id ? 'animate-spin' : ''}
                                  strokeWidth={1.5}
                                />
                                <span>拉取</span>
                              </Button>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="icon"
                                    onClick={() => handleStartEditProvider(p)}
                                    aria-label="编辑渠道"
                                  >
                                    <Pencil strokeWidth={1.5} />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>编辑</TooltipContent>
                              </Tooltip>
                              <AlertDialog>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <AlertDialogTrigger asChild>
                                      <Button
                                        type="button"
                                        variant="outline"
                                        size="icon"
                                        className="hover:bg-[var(--kb-neg-soft)] hover:text-destructive hover:border-destructive/25"
                                        aria-label="删除渠道"
                                      >
                                        <Trash2 strokeWidth={1.5} />
                                      </Button>
                                    </AlertDialogTrigger>
                                  </TooltipTrigger>
                                  <TooltipContent>删除</TooltipContent>
                                </Tooltip>
                                <AlertDialogContent>
                                  <AlertDialogHeader>
                                    <AlertDialogTitle>删除渠道</AlertDialogTitle>
                                    <AlertDialogDescription>
                                      确认删除「{p.name}」？关联的任务路由将自动置空。
                                    </AlertDialogDescription>
                                  </AlertDialogHeader>
                                  <AlertDialogFooter>
                                    <AlertDialogCancel>取消</AlertDialogCancel>
                                    <AlertDialogAction
                                      destructive
                                      onClick={() => void handleDeleteProvider(p)}
                                    >
                                      确认删除
                                    </AlertDialogAction>
                                  </AlertDialogFooter>
                                </AlertDialogContent>
                              </AlertDialog>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span className="pl-1 inline-flex items-center">
                                    <Switch
                                      checked={p.enabled}
                                      onCheckedChange={() => void handleToggleProvider(p)}
                                      aria-label={p.enabled ? '禁用渠道' : '启用渠道'}
                                    />
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent>{p.enabled ? '已启用' : '已禁用'}</TooltipContent>
                              </Tooltip>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Add / Edit Provider Form */}
                  <form
                    onSubmit={handleAddProvider}
                    className="rounded-xl border border-border bg-background p-4 space-y-4"
                  >
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
                        {editingProviderId ? (
                          <Pencil className="w-3.5 h-3.5" strokeWidth={1.5} />
                        ) : (
                          <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                        )}
                        <span>{editingProviderId ? '编辑渠道' : '新增渠道'}</span>
                      </h3>
                      {editingProviderId && (
                        <Button type="button" variant="link" size="xs" onClick={resetProviderForm}>
                          取消编辑
                        </Button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <label className="block text-xs text-muted-foreground">渠道名称</label>
                        <Input
                          required
                          value={pName}
                          onChange={(e) => setPName(e.target.value)}
                          placeholder="DeepSeek / OpenRouter / Gemini"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="block text-xs text-muted-foreground">协议类型</label>
                        <Select
                          value={pType}
                          onValueChange={(v) => {
                            const next = v as ProviderType;
                            setPType(next);
                            setPBaseUrl(defaultBaseUrl(next));
                            setPModelsList([]);
                            setModelPickerOpen(false);
                            setModelSearch('');
                          }}
                        >
                          <SelectTrigger className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="openai-compatible">OpenAI 兼容</SelectItem>
                            <SelectItem value="gemini">Google Gemini</SelectItem>
                            <SelectItem value="anthropic">Anthropic Claude</SelectItem>
                            <SelectItem value="ollama">Ollama 本地</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1.5">
                        <label className="block text-xs text-muted-foreground">API Base URL</label>
                        <Input
                          required
                          value={pBaseUrl}
                          onChange={(e) => setPBaseUrl(e.target.value)}
                          className="kb-mono"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="block text-xs text-muted-foreground">
                          API Key
                          {editingProviderId
                            ? '（留空保持不变）'
                            : pType === 'ollama'
                              ? '（可留空）'
                              : ''}
                        </label>
                        <Input
                          type="password"
                          value={pApiKey}
                          onChange={(e) => setPApiKey(e.target.value)}
                          placeholder="sk-..."
                          className="kb-mono"
                        />
                      </div>
                      <div className="sm:col-span-2 space-y-1.5">
                        <div className="flex items-center justify-between">
                          <label className="block text-xs text-muted-foreground">默认模型 ID</label>
                          {pModelsList.length > 0 && (
                            <span className="text-xs text-muted-foreground kb-tabular">
                              已获取 {pModelsList.length} 个模型
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <Popover
                            open={modelPickerOpen && pModelsList.length > 0}
                            onOpenChange={setModelPickerOpen}
                          >
                            <PopoverAnchor asChild>
                              <div className="relative flex-1 min-w-0">
                                <Input
                                  value={pDefaultModel}
                                  onChange={(e) => setPDefaultModel(e.target.value)}
                                  placeholder={
                                    pModelsList.length > 0
                                      ? '选择或输入模型 ID'
                                      : 'deepseek-chat / gpt-4o-mini / gemini-2.5-flash'
                                  }
                                  className={`kb-mono ${pModelsList.length > 0 ? 'pr-9' : ''}`}
                                />
                                {pModelsList.length > 0 && (
                                  <button
                                    type="button"
                                    aria-label="展开模型列表"
                                    onClick={() => setModelPickerOpen((prev) => !prev)}
                                    className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
                                  >
                                    <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.5} />
                                  </button>
                                )}
                              </div>
                            </PopoverAnchor>
                            <PopoverContent
                              align="start"
                              sideOffset={6}
                              className="w-[var(--radix-popover-trigger-width)] p-1.5 space-y-1.5"
                            >
                              <Input
                                value={modelSearch}
                                onChange={(e) => setModelSearch(e.target.value)}
                                placeholder="搜索模型 ID..."
                                className="h-8 text-xs kb-mono"
                                autoFocus
                              />
                              <div className="max-h-56 overflow-y-auto space-y-0.5">
                                {(() => {
                                  const kw = modelSearch.trim().toLowerCase();
                                  const filtered = kw
                                    ? pModelsList.filter((m) => m.toLowerCase().includes(kw))
                                    : pModelsList;
                                  if (filtered.length === 0) {
                                    return (
                                      <div className="py-4 text-center text-xs text-muted-foreground">
                                        未匹配到模型
                                      </div>
                                    );
                                  }
                                  return filtered.map((m) => {
                                    const selected = pDefaultModel === m;
                                    return (
                                      <button
                                        key={m}
                                        type="button"
                                        onClick={() => {
                                          setPDefaultModel(m);
                                          setModelPickerOpen(false);
                                          setModelSearch('');
                                        }}
                                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-left text-xs kb-mono transition-colors ${
                                          selected
                                            ? 'bg-accent text-accent-foreground font-medium'
                                            : 'text-foreground hover:bg-secondary'
                                        }`}
                                      >
                                        <span className="truncate">{m}</span>
                                        {selected && <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />}
                                      </button>
                                    );
                                  });
                                })()}
                              </div>
                            </PopoverContent>
                          </Popover>
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => void handleFetchFormModels()}
                            disabled={fetchingFormModels}
                            className="shrink-0"
                          >
                            <RefreshCw
                              className={fetchingFormModels ? 'animate-spin' : ''}
                              strokeWidth={1.5}
                            />
                            <span>拉取</span>
                          </Button>
                        </div>
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <Button type="submit">保存渠道</Button>
                    </div>
                  </form>
                </TabsContent>

                <TabsContent value="routes" className="space-y-4">
                  <p className="text-[13px] text-muted-foreground">
                    按任务分别指定模型，例如用更轻量模型做打标、长上下文模型做摘要。
                  </p>
                  <div className="space-y-3">
                    {routes.map((route) => {
                      const meta = ROLE_LABELS[route.role];
                      const selectedProv = providers.find((p) => p.id === route.provider_id);
                      const modelOptions = selectedProv?.models_cache ?? [];
                      const isReserved = route.role === 'embedding_model';
                      const datalistId = `route-models-${route.role}`;
                      return (
                        <div
                          key={route.role}
                          className={`rounded-xl border border-border bg-background p-4 space-y-3 ${
                            isReserved ? 'opacity-65' : ''
                          }`}
                        >
                          <div>
                            <div className="text-[14px] font-medium flex items-center gap-2 text-foreground">
                              <span>{meta.title}</span>
                              {isReserved && <Badge>预留</Badge>}
                            </div>
                            <div className="text-xs text-muted-foreground mt-1">{meta.desc}</div>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <Select
                              disabled={isReserved}
                              value={route.provider_id || '__none__'}
                              onValueChange={(v) => {
                                const pid = v === '__none__' ? null : v;
                                const p = providers.find((x) => x.id === pid);
                                setRoutes((prev) =>
                                  prev.map((r) =>
                                    r.role === route.role
                                      ? {
                                          ...r,
                                          provider_id: pid,
                                          model: pid
                                            ? p?.default_model || p?.models_cache[0] || ''
                                            : null,
                                        }
                                      : r
                                  )
                                );
                              }}
                            >
                              <SelectTrigger className="w-full">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="__none__">
                                  {route.role === 'vision_model' ? '不启用' : '默认回退'}
                                </SelectItem>
                                {providers
                                  .filter((p) => p.enabled || p.id === route.provider_id)
                                  .map((p) => (
                                    <SelectItem key={p.id} value={p.id}>
                                      {p.name} ({p.type}){p.enabled ? '' : ' [已禁用]'}
                                    </SelectItem>
                                  ))}
                              </SelectContent>
                            </Select>

                            <div>
                              <Input
                                disabled={isReserved || !route.provider_id}
                                list={modelOptions.length > 0 ? datalistId : undefined}
                                value={route.model || ''}
                                onChange={(e) =>
                                  setRoutes((prev) =>
                                    prev.map((r) =>
                                      r.role === route.role
                                        ? { ...r, model: e.target.value || null }
                                        : r
                                    )
                                  )
                                }
                                placeholder={modelOptions.length > 0 ? '搜索或选择模型 ID' : '模型 ID'}
                                className="text-xs kb-mono"
                              />
                              {modelOptions.length > 0 && (
                                <datalist id={datalistId}>
                                  {modelOptions.map((m) => (
                                    <option key={m} value={m} />
                                  ))}
                                </datalist>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="flex justify-end">
                    <Button onClick={() => void handleSaveRoutes()}>保存路由</Button>
                  </div>
                </TabsContent>

                <TabsContent value="tags" className="space-y-6">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <form
                      onSubmit={handleMergeTags}
                      className="rounded-xl border border-border bg-background p-4 space-y-3"
                    >
                      <h4 className="text-[13px] font-medium text-foreground">合并标签</h4>
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        将源标签迁移至目标标签，并自动建立同义词映射。
                      </p>
                      <Select
                        value={mergeSource || '__empty__'}
                        onValueChange={(v) => setMergeSource(v === '__empty__' ? '' : v)}
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="选择源标签" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__empty__">选择源标签</SelectItem>
                          {tags.map((t) => (
                            <SelectItem key={t.id} value={t.name}>
                              {t.name} ({t.doc_count})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Input
                        required
                        value={mergeTarget}
                        onChange={(e) => setMergeTarget(e.target.value)}
                        placeholder="目标标签，例如 LLM"
                      />
                      <Button type="submit" className="w-full">
                        合并并同步 Vault
                      </Button>
                    </form>

                    <form
                      onSubmit={handleAddAlias}
                      className="rounded-xl border border-border bg-background p-4 space-y-3"
                    >
                      <h4 className="text-[13px] font-medium text-foreground">同义词映射</h4>
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        将常见别名自动归一化到标准标签（如「大语言模型」→「LLM」）。
                      </p>
                      <Input
                        required
                        value={aliasInput}
                        onChange={(e) => setAliasInput(e.target.value)}
                        placeholder="同义词"
                      />
                      <Input
                        required
                        value={aliasTarget}
                        onChange={(e) => setAliasTarget(e.target.value)}
                        placeholder="标准标签"
                      />
                      <Button type="submit" variant="outline" className="w-full">
                        添加规则
                      </Button>
                    </form>
                  </div>

                  <div className="space-y-2.5">
                    <h4 className="text-xs font-medium text-muted-foreground kb-tabular">
                      受控词表（{tags.length}）
                    </h4>
                    <div className="flex flex-wrap gap-2">
                      {tags.map((t) => (
                        <Badge key={t.id} className="px-2.5 py-1 bg-background">
                          <span className="text-foreground">#{t.name}</span>
                          <span className="text-muted-foreground kb-mono kb-tabular">{t.doc_count}</span>
                          {t.aliases.length > 0 && (
                            <span className="text-accent-foreground">← {t.aliases.join(', ')}</span>
                          )}
                        </Badge>
                      ))}
                    </div>
                  </div>
                </TabsContent>

                <TabsContent value="mobile" className="space-y-4">
                  <div className="rounded-xl border border-border bg-background p-4 space-y-3">
                    <div className="flex items-center gap-2 text-[13px] font-medium text-foreground">
                      <KeyRound className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
                      <span>访问会话鉴权</span>
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      服务端配置 <code className="kb-mono">KB_API_TOKEN</code> 后，验证将建立 HttpOnly 会话 Cookie，不在 localStorage 存储明文密钥。
                    </p>
                    <div className="flex gap-2">
                      <Input
                        type="password"
                        value={apiToken}
                        onChange={(e) => setApiToken(e.target.value)}
                        placeholder="KB_API_TOKEN"
                        className="flex-1 kb-mono"
                      />
                      <Button
                        type="button"
                        onClick={async () => {
                          setError(null);
                          try {
                            const trimmed = apiToken.trim();
                            if (trimmed) {
                              await api.createSession(trimmed);
                              setApiToken('');
                              flash('已建立安全会话');
                            } else {
                              await api.clearSession();
                              flash('已退出当前会话');
                            }
                            onUpdated();
                          } catch (err: any) {
                            setError(err?.message || 'Token 验证失败');
                          }
                        }}
                      >
                        {apiToken.trim() ? '验证登录' : '退出会话'}
                      </Button>
                    </div>
                  </div>

                  <div className="rounded-xl border border-border bg-background p-4 space-y-2.5">
                    <h4 className="text-[13px] font-medium text-foreground">
                      手机端采集（iOS 快捷指令 / Android PWA）
                    </h4>
                    <ul className="text-xs text-muted-foreground space-y-1.5 list-disc pl-4 leading-relaxed">
                      <li>
                        <strong className="font-medium text-text-secondary">Android</strong>：在 Chrome 添加到主屏幕，即可从系统分享菜单直接发送到 Personal KB。
                      </li>
                      <li>
                        <strong className="font-medium text-text-secondary">iOS 快捷指令</strong>：新建快捷指令并勾选在共享表单中显示，向以下端点发送 <code className="kb-mono">POST</code> JSON <code className="kb-mono">{`{"input": 快捷指令输入}`}</code>；开启鉴权时添加请求头 <code className="kb-mono">Authorization: Bearer &lt;KB_API_TOKEN&gt;</code>。
                      </li>
                    </ul>
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-card border border-border px-3 py-2 kb-mono text-xs">
                      <span className="truncate text-text-secondary">{`${origin}/api/ingest/url`}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="text-accent-foreground shrink-0"
                        onClick={() => void copyText('ingest', `${origin}/api/ingest/url`)}
                      >
                        {copiedKey === 'ingest' ? (
                          <Check strokeWidth={1.5} />
                        ) : (
                          <Copy strokeWidth={1.5} />
                        )}
                        <span>{copiedKey === 'ingest' ? '已复制' : '复制'}</span>
                      </Button>
                    </div>
                  </div>

                  <div className="rounded-xl border border-border bg-background p-4 space-y-2.5">
                    <h4 className="text-[13px] font-medium text-foreground">MCP Server 端点</h4>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      提供 <code className="kb-mono">search_knowledge</code>、<code className="kb-mono">get_document</code>、<code className="kb-mono">list_tags</code>、<code className="kb-mono">ingest_url</code>、<code className="kb-mono">ingest_text</code>、<code className="kb-mono">get_job_status</code>、<code className="kb-mono">save_notes</code> 工具。
                    </p>
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-card border border-border px-3 py-2 kb-mono text-xs">
                      <span className="truncate text-text-secondary">{`${origin}/mcp`}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="text-accent-foreground shrink-0"
                        onClick={() => void copyText('mcp', `${origin}/mcp`)}
                      >
                        {copiedKey === 'mcp' ? (
                          <Check strokeWidth={1.5} />
                        ) : (
                          <Copy strokeWidth={1.5} />
                        )}
                        <span>{copiedKey === 'mcp' ? '已复制' : '复制'}</span>
                      </Button>
                    </div>
                  </div>

                  <div className="rounded-xl border border-border bg-background p-4 flex items-center justify-between gap-4">
                    <div className="space-y-1">
                      <div className="text-[13px] font-medium flex items-center gap-2 text-foreground">
                        <Database className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
                        <span>重建 SQLite 索引</span>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        在 Obsidian 等编辑器手动修改 vault/docs/ 文件后重新同步索引。
                      </p>
                    </div>
                    <Button type="button" variant="outline" onClick={() => void handleReindex()}>
                      重建
                    </Button>
                  </div>
                </TabsContent>
              </>
            )}
          </div>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
};
