import type { Context } from 'hono';
import { getDocumentById, listDocuments, listTags } from './db';
import { enqueueTextJob, enqueueUrlJob } from './pipeline';
import { readVaultDocument } from './vault';

const MCP_TOOLS = [
  {
    name: 'search_knowledge',
    description: '在个人知识库中按关键词、标签、分类或平台检索文档，返回标题、摘要与文档 ID。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索关键词（支持中文分词）' },
        tag: { type: 'string', description: '按指定标签过滤' },
        category: { type: 'string', description: '按大类过滤' },
        platform: { type: 'string', description: '按来源平台过滤（blog/zhihu/x/xiaohongshu/pdf等）' },
        limit: { type: 'number', description: '返回数量上限（默认 10）' },
      },
    },
  },
  {
    name: 'get_document',
    description: '读取指定文档 ID 的完整结构化 Markdown 内容（含摘要、个人批注与原文归档）。',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: '文档 ID，例如 doc_xxx' },
      },
    },
  },
  {
    name: 'list_tags',
    description: '列出知识库内所有标签、文档计数以及同义词映射。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'ingest_url',
    description: '提交一个网页链接或平台分享文案进入知识库异步解析管线。',
    inputSchema: {
      type: 'object',
      required: ['input'],
      properties: {
        input: { type: 'string', description: 'URL 或带文案的分享链接' },
        tags: { type: 'array', items: { type: 'string' }, description: '可选必含标签' },
        category: { type: 'string', description: '可选大类' },
      },
    },
  },
  {
    name: 'ingest_text',
    description: '提交一段纯文本或 Markdown 笔记存入知识库并自动摘要与打标。',
    inputSchema: {
      type: 'object',
      required: ['content'],
      properties: {
        title: { type: 'string', description: '可选标题' },
        content: { type: 'string', description: '正文内容' },
        tags: { type: 'array', items: { type: 'string' } },
      },
    },
  },
];

export async function handleMcpRequest(c: Context) {
  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
  }

  const id = body?.id ?? null;
  const method = String(body?.method ?? '');
  const params = body?.params ?? {};

  if (method === 'initialize') {
    return c.json({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'personal-kb', version: '0.1.0' },
      },
    });
  }

  if (method === 'notifications/initialized') {
    return c.body(null, 204);
  }

  if (method === 'tools/list') {
    return c.json({
      jsonrpc: '2.0',
      id,
      result: { tools: MCP_TOOLS },
    });
  }

  if (method === 'tools/call') {
    const toolName = String(params?.name ?? '');
    const args = params?.arguments ?? {};
    try {
      let textResult = '';
      if (toolName === 'search_knowledge') {
        const res = listDocuments({
          q: args.query,
          tag: args.tag,
          category: args.category,
          platform: args.platform,
          limit: Number(args.limit ?? 10),
        });
        textResult = JSON.stringify(res, null, 2);
      } else if (toolName === 'get_document') {
        const doc = getDocumentById(String(args.id ?? ''));
        if (!doc) throw new Error('未找到文档');
        const vault = readVaultDocument(doc.file_path);
        textResult = vault?.raw ?? JSON.stringify(doc, null, 2);
      } else if (toolName === 'list_tags') {
        textResult = JSON.stringify(listTags(), null, 2);
      } else if (toolName === 'ingest_url') {
        const job = enqueueUrlJob({
          input: String(args.input ?? ''),
          tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
          category: args.category ? String(args.category) : undefined,
        });
        textResult = JSON.stringify(job, null, 2);
      } else if (toolName === 'ingest_text') {
        const job = enqueueTextJob({
          title: args.title ? String(args.title) : undefined,
          content: String(args.content ?? ''),
          tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
        });
        textResult = JSON.stringify(job, null, 2);
      } else {
        return c.json({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Unknown tool: ${toolName}` },
        });
      }

      return c.json({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: textResult }],
        },
      });
    } catch (err: any) {
      return c.json({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: String(err?.message ?? err) }],
        },
      });
    }
  }

  return c.json({
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  });
}
