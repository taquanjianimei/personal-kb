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
    title: '主摘要与结构化提炼模型',
    desc: '负责生成核心摘要、要点列表与文档清洗，推荐高质量长上下文模型',
  },
  tagging_model: {
    title: '受控标签分类模型（可选）',
    desc: '可绑定更便宜/更快的模型单独执行标签归一化；留空则复用主摘要模型',
  },
  vision_model: {
    title: '多模态识图模型（VLM，可选）',
    desc: '小红书图文或正文过短的截图文章自动提取图内文字与清单',
  },
  embedding_model: {
    title: '向量检索模型（预留）',
    desc: '用于后续语义向量化扩展配置',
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

  // Provider form
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [pName, setPName] = useState('');
  const [pType, setPType] = useState<ProviderType>('openai-compatible');
  const [pBaseUrl, setPBaseUrl] = useState(defaultBaseUrl('openai-compatible'));
  const [pApiKey, setPApiKey] = useState('');
  const [pDefaultModel, setPDefaultModel] = useState('');

  // Tag governance form
  const [mergeSource, setMergeSource] = useState('');
  const [mergeTarget, setMergeTarget] = useState('');
  const [aliasInput, setAliasInput] = useState('');
  const [aliasTarget, setAliasTarget] = useState('');

  // Session token input (never persisted in localStorage)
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
      flash(wasEdit ? '模型 Provider 已更新' : '模型 Provider 已保存');
    } catch (err: any) {
      setError(err?.message || '保存 Provider 失败');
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
      setError(err?.message || '切换 Provider 状态失败');
    }
  };

  const handleTestProvider = async (p: ProviderPublicConfig) => {
    setTestingId(p.id);
    setError(null);
    try {
      const res = await api.testProvider(p.id);
      flash(`${p.name} (${res.model}) 连通成功，耗时 ${res.latencyMs}ms`);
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
      flash(`成功拉取 ${res.models.length} 个可用模型`);
    } catch (err: any) {
      setError(err?.message || '拉取模型列表失败');
    } finally {
      setFetchingId(null);
    }
  };

  const handleDeleteProvider = async (p: ProviderPublicConfig) => {
    if (!window.confirm(`确认删除 Provider「${p.name}」？关联的任务路由将自动置空。`)) return;
    setError(null);
    try {
      await api.deleteProvider(p.id);
      if (editingProviderId === p.id) resetProviderForm();
      await loadAll();
      onUpdated();
      flash('Provider 已删除');
    } catch (err: any) {
      setError(err?.message || '删除 Provider 失败');
    }
  };

  const handleSaveRoutes = async () => {
    setError(null);
    try {
      await api.saveRoutes(routes);
      flash('任务模型路由已更新');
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
      flash(`已合并标签并同步 ${res.affected} 篇文档，旧标签已自动加入同义词表`);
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
      flash('同义词归一化规则已添加');
    } catch (err: any) {
      setError(err?.message || '添加同义词失败');
    }
  };

  const handleReindex = async () => {
    setError(null);
    try {
      const res = await api.reindexVault();
      onUpdated();
      const removedPart = res.removed ? `，清理已删 ${res.removed} 篇` : '';
      flash(`Vault 索引重建完成：已索引 ${res.indexed} 篇${removedPart}，跳过 ${res.skipped} 篇`);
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
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-3xl max-h-[90vh] flex flex-col rounded-t-2xl sm:rounded-2xl bg-[var(--kb-panel)] border border-[var(--kb-border)] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between px-5 py-4 border-b border-[var(--kb-border)]">
          <div>
            <h2 className="text-base font-semibold">系统设置与知识治理</h2>
            <p className="text-xs text-[var(--kb-muted)] mt-0.5">
              配置大模型渠道、任务路由、受控标签治理及双端接入方式
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-[var(--kb-subtle)] text-[var(--kb-muted)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="shrink-0 flex items-center gap-1 px-5 pt-3 border-b border-[var(--kb-border)] overflow-x-auto">
          {[
            { id: 'providers' as const, label: '大模型 Provider', icon: Cpu },
            { id: 'routes' as const, label: '任务路由', icon: GitMerge },
            { id: 'tags' as const, label: '标签治理', icon: Tags },
            { id: 'mobile' as const, label: '双端采集 & MCP', icon: Smartphone },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium border-b-2 transition whitespace-nowrap ${
                  active
                    ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                    : 'border-transparent text-[var(--kb-muted)] hover:text-[var(--kb-text)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {notice && (
            <div className="text-xs text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 rounded-xl px-3.5 py-2.5">
              {notice}
            </div>
          )}
          {error && (
            <div className="text-xs text-red-500 bg-red-500/10 border border-red-500/20 rounded-xl px-3.5 py-2.5">
              {error}
            </div>
          )}

          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-sm text-[var(--kb-muted)]">
              <Loader2 className="w-4 h-4 animate-spin" />
              加载配置中...
            </div>
          ) : (
            <>
              {tab === 'providers' && (
                <div className="space-y-5">
                  {/* Existing Providers */}
                  <div className="space-y-2.5">
                    <h3 className="text-xs font-semibold text-[var(--kb-muted)] uppercase tracking-wider">
                      已配置的 Provider ({providers.length})
                    </h3>
                    {providers.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-[var(--kb-border)] p-5 text-center text-xs text-[var(--kb-muted)]">
                        暂未配置外部大模型 Provider（当前入库会使用内置本地规则生成基础摘要与标签）。请在下方添加你的渠道。
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {providers.map((p) => (
                          <div
                            key={p.id}
                            className={`rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                              p.enabled ? '' : 'opacity-60'
                            }`}
                          >
                            <div className="space-y-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-medium text-sm">{p.name}</span>
                                <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[var(--kb-subtle)] border border-[var(--kb-border)]">
                                  {p.type}
                                </span>
                                {!p.enabled && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400">
                                    已禁用
                                  </span>
                                )}
                                {p.default_model && (
                                  <span className="text-[11px] font-mono text-blue-600 dark:text-blue-400">
                                    默认: {p.default_model}
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-[var(--kb-muted)] font-mono truncate">
                                {p.base_url} · Key: {p.has_api_key ? p.api_key_masked : '未填写'} · 缓存模型{' '}
                                {p.models_cache.length} 个
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                              <button
                                onClick={() => void handleTestProvider(p)}
                                disabled={testingId === p.id}
                                className="flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-lg border border-[var(--kb-border)] bg-[var(--kb-panel)] hover:border-emerald-500/50 transition"
                                title="发送轻量 ping 测试真实推理连通性"
                              >
                                <Zap
                                  className={`w-3.5 h-3.5 ${testingId === p.id ? 'animate-pulse text-amber-500' : ''}`}
                                />
                                测试
                              </button>
                              <button
                                onClick={() => void handleFetchModels(p.id)}
                                disabled={fetchingId === p.id}
                                className="flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-lg border border-[var(--kb-border)] bg-[var(--kb-panel)] hover:border-blue-500/50 transition"
                              >
                                <RefreshCw
                                  className={`w-3.5 h-3.5 ${fetchingId === p.id ? 'animate-spin' : ''}`}
                                />
                                拉取模型
                              </button>
                              <button
                                onClick={() => handleStartEditProvider(p)}
                                className="p-1.5 rounded-lg border border-[var(--kb-border)] text-[var(--kb-muted)] hover:text-blue-500"
                                title="编辑 Provider"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={() => void handleToggleProvider(p)}
                                className={`p-1.5 rounded-lg border border-[var(--kb-border)] ${
                                  p.enabled
                                    ? 'text-emerald-600 dark:text-emerald-400 hover:text-amber-500'
                                    : 'text-[var(--kb-muted)] hover:text-emerald-500'
                                }`}
                                title={p.enabled ? '禁用此 Provider' : '启用此 Provider'}
                              >
                                <Power className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={() => void handleDeleteProvider(p)}
                                className="p-1.5 rounded-lg border border-[var(--kb-border)] text-[var(--kb-muted)] hover:text-red-500"
                                title="删除"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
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
                    className="rounded-2xl border border-[var(--kb-border)] bg-[var(--kb-subtle)]/40 p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--kb-muted)] flex items-center gap-1.5">
                        {editingProviderId ? <Pencil className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                        {editingProviderId ? '编辑大模型 Provider' : '新增大模型 Provider'}
                      </h3>
                      {editingProviderId && (
                        <button
                          type="button"
                          onClick={resetProviderForm}
                          className="text-xs text-[var(--kb-muted)] hover:text-[var(--kb-text)]"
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
                          placeholder="例如：DeepSeek / OpenRouter / Gemini"
                          className="w-full rounded-xl bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 py-2 text-sm"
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
                          className="w-full rounded-xl bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 py-2 text-sm"
                        >
                          <option value="openai-compatible">OpenAI 兼容（DeepSeek / OpenRouter / vLLM 等）</option>
                          <option value="gemini">Google Gemini 原生</option>
                          <option value="anthropic">Anthropic Claude</option>
                          <option value="ollama">Ollama 本地模型</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--kb-muted)] mb-1">API Base URL</label>
                        <input
                          required
                          value={pBaseUrl}
                          onChange={(e) => setPBaseUrl(e.target.value)}
                          className="w-full rounded-xl bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 py-2 text-sm font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--kb-muted)] mb-1">
                          API Key{' '}
                          {editingProviderId
                            ? '（留空保持原有密钥不变）'
                            : pType === 'ollama'
                              ? '（Ollama 可留空）'
                              : ''}
                        </label>
                        <input
                          type="password"
                          value={pApiKey}
                          onChange={(e) => setPApiKey(e.target.value)}
                          placeholder="sk-..."
                          className="w-full rounded-xl bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 py-2 text-sm font-mono"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs text-[var(--kb-muted)] mb-1">
                          默认模型 ID（也可保存后点击「拉取模型」自动填充）
                        </label>
                        <input
                          value={pDefaultModel}
                          onChange={(e) => setPDefaultModel(e.target.value)}
                          placeholder="例如：deepseek-chat / gpt-4o-mini / gemini-2.5-flash"
                          className="w-full rounded-xl bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 py-2 text-sm font-mono"
                        />
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        className="px-4 py-2 text-xs font-medium rounded-xl bg-blue-600 hover:bg-blue-700 text-white"
                      >
                        保存 Provider
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {tab === 'routes' && (
                <div className="space-y-4">
                  <p className="text-xs text-[var(--kb-muted)]">
                    按管线任务分别绑定模型，实现成本与质量的平衡（例如：便宜模型做标签、长上下文模型做摘要、多模态模型识图）。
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
                          className={`rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] p-4 space-y-2.5 ${
                            isReserved ? 'opacity-65' : ''
                          }`}
                        >
                          <div>
                            <div className="text-sm font-medium flex items-center gap-2">
                              <span>{meta.title}</span>
                              {isReserved && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--kb-subtle)] border border-[var(--kb-border)] text-[var(--kb-muted)]">
                                  暂未生效
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-[var(--kb-muted)]">{meta.desc}</div>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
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
                              className="rounded-xl bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 py-2 text-xs disabled:cursor-not-allowed"
                            >
                              <option value="">
                                {route.role === 'vision_model' ? '不启用（仅显式绑定时识图）' : '自动回退 / 未单独指定'}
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
                                placeholder={
                                  modelOptions.length > 0
                                    ? '输入搜索或选择模型 ID'
                                    : '手动输入模型 ID'
                                }
                                className="w-full rounded-xl bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 py-2 text-xs font-mono disabled:opacity-50 disabled:cursor-not-allowed"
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
                      onClick={() => void handleSaveRoutes()}
                      className="px-4 py-2 text-xs font-medium rounded-xl bg-blue-600 hover:bg-blue-700 text-white"
                    >
                      保存模型路由配置
                    </button>
                  </div>
                </div>
              )}

              {tab === 'tags' && (
                <div className="space-y-5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <form
                      onSubmit={handleMergeTags}
                      className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] p-4 space-y-3"
                    >
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--kb-muted)]">
                        合并重复标签
                      </h4>
                      <p className="text-xs text-[var(--kb-muted)]">
                        将源标签下的所有文档迁移至目标标签，并自动建立同义词映射防止后续再次分裂。
                      </p>
                      <select
                        required
                        value={mergeSource}
                        onChange={(e) => setMergeSource(e.target.value)}
                        className="w-full rounded-xl bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 py-2 text-xs"
                      >
                        <option value="">选择被合并的源标签</option>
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
                        placeholder="合并到目标标准标签（如 LLM）"
                        className="w-full rounded-xl bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 py-2 text-xs"
                      />
                      <button
                        type="submit"
                        className="w-full py-2 text-xs font-medium rounded-xl bg-blue-600 hover:bg-blue-700 text-white"
                      >
                        执行合并并同步 Vault
                      </button>
                    </form>

                    <form
                      onSubmit={handleAddAlias}
                      className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] p-4 space-y-3"
                    >
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--kb-muted)]">
                        新增同义词归一化规则
                      </h4>
                      <p className="text-xs text-[var(--kb-muted)]">
                        当模型输出「大语言模型」时，自动规范映射为标准标签「LLM」。
                      </p>
                      <input
                        required
                        value={aliasInput}
                        onChange={(e) => setAliasInput(e.target.value)}
                        placeholder="同义词（如：大语言模型）"
                        className="w-full rounded-xl bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 py-2 text-xs"
                      />
                      <input
                        required
                        value={aliasTarget}
                        onChange={(e) => setAliasTarget(e.target.value)}
                        placeholder="映射到标准标签（如：LLM）"
                        className="w-full rounded-xl bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 py-2 text-xs"
                      />
                      <button
                        type="submit"
                        className="w-full py-2 text-xs font-medium rounded-xl border border-[var(--kb-border)] bg-[var(--kb-panel)] hover:border-blue-500/50"
                      >
                        添加同义词映射
                      </button>
                    </form>
                  </div>

                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--kb-muted)]">
                      现有受控词表 ({tags.length})
                    </h4>
                    <div className="flex flex-wrap gap-2">
                      {tags.map((t) => (
                        <div
                          key={t.id}
                          className="text-xs px-2.5 py-1.5 rounded-lg bg-[var(--kb-bg)] border border-[var(--kb-border)] flex items-center gap-1.5"
                        >
                          <span className="font-medium">#{t.name}</span>
                          <span className="text-[var(--kb-muted)] font-mono">({t.doc_count})</span>
                          {t.aliases.length > 0 && (
                            <span className="text-[11px] text-blue-600 dark:text-blue-400">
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
                  {/* Bearer Token */}
                  <div className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] p-4 space-y-2.5">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--kb-muted)]">
                      <KeyRound className="w-3.5 h-3.5" />
                      公网访问会话鉴权（HttpOnly Cookie）
                    </div>
                    <p className="text-xs text-[var(--kb-muted)]">
                      当服务端配置了环境变量 <code className="font-mono">KB_API_TOKEN</code> 时，输入 Token 将建立安全 HttpOnly 会话，不会在浏览器 localStorage 留存明文密钥。
                    </p>
                    <div className="flex gap-2">
                      <input
                        type="password"
                        value={apiToken}
                        onChange={(e) => setApiToken(e.target.value)}
                        placeholder="输入服务端 KB_API_TOKEN 以重新建立会话"
                        className="flex-1 rounded-xl bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 py-2 text-xs font-mono"
                      />
                      <button
                        onClick={async () => {
                          setError(null);
                          try {
                            const trimmed = apiToken.trim();
                            if (trimmed) {
                              await api.createSession(trimmed);
                              setApiToken('');
                              flash('Token 验证成功，已建立安全 HttpOnly 会话');
                            } else {
                              await api.clearSession();
                              flash('已清除当前浏览器会话');
                            }
                            onUpdated();
                          } catch (err: any) {
                            setError(err?.message || 'Token 验证失败');
                          }
                        }}
                        className="px-3.5 py-2 text-xs font-medium rounded-xl bg-blue-600 hover:bg-blue-700 text-white"
                      >
                        {apiToken.trim() ? '验证并登录' : '退出会话'}
                      </button>
                    </div>
                  </div>

                  {/* Mobile Shortcut & PWA */}
                  <div className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] p-4 space-y-2">
                    <h4 className="text-sm font-medium">手机端无感采集（iOS 快捷指令 / Android PWA）</h4>
                    <ul className="text-xs text-[var(--kb-muted)] space-y-1.5 list-disc pl-4 leading-relaxed">
                      <li>
                        <strong>Android</strong>：在 Chrome 中打开本页面并点击「添加到主屏幕」，即可在知乎/小红书/X 的系统分享菜单中直接分享到 Personal KB。
                      </li>
                      <li>
                        <strong>iOS 快捷指令</strong>：新建快捷指令，开启「在共享表单中显示」，添加操作「获取 URL 内容」，方法选 <code className="font-mono">POST</code>，开启鉴权时添加请求头 <code className="font-mono">Authorization: Bearer &lt;KB_API_TOKEN&gt;</code>，JSON 字段 <code className="font-mono">{`{"input": 快捷指令输入}`}</code>，指向以下端点：
                      </li>
                    </ul>
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 py-2 font-mono text-xs">
                      <span className="truncate">{`${origin}/api/ingest/url`}</span>
                      <button
                        onClick={() => void copyText('ingest', `${origin}/api/ingest/url`)}
                        className="shrink-0 text-blue-600 dark:text-blue-400 flex items-center gap-1"
                      >
                        {copiedKey === 'ingest' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        复制
                      </button>
                    </div>
                  </div>

                  {/* MCP Server */}
                  <div className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] p-4 space-y-2">
                    <h4 className="text-sm font-medium">内置 MCP Server（让 AI 助手检索你的知识库）</h4>
                    <p className="text-xs text-[var(--kb-muted)]">
                      支持 <code className="font-mono">search_knowledge</code>、<code className="font-mono">get_document</code>、<code className="font-mono">list_tags</code>、<code className="font-mono">ingest_url</code>、<code className="font-mono">ingest_text</code>、<code className="font-mono">get_job_status</code>、<code className="font-mono">save_notes</code> 工具，直接配置 Streamable HTTP 端点：
                    </p>
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--kb-panel)] border border-[var(--kb-border)] px-3 py-2 font-mono text-xs">
                      <span className="truncate">{`${origin}/mcp`}</span>
                      <button
                        onClick={() => void copyText('mcp', `${origin}/mcp`)}
                        className="shrink-0 text-blue-600 dark:text-blue-400 flex items-center gap-1"
                      >
                        {copiedKey === 'mcp' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        复制
                      </button>
                    </div>
                  </div>

                  {/* Vault Reindex */}
                  <div className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] p-4 flex items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="text-sm font-medium flex items-center gap-1.5">
                        <Database className="w-4 h-4 text-[var(--kb-muted)]" />
                        从磁盘 Vault 重建 SQLite 索引
                      </div>
                      <p className="text-xs text-[var(--kb-muted)]">
                        若你在 Obsidian 或本地编辑器手动改动了 vault/docs/ 下的 Markdown 文件，可一键重新同步索引。
                      </p>
                    </div>
                    <button
                      onClick={() => void handleReindex()}
                      className="shrink-0 px-3.5 py-2 text-xs font-medium rounded-xl border border-[var(--kb-border)] bg-[var(--kb-panel)] hover:border-blue-500/50"
                    >
                      立即重建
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
