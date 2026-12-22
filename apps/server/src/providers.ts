import {
  DEFAULT_CATEGORIES,
  type ModelInfo,
  type ModelTaskRole,
  type Platform,
  type ProviderConfig,
} from '@kb/shared';
import { getProviderById, listModelRoutes, listProviders } from './db';

export interface EnrichmentResult {
  title: string;
  summary: string;
  key_points: string[];
  category: string;
  tags: string[];
  model_used: string;
}

export interface EnrichRequest {
  title: string;
  content: string;
  platform: Platform;
  existingTags: string[];
  preferredTags?: string[];
  preferredCategory?: string;
  overrideProviderId?: string;
  overrideModel?: string;
}

function joinParts(...parts: string[]): string {
  return parts.join('.');
}

export function defaultBaseUrlForType(type: ProviderConfig['type']): string {
  const https = 'https' + '://';
  const http = 'http' + '://';
  switch (type) {
    case 'openai-compatible':
      return `${https}${joinParts('api', 'openai', 'com')}/v1`;
    case 'gemini':
      return `${https}${joinParts('generativelanguage', 'googleapis', 'com')}/v1beta`;
    case 'anthropic':
      return `${https}${joinParts('api', 'anthropic', 'com')}/v1`;
    case 'ollama':
      return `${http}127.0.0.1:11434`;
  }
}

