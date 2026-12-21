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
  Copy,
  Cpu,
  Database,
  GitMerge,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Smartphone,
  Tags,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { api } from '../api';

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

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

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
  };

  const handleStartEditProvider = (p: ProviderPublicConfig) => {
    setEditingProviderId(p.id);
    setPName(p.name);
    setPType(p.type);
    setPBaseUrl(p.base_url);
    setPApiKey('');
    setPDefaultModel(p.default_model || '');
    setError(null);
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
    if (!window.confirm(`确认删除渠道「${p.name}」？关联的任务路由将自动置空。`)) return;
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
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/45 p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-3xl max-h-[90vh] flex flex-col rounded-t-2xl sm:rounded-2xl bg-[var(--kb-panel)] border border-[var(--kb-border-strong)] shadow-[var(--kb-shadow-float)] overflow-hidden kb-enter">
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between px-5 py-4 border-b border-[var(--kb-border)]">
          <div>
            <h2 className="kb-serif text-base font-semibold text-[var(--kb-text)]">设置</h2>
            <p className="text-xs text-[var(--kb-muted)] mt-1">
              模型渠道、任务路由、标签治理与接入配置
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭设置"
            className="w-8 h-8 inline-flex items-center justify-center rounded-lg hover:bg-[var(--kb-subtle)] text-[var(--kb-muted)] hover:text-[var(--kb-text)] transition-colors"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Tabs */}
        <div className="shrink-0 flex items-center gap-2 px-5 border-b border-[var(--kb-border)] overflow-x-auto">
          {[
            { id: 'providers' as const, label: '模型渠道', icon: Cpu },
            { id: 'routes' as const, label: '任务路由', icon: GitMerge },
            { id: 'tags' as const, label: '标签治理', icon: Tags },
            { id: 'mobile' as const, label: '接入与索引', icon: Smartphone },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`h-11 inline-flex items-center gap-2 px-3 text-[13px] font-medium border-b-2 transition-colors whitespace-nowrap ${
                  active
                    ? 'border-[var(--kb-accent)] text-[var(--kb-accent-text)]'
                    : 'border-transparent text-[var(--kb-muted)] hover:text-[var(--kb-text)]'
                }`}
              >
                <Icon className="w-4 h-4" strokeWidth={1.5} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {notice && (
            <div className="text-[13px] text-[var(--kb-pos)] bg-[var(--kb-pos-soft)] rounded-lg px-4 py-2 kb-tabular">
              {notice}
            </div>
          )}
          {error && (
            <div className="text-[13px] text-[var(--kb-neg)] bg-[var(--kb-neg-soft)] rounded-lg px-4 py-2">
              {error}
            </div>
          )}

          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-[13px] text-[var(--kb-muted)]">
              <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.5} />
              <span>加载中</span>
            </div>
          ) : (
            <>
              {tab === 'providers' && (
                <div className="space-y-6">
                  {/* Existing Providers */}
                  <div className="space-y-2">
                    <h3 className="text-xs font-medium text-[var(--kb-muted)] kb-tabular">
                      已配置渠道（{providers.length}）
                    </h3>
                    {providers.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-[var(--kb-border-strong)] p-5 text-center text-[13px] text-[var(--kb-muted)]">
                        暂未配置外部模型渠道，当前使用内置本地规则生成基础摘要与标签。
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {providers.map((p) => (
                          <div
                            key={p.id}
                            className={`rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                              p.enabled ? '' : 'opacity-60'
                            }`}
                          >
                            <div className="space-y-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-medium text-[14px] text-[var(--kb-text)]">{p.name}</span>
                                <span className="text-xs kb-mono px-1.5 py-0.5 rounded bg-[var(--kb-subtle)] text-[var(--kb-text-secondary)]">
                                  {p.type}
                                </span>
                                {!p.enabled && (
                                  <span className="text-xs px-1.5 py-0.5 rounded bg-[var(--kb-warn-soft)] text-[var(--kb-warn)]">
                                    已禁用
                                  </span>
                                )}
                                {p.default_model && (
                                  <span className="text-xs kb-mono text-[var(--kb-accent-text)]">
                                    {p.default_model}
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-[var(--kb-muted)] kb-mono kb-tabular truncate">
                                {p.base_url} · Key {p.has_api_key ? p.api_key_masked : '未填写'} · {p.models_cache.length} 个模型
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => void handleTestProvider(p)}
                                disabled={testingId === p.id}
                                className="h-8 inline-flex items-center gap-1.5 px-3 text-xs rounded-lg border border-[var(--kb-border)] bg-[var(--kb-panel)] text-[var(--kb-text-secondary)] hover:text-[var(--kb-text)] hover:border-[var(--kb-border-strong)] disabled:opacity-50 transition-colors"
                                title="测试连通性"
                              >
                                {testingId === p.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                                ) : (
                                  <Zap className="w-3.5 h-3.5" strokeWidth={1.5} />
                                )}
                                <span>测试</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleFetchModels(p.id)}
                                disabled={fetchingId === p.id}
                                className="h-8 inline-flex items-center gap-1.5 px-3 text-xs rounded-lg border border-[var(--kb-border)] bg-[var(--kb-panel)] text-[var(--kb-text-secondary)] hover:text-[var(--kb-text)] hover:border-[var(--kb-border-strong)] disabled:opacity-50 transition-colors"
                              >
                                <RefreshCw
                                  className={`w-3.5 h-3.5 ${fetchingId === p.id ? 'animate-spin' : ''}`}
                                  strokeWidth={1.5}
                                />
                                <span>拉取</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleStartEditProvider(p)}
                                className="w-8 h-8 inline-flex items-center justify-center rounded-lg border border-[var(--kb-border)] bg-[var(--kb-panel)] text-[var(--kb-muted)] hover:text-[var(--kb-text)] transition-colors"
                                title="编辑渠道"
                                aria-label="编辑渠道"
                              >
                                <Pencil className="w-3.5 h-3.5" strokeWidth={1.5} />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleToggleProvider(p)}
                                className={`w-8 h-8 inline-flex items-center justify-center rounded-lg border border-[var(--kb-border)] bg-[var(--kb-panel)] transition-colors ${
                                  p.enabled
                                    ? 'text-[var(--kb-pos)] hover:text-[var(--kb-warn)]'
                                    : 'text-[var(--kb-muted)] hover:text-[var(--kb-pos)]'
                                }`}
                                title={p.enabled ? '禁用渠道' : '启用渠道'}
                                aria-label={p.enabled ? '禁用渠道' : '启用渠道'}
                              >
                                <Power className="w-3.5 h-3.5" strokeWidth={1.5} />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteProvider(p)}
                                className="w-8 h-8 inline-flex items-center justify-center rounded-lg border border-[var(--kb-border)] bg-[var(--kb-panel)] text-[var(--kb-muted)] hover:text-[var(--kb-neg)] transition-colors"
                                title="删除渠道"
                                aria-label="删除渠道"
                              >
                                <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Add / Edit Provider Form */}
                  <form
                    onSubmit={handleAddProvider}
                    className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] p-4 space-y-4"
                  >
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-medium text-[var(--kb-muted)] flex items-center gap-1.5">
                        {editingProviderId ? (
                          <Pencil className="w-3.5 h-3.5" strokeWidth={1.5} />
                        ) : (
                          <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                        )}
                        <span>{editingProviderId ? '编辑渠道' : '新增渠道'}</span>
                      </h3>
                      {editingProviderId && (
                        <button
                          type="button"
                          onClick={resetProviderForm}
                          className="text-xs text-[var(--kb-muted)] hover:text-[var(--kb-text)] transition-colors"
                        >
                          取消编辑
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs text-[var(--kb-muted)] mb-1">渠道名称</label>
                        <input
                          required
                          value={pName}
                          onChange={(e) => setPName(e.target.value)}
                          placeholder="DeepSeek / OpenRouter / Gemini"
                          className="w-full h-9 rounded-lg bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 text-[13px] focus:outline-none focus:border-[var(--kb-accent)] transition-colors"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--kb-muted)] mb-1">协议类型</label>
                        <select
                          value={pType}
                          onChange={(e) => {
                            const next = e.target.value as ProviderType;
                            setPType(next);
                            setPBaseUrl(defaultBaseUrl(next));
                          }}
                          className="w-full h-9 rounded-lg bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 text-[13px] focus:outline-none focus:border-[var(--kb-accent)] transition-colors"
                        >
                          <option value="openai-compatible">OpenAI 兼容</option>
                          <option value="gemini">Google Gemini</option>
                          <option value="anthropic">Anthropic Claude</option>
                          <option value="ollama">Ollama 本地</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--kb-muted)] mb-1">API Base URL</label>
                        <input
                          required
                          value={pBaseUrl}
                          onChange={(e) => setPBaseUrl(e.target.value)}
                          className="w-full h-9 rounded-lg bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 text-[13px] kb-mono focus:outline-none focus:border-[var(--kb-accent)] transition-colors"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--kb-muted)] mb-1">
                          API Key
                          {editingProviderId ? '（留空保持不变）' : pType === 'ollama' ? '（可留空）' : ''}
                        </label>
                        <input
                          type="password"
                          value={pApiKey}
                          onChange={(e) => setPApiKey(e.target.value)}
                          placeholder="sk-..."
                          className="w-full h-9 rounded-lg bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 text-[13px] kb-mono focus:outline-none focus:border-[var(--kb-accent)] transition-colors"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs text-[var(--kb-muted)] mb-1">
                          默认模型 ID（保存后也可点击「拉取」获取）
                        </label>
                        <input
                          value={pDefaultModel}
                          onChange={(e) => setPDefaultModel(e.target.value)}
                          placeholder="deepseek-chat / gpt-4o-mini / gemini-2.5-flash"
                          className="w-full h-9 rounded-lg bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 text-[13px] kb-mono focus:outline-none focus:border-[var(--kb-accent)] transition-colors"
                        />
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        className="h-9 px-4 text-[13px] font-medium rounded-lg bg-[var(--kb-accent)] hover:bg-[var(--kb-accent-hover)] text-[var(--kb-accent-ink)] transition-colors"
                      >
                        保存渠道
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {tab === 'routes' && (
                <div className="space-y-4">
                  <p className="text-[13px] text-[var(--kb-muted)]">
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
                          className={`rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] p-4 space-y-3 ${
                            isReserved ? 'opacity-65' : ''
                          }`}
                        >
                          <div>
                            <div className="text-[14px] font-medium flex items-center gap-2 text-[var(--kb-text)]">
                              <span>{meta.title}</span>
                              {isReserved && (
                                <span className="text-xs px-1.5 py-0.5 rounded bg-[var(--kb-subtle)] text-[var(--kb-muted)]">
                                  预留
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-[var(--kb-muted)] mt-1">{meta.desc}</div>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <select
                              disabled={isReserved}
                              value={route.provider_id || ''}
                              onChange={(e) => {
                                const pid = e.target.value || null;
                                const p = providers.find((x) => x.id === pid);
                                setRoutes((prev) =>
                                  prev.map((r) =>
                                    r.role === route.role
                                      ? {
                                          ...r,
                                          provider_id: pid,
                                          model: pid ? p?.default_model || p?.models_cache[0] || '' : null,
                                        }
                                      : r
                                  )
                                );
                              }}
                              className="h-9 rounded-lg bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 text-xs focus:outline-none focus:border-[var(--kb-accent)] disabled:cursor-not-allowed"
                            >
                              <option value="">
                                {route.role === 'vision_model' ? '不启用' : '默认回退'}
                              </option>
                              {providers
                                .filter((p) => p.enabled || p.id === route.provider_id)
                                .map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.name} ({p.type}){p.enabled ? '' : ' [已禁用]'}
                                  </option>
                                ))}
                            </select>

                            <div>
                              <input
                                disabled={isReserved || !route.provider_id}
                                list={modelOptions.length > 0 ? datalistId : undefined}
                                value={route.model || ''}
                                onChange={(e) =>
                                  setRoutes((prev) =>
                                    prev.map((r) =>
                                      r.role === route.role ? { ...r, model: e.target.value || null } : r
                                    )
                                  )
                                }
                                placeholder={modelOptions.length > 0 ? '搜索或选择模型 ID' : '模型 ID'}
                                className="w-full h-9 rounded-lg bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 text-xs kb-mono focus:outline-none focus:border-[var(--kb-accent)] disabled:opacity-50 disabled:cursor-not-allowed"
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
                    <button
                      type="button"
                      onClick={() => void handleSaveRoutes()}
                      className="h-9 px-4 text-[13px] font-medium rounded-lg bg-[var(--kb-accent)] hover:bg-[var(--kb-accent-hover)] text-[var(--kb-accent-ink)] transition-colors"
                    >
                      保存路由
                    </button>
                  </div>
                </div>
              )}

              {tab === 'tags' && (
                <div className="space-y-6">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <form
                      onSubmit={handleMergeTags}
                      className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] p-4 space-y-3"
                    >
                      <h4 className="text-[13px] font-medium text-[var(--kb-text)]">合并标签</h4>
                      <p className="text-xs text-[var(--kb-muted)] leading-relaxed">
                        将源标签迁移至目标标签，并自动建立同义词映射。
                      </p>
                      <select
                        required
                        value={mergeSource}
                        onChange={(e) => setMergeSource(e.target.value)}
                        className="w-full h-9 rounded-lg bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 text-xs focus:outline-none focus:border-[var(--kb-accent)]"
                      >
                        <option value="">选择源标签</option>
                        {tags.map((t) => (
                          <option key={t.id} value={t.name}>
                            {t.name} ({t.doc_count})
                          </option>
                        ))}
                      </select>
                      <input
                        required
                        value={mergeTarget}
                        onChange={(e) => setMergeTarget(e.target.value)}
                        placeholder="目标标签，例如 LLM"
                        className="w-full h-9 rounded-lg bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 text-xs focus:outline-none focus:border-[var(--kb-accent)]"
                      />
                      <button
                        type="submit"
                        className="w-full h-9 text-xs font-medium rounded-lg bg-[var(--kb-accent)] hover:bg-[var(--kb-accent-hover)] text-[var(--kb-accent-ink)] transition-colors"
                      >
                        合并并同步 Vault
                      </button>
                    </form>

                    <form
                      onSubmit={handleAddAlias}
                      className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] p-4 space-y-3"
                    >
                      <h4 className="text-[13px] font-medium text-[var(--kb-text)]">同义词映射</h4>
                      <p className="text-xs text-[var(--kb-muted)] leading-relaxed">
                        将常见别名自动归一化到标准标签（如「大语言模型」→「LLM」）。
                      </p>
                      <input
                        required
                        value={aliasInput}
                        onChange={(e) => setAliasInput(e.target.value)}
                        placeholder="同义词"
                        className="w-full h-9 rounded-lg bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 text-xs focus:outline-none focus:border-[var(--kb-accent)]"
                      />
                      <input
                        required
                        value={aliasTarget}
                        onChange={(e) => setAliasTarget(e.target.value)}
                        placeholder="标准标签"
                        className="w-full h-9 rounded-lg bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 text-xs focus:outline-none focus:border-[var(--kb-accent)]"
                      />
                      <button
                        type="submit"
                        className="w-full h-9 text-xs font-medium rounded-lg border border-[var(--kb-border)] bg-[var(--kb-panel)] text-[var(--kb-text)] hover:bg-[var(--kb-subtle)] transition-colors"
                      >
                        添加规则
                      </button>
                    </form>
                  </div>

                  <div className="space-y-2">
                    <h4 className="text-xs font-medium text-[var(--kb-muted)] kb-tabular">
                      受控词表（{tags.length}）
                    </h4>
                    <div className="flex flex-wrap gap-2">
                      {tags.map((t) => (
                        <div
                          key={t.id}
                          className="text-xs px-2.5 py-1 rounded bg-[var(--kb-bg)] border border-[var(--kb-border)] flex items-center gap-1.5"
                        >
                          <span className="text-[var(--kb-text)]">#{t.name}</span>
                          <span className="text-[var(--kb-muted)] kb-mono kb-tabular">{t.doc_count}</span>
                          {t.aliases.length > 0 && (
                            <span className="text-[var(--kb-accent-text)]">
                              ← {t.aliases.join(', ')}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {tab === 'mobile' && (
                <div className="space-y-4">
                  {/* Session Auth */}
                  <div className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] p-4 space-y-3">
                    <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--kb-text)]">
                      <KeyRound className="w-4 h-4 text-[var(--kb-muted)]" strokeWidth={1.5} />
                      <span>访问会话鉴权</span>
                    </div>
                    <p className="text-xs text-[var(--kb-muted)] leading-relaxed">
                      服务端配置 <code className="kb-mono">KB_API_TOKEN</code> 后，验证将建立 HttpOnly 会话 Cookie，不在 localStorage 存储明文密钥。
                    </p>
                    <div className="flex gap-2">
                      <input
                        type="password"
                        value={apiToken}
                        onChange={(e) => setApiToken(e.target.value)}
                        placeholder="KB_API_TOKEN"
                        className="flex-1 h-9 rounded-lg bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 text-xs kb-mono focus:outline-none focus:border-[var(--kb-accent)]"
                      />
                      <button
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
                        className="h-9 px-4 text-xs font-medium rounded-lg bg-[var(--kb-accent)] hover:bg-[var(--kb-accent-hover)] text-[var(--kb-accent-ink)] transition-colors shrink-0"
                      >
                        {apiToken.trim() ? '验证登录' : '退出会话'}
                      </button>
                    </div>
                  </div>

                  {/* Mobile Shortcut & PWA */}
                  <div className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] p-4 space-y-2.5">
                    <h4 className="text-[13px] font-medium text-[var(--kb-text)]">
                      手机端采集（iOS 快捷指令 / Android PWA）
                    </h4>
                    <ul className="text-xs text-[var(--kb-muted)] space-y-1.5 list-disc pl-4 leading-relaxed">
                      <li>
                        <strong className="font-medium text-[var(--kb-text-secondary)]">Android</strong>：在 Chrome 添加到主屏幕，即可从系统分享菜单直接发送到 Personal KB。
                      </li>
                      <li>
                        <strong className="font-medium text-[var(--kb-text-secondary)]">iOS 快捷指令</strong>：新建快捷指令并勾选在共享表单中显示，向以下端点发送 <code className="kb-mono">POST</code> JSON <code className="kb-mono">{`{"input": 快捷指令输入}`}</code>；开启鉴权时添加请求头 <code className="kb-mono">Authorization: Bearer &lt;KB_API_TOKEN&gt;</code>。
                      </li>
                    </ul>
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 py-2 kb-mono text-xs">
                      <span className="truncate text-[var(--kb-text-secondary)]">{`${origin}/api/ingest/url`}</span>
                      <button
                        type="button"
                        onClick={() => void copyText('ingest', `${origin}/api/ingest/url`)}
                        className="shrink-0 text-[var(--kb-accent-text)] inline-flex items-center gap-1 hover:underline"
                      >
                        {copiedKey === 'ingest' ? (
                          <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                        ) : (
                          <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />
                        )}
                        <span>{copiedKey === 'ingest' ? '已复制' : '复制'}</span>
                      </button>
                    </div>
                  </div>

                  {/* MCP Server */}
                  <div className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] p-4 space-y-2.5">
                    <h4 className="text-[13px] font-medium text-[var(--kb-text)]">MCP Server 端点</h4>
                    <p className="text-xs text-[var(--kb-muted)] leading-relaxed">
                      提供 <code className="kb-mono">search_knowledge</code>、<code className="kb-mono">get_document</code>、<code className="kb-mono">list_tags</code>、<code className="kb-mono">ingest_url</code>、<code className="kb-mono">ingest_text</code>、<code className="kb-mono">get_job_status</code>、<code className="kb-mono">save_notes</code> 工具。
                    </p>
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 py-2 kb-mono text-xs">
                      <span className="truncate text-[var(--kb-text-secondary)]">{`${origin}/mcp`}</span>
                      <button
                        type="button"
                        onClick={() => void copyText('mcp', `${origin}/mcp`)}
                        className="shrink-0 text-[var(--kb-accent-text)] inline-flex items-center gap-1 hover:underline"
                      >
                        {copiedKey === 'mcp' ? (
                          <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                        ) : (
                          <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />
                        )}
                        <span>{copiedKey === 'mcp' ? '已复制' : '复制'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Vault Reindex */}
                  <div className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] p-4 flex items-center justify-between gap-4">
                    <div className="space-y-1">
                      <div className="text-[13px] font-medium flex items-center gap-2 text-[var(--kb-text)]">
                        <Database className="w-4 h-4 text-[var(--kb-muted)]" strokeWidth={1.5} />
                        <span>重建 SQLite 索引</span>
                      </div>
                      <p className="text-xs text-[var(--kb-muted)]">
                        在 Obsidian 等编辑器手动修改 vault/docs/ 文件后重新同步索引。
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleReindex()}
                      className="shrink-0 h-9 px-4 text-xs font-medium rounded-lg border border-[var(--kb-border)] bg-[var(--kb-panel)] text-[var(--kb-text)] hover:bg-[var(--kb-subtle)] transition-colors"
                    >
                      重建
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