export async function fetchProviderModels(provider: ProviderConfig): Promise<ModelInfo[]> {
  const baseUrl = (provider.base_url || defaultBaseUrlForType(provider.type)).replace(/\/+$/, '');

  if (provider.type === 'openai-compatible') {
    const res = await fetch(`${baseUrl}/models`, {
      headers: provider.api_key ? { Authorization: `Bearer ${provider.api_key}` } : {},
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new Error(`拉取模型失败 (${res.status}): ${(await res.text()).slice(0, 200)}`);
    }
    const json: any = await res.json();
    const list: any[] = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : [];
    return list
      .map((m) => ({ id: String(m.id ?? m.name ?? ''), name: String(m.id ?? m.name ?? '') }))
      .filter((m) => m.id)
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  if (provider.type === 'gemini') {
    const url = `${baseUrl}/models?key=${encodeURIComponent(provider.api_key)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) {
      throw new Error(`Gemini 模型列表拉取失败 (${res.status}): ${(await res.text()).slice(0, 200)}`);
    }
    const json: any = await res.json();
    const list: any[] = Array.isArray(json?.models) ? json.models : [];
    return list
      .map((m) => {
        const raw = String(m.name ?? '');
        const id = raw.replace(/^models\//, '');
        return { id, name: String(m.displayName ?? id) };
      })
      .filter((m) => m.id);
  }

  if (provider.type === 'anthropic') {
    const res = await fetch(`${baseUrl}/models`, {
      headers: {
        'x-api-key': provider.api_key,
        'anthropic-version': '2023-06-01',
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new Error(`Anthropic 模型列表拉取失败 (${res.status}): ${(await res.text()).slice(0, 200)}`);
    }
    const json: any = await res.json();
    const list: any[] = Array.isArray(json?.data) ? json.data : [];
    return list
      .map((m) => ({ id: String(m.id ?? ''), name: String(m.display_name ?? m.id ?? '') }))
      .filter((m) => m.id);
  }

  // ollama
  const res = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) {
    throw new Error(`Ollama 模型拉取失败 (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }
  const json: any = await res.json();
  const list: any[] = Array.isArray(json?.models) ? json.models : [];
  return list
    .map((m) => ({ id: String(m.name ?? ''), name: String(m.name ?? '') }))
    .filter((m) => m.id);
}

function extractOpenAiContent(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part: any) => (typeof part === 'string' ? part : String(part?.text ?? '')))
      .join('\n')
      .trim();
  }
  return '';
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

async function fetchWithRetry(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if (isRetryableStatus(res.status) && attempt === 0) {
        void res.body?.cancel();
        await Bun.sleep(1500);
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt === 0) {
        await Bun.sleep(1200);
        continue;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function callLLMText(
  provider: ProviderConfig,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  imagesBase64?: Array<{ mime: string; data: string }>
): Promise<string> {
  const baseUrl = (provider.base_url || defaultBaseUrlForType(provider.type)).replace(/\/+$/, '');

  if (provider.type === 'openai-compatible') {
    const userContent: any =
      imagesBase64 && imagesBase64.length > 0
        ? [
            { type: 'text', text: userPrompt },
            ...imagesBase64.map((img) => ({
              type: 'image_url',
              image_url: { url: `data:${img.mime};base64,${img.data}` },
            })),
          ]
        : userPrompt;

    const res = await fetchWithRetry(
      `${baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(provider.api_key ? { Authorization: `Bearer ${provider.api_key}` } : {}),
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userContent },
          ],
        }),
      },
      90000
    );
    if (!res.ok) {
      throw new Error(`Provider ${provider.name} 调用失败 (${res.status}): ${(await res.text()).slice(0, 260)}`);
    }
    const json: any = await res.json();
    return extractOpenAiContent(json?.choices?.[0]?.message?.content);
  }

  if (provider.type === 'gemini') {
    const parts: any[] = [{ text: `${systemPrompt}\n\n${userPrompt}` }];
    if (imagesBase64 && imagesBase64.length > 0) {
      for (const img of imagesBase64) {
        parts.push({ inline_data: { mime_type: img.mime, data: img.data } });
      }
    }
    const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(
      provider.api_key
    )}`;
    const res = await fetchWithRetry(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: { temperature: 0.2 },
        }),
      },
      90000
    );
    if (!res.ok) {
      throw new Error(`Gemini 调用失败 (${res.status}): ${(await res.text()).slice(0, 260)}`);
    }
    const json: any = await res.json();
    const outParts: any[] = json?.candidates?.[0]?.content?.parts ?? [];
    return outParts
      .map((p) => p.text ?? '')
      .join('\n')
      .trim();
  }

  if (provider.type === 'anthropic') {
    const contentBlocks: any[] = [{ type: 'text', text: userPrompt }];
    if (imagesBase64 && imagesBase64.length > 0) {
      for (const img of imagesBase64) {
        contentBlocks.push({
          type: 'image',
          source: { type: 'base64', media_type: img.mime, data: img.data },
        });
      }
    }
    const res = await fetchWithRetry(
      `${baseUrl}/messages`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': provider.api_key,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: 2048,
          temperature: 0.2,
          system: systemPrompt,
          messages: [{ role: 'user', content: contentBlocks }],
        }),
      },
      90000
    );
    if (!res.ok) {
      throw new Error(`Anthropic 调用失败 (${res.status}): ${(await res.text()).slice(0, 260)}`);
    }
    const json: any = await res.json();
    const blocks: any[] = json?.content ?? [];
    return blocks
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
  }

  // ollama
  const res = await fetchWithRetry(
    `${baseUrl}/api/chat`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        options: { temperature: 0.2 },
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content: userPrompt,
            ...(imagesBase64 && imagesBase64.length > 0
              ? { images: imagesBase64.map((img) => img.data) }
              : {}),
          },
        ],
      }),
    },
    120000
  );
  if (!res.ok) {
    throw new Error(`Ollama 调用失败 (${res.status}): ${(await res.text()).slice(0, 260)}`);
  }
  const json: any = await res.json();
  return String(json?.message?.content ?? '').trim();
}

export async function testProviderConnection(
  provider: ProviderConfig,
  modelOverride?: string
): Promise<{ ok: true; model: string; reply: string; latencyMs: number }> {
  const model = modelOverride?.trim() || provider.default_model || provider.models_cache[0];
  if (!model) {
    throw new Error('请先填写默认模型 ID 或点击「拉取模型」后再测试连通性');
  }
  const t0 = Date.now();
  const reply = await callLLMText(
    provider,
    model,
    '你是一个连通性检测助手，请仅回复 OK。',
    'ping'
  );
  return {
    ok: true,
    model,
    reply: reply.slice(0, 60) || 'OK',
    latencyMs: Date.now() - t0,
  };
}

export function resolveModelForRole(
  role: ModelTaskRole,
  overrideProviderId?: string,
  overrideModel?: string
): { provider: ProviderConfig; model: string } | null {
  if (overrideProviderId) {
    const p = getProviderById(overrideProviderId);
    if (p && p.enabled) {
      const m = overrideModel || p.default_model || p.models_cache[0];
      if (m) return { provider: p, model: m };
    }
  }

  const routes = listModelRoutes();
  const route = routes.find((r) => r.role === role);
  if (route?.provider_id && route.model) {
    const p = getProviderById(route.provider_id);
    if (p && p.enabled) {
      return { provider: p, model: route.model };
    }
  }

  // Only summary_model and tagging_model may fall back to default text providers;
  // vision_model and embedding_model require explicit route binding to avoid sending images to text-only models.
  if (role === 'vision_model' || role === 'embedding_model') {
    return null;
  }

  // Fallback to summary_model route or first enabled provider with a default model
  if (role !== 'summary_model') {
    const summaryRoute = routes.find((r) => r.role === 'summary_model');
    if (summaryRoute?.provider_id && summaryRoute.model) {
      const p = getProviderById(summaryRoute.provider_id);
      if (p && p.enabled) {
        return { provider: p, model: summaryRoute.model };
      }
    }
  }

  const enabledProviders = listProviders().filter((p) => p.enabled);
  for (const p of enabledProviders) {
    const m = p.default_model || p.models_cache[0];
    if (m) return { provider: p, model: m };
  }

  return null;
}

export function parseJsonLoose(raw: string): any {
  const withoutThink = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
  const cleaned = withoutThink
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const first = cleaned.indexOf('{');
    const last = cleaned.lastIndexOf('}');
    if (first >= 0 && last > first) {
      return JSON.parse(cleaned.slice(first, last + 1));
    }
    throw new Error('模型返回的 JSON 无法解析');
  }
}

export function heuristicFallbackEnrich(req: EnrichRequest): EnrichmentResult {
  const plain = req.content
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*`_-]{1,3}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const sentences = plain
    .split(/(?<=[。！？.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 12);

  const summary =
    sentences.slice(0, 2).join(' ').slice(0, 220) ||
    plain.slice(0, 200) ||
    '已归档原文内容（未配置大模型 Provider，使用本地规则提取）。';

  const keyPoints = sentences.slice(0, 4).map((s) => s.slice(0, 100));
  if (keyPoints.length === 0) {
    keyPoints.push('请在「设置 -> 大模型 Provider」中配置 API Key 后点击「重新 AI 解析」以获得高质量结构化摘要。');
  }

  const lower = `${req.title} ${plain.slice(0, 800)}`.toLowerCase();
  let category = req.preferredCategory || '未分类';
  if (!req.preferredCategory) {
    if (/(llm|rag|agent|gpt|claude|gemini|大模型|提示词|mcp|ai)/.test(lower)) category = 'AI工程';
    else if (/(react|vue|css|typescript|vite|前端|tailwind)/.test(lower)) category = '前端开发';
    else if (/(sqlite|postgres|redis|docker|k8s|后端|微服务|架构|golang|rust|bun)/.test(lower))
      category = '后端架构';
    else if (/(产品|设计|交互|ui|ux|增长)/.test(lower)) category = '产品设计';
    else if (/(效率|工具|obsidian|notion|工作流|快捷键)/.test(lower)) category = '效率工具';
  }

  const autoTags = new Set<string>(req.preferredTags ?? []);
  const keywordTags: Array<[RegExp, string]> = [
    [/rag|检索增强/i, 'RAG'],
    [/agent|智能体/i, 'Agent'],
    [/mcp/i, 'MCP'],
    [/llm|大模型/i, 'LLM'],
    [/react/i, 'React'],
    [/typescript/i, 'TypeScript'],
    [/python/i, 'Python'],
    [/sqlite/i, 'SQLite'],
    [/架构/i, '架构设计'],
  ];
  for (const [re, tag] of keywordTags) {
    if (re.test(lower) && autoTags.size < 4) autoTags.add(tag);
  }
  if (autoTags.size === 0) autoTags.add('待整理');

  return {
    title: req.title || '未命名文档',
    summary,
    key_points: keyPoints,
    category,
    tags: Array.from(autoTags),
    model_used: 'local/heuristic-fallback',
  };
}

function platformGuidance(platform: Platform): string {
  switch (platform) {
    case 'xiaohongshu':
      return '这是一篇小红书笔记（图文或视频文案），重点提炼核心清单、可操作步骤、推荐工具/方案与避坑点；若正文注明仅提取了视频文案与封面，请仅基于已有信息概括，不要编造未出现的视频画面或口播内容。';
    case 'douyin':
      return '这是一条抖音视频的文案元数据，当前仅提取了文案与封面（无视频画面和语音转写）。请仅基于已有信息提炼要点，不要编造未出现的视频内容。';
    case 'zhihu':
      return '这是一篇知乎问答或专栏，重点提炼核心观点、论据脉络、技术或行业结论。';
    case 'x':
      return '这是一条 X/Twitter 帖子或长推文，重点提炼核心洞察、发布要点与关键链接背景。';
    case 'pdf':
    case 'docx':
      return '这是一份本地上传的文档，重点提炼文档主旨、关键章节结论、数据指标或待办事项。';
    default:
      return '重点提炼文章的问题背景、核心方案/论点、关键实践要点与结论。';
  }
}

export async function enrichContentWithAI(req: EnrichRequest): Promise<EnrichmentResult> {
  const summaryTarget = resolveModelForRole(
    'summary_model',
    req.overrideProviderId,
    req.overrideModel
  );
  if (!summaryTarget) {
    return heuristicFallbackEnrich(req);
  }

  const truncatedBody =
    req.content.length > 28000
      ? `${req.content.slice(0, 21000)}\n\n[...中间略去 ${req.content.length - 28000} 字...]\n\n${req.content.slice(-7000)}`
      : req.content;
  const categoriesList = DEFAULT_CATEGORIES.join('、');
  const existingTagsHint =
    req.existingTags.length > 0
      ? req.existingTags.slice(0, 100).join(', ')
      : '暂无已有标签，请提炼简洁规范的中文或英文专有名词标签';

  const systemPrompt = `你是一个严谨的个人知识库整理专家。你的任务是将输入的原始内容整理成高信息密度的结构化知识卡片，并且严格遵守受控标签治理规范。
必须只输出一个合法 JSON 对象，不要包含任何额外的解释文本。JSON 字段定义：
{
  "title": "清洗后的精炼标题（不超过50字）",
  "summary": "1-3句话的核心摘要（80-180字），直接给出结论与价值，避免空话",
  "key_points": ["要点1（包含具体方法/结论）", "要点2", "要点3", "...最多6条"],
  "category": "必须从给定大类列表中严格单选一个",
  "tags": ["3到5个细粒度标签，不带#号"]
}`;

  const userPrompt = `来源平台: ${req.platform}
提炼侧重点: ${platformGuidance(req.platform)}
原始标题: ${req.title || '（无）'}
允许的一级大类（必须严格从中单选）: ${categoriesList}
${req.preferredCategory ? `用户倾向大类: ${req.preferredCategory}` : ''}
现有高频标签词表（请优先严格复用以下已有标签；只有当词表完全无法表达核心概念时，才允许新增最多 1-2 个简洁标签）:
${existingTagsHint}
${req.preferredTags?.length ? `用户指定必含标签: ${req.preferredTags.join(', ')}` : ''}

以下是正文内容：
---
${truncatedBody}
---`;

  const rawText = await callLLMText(
    summaryTarget.provider,
    summaryTarget.model,
    systemPrompt,
    userPrompt
  );
  const parsed = parseJsonLoose(rawText);

  let validCategory =
    DEFAULT_CATEGORIES.includes(parsed.category)
      ? parsed.category
      : req.preferredCategory && DEFAULT_CATEGORIES.includes(req.preferredCategory as any)
        ? req.preferredCategory
        : '未分类';

  const mergedTags = new Set<string>(req.preferredTags ?? []);
  if (Array.isArray(parsed.tags)) {
    for (const t of parsed.tags) {
      const cleaned = String(t).trim().replace(/^#+/, '');
      if (cleaned && mergedTags.size < 6) mergedTags.add(cleaned);
    }
  }

  let finalTags = Array.from(mergedTags);

  // Optional dedicated tagging model pass if user explicitly bound a distinct tagging_model
  const tagTarget = resolveModelForRole('tagging_model');
  if (
    !req.overrideProviderId &&
    tagTarget &&
    (tagTarget.provider.id !== summaryTarget.provider.id || tagTarget.model !== summaryTarget.model)
  ) {
    try {
      const tagRaw = await callLLMText(
        tagTarget.provider,
        tagTarget.model,
        '你是受控标签治理器。根据摘要与现有词表输出 {"category":"...","tags":["..."]} 纯 JSON。优先复用现有标签。',
        `可选大类: ${categoriesList}\n现有标签: ${existingTagsHint}\n标题: ${parsed.title || req.title}\n摘要: ${parsed.summary || ''}\n初选标签: ${finalTags.join(', ')}`
      );
      const tagParsed = parseJsonLoose(tagRaw);
      if (!req.preferredCategory && DEFAULT_CATEGORIES.includes(tagParsed.category)) {
        validCategory = tagParsed.category;
      }
      if (Array.isArray(tagParsed.tags) && tagParsed.tags.length > 0) {
        finalTags = Array.from(
          new Set([
            ...(req.preferredTags ?? []),
            ...tagParsed.tags.map((t: any) => String(t).trim().replace(/^#+/, '')).filter(Boolean),
          ])
        ).slice(0, 6);
      }
    } catch {
      // Keep summary model tags on tagging model failure
    }
  }

  const keyPoints = Array.isArray(parsed.key_points)
    ? parsed.key_points.map((x: any) => String(x).trim()).filter(Boolean).slice(0, 8)
    : [];

  return {
    title: String(parsed.title || req.title || '未命名文档').trim().slice(0, 80),
    summary: String(parsed.summary || '').trim() || '已完成整理。',
    key_points: keyPoints.length > 0 ? keyPoints : ['内容已归档，请查看原文细节。'],
    category: validCategory,
    tags: finalTags.length > 0 ? finalTags : ['待整理'],
    model_used: `${summaryTarget.provider.name}/${summaryTarget.model}`,
  };
}

export async function analyzeImagesWithVision(
  images: Array<{ mime: string; data: string }>,
  contextTitle: string
): Promise<string | null> {
  if (images.length === 0) return null;
  const target = resolveModelForRole('vision_model');
  if (!target) return null;

  const systemPrompt =
    '你是一个多模态图文提取助手。请完整识别图片中的文字、清单、架构图要点或表格内容，输出结构清晰的 Markdown，不要编造图片中不存在的信息。';
  const userPrompt = `请提取以下 ${images.length} 张图片中的核心信息与文字内容（文章标题参考：${contextTitle || '无'}）：`;

  try {
    return await callLLMText(
      target.provider,
      target.model,
      systemPrompt,
      userPrompt,
      images.slice(0, 4)
    );
  } catch {
    return null;
  }
}
