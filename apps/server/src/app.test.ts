import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectPlatform, extractUrlFromShareText, normalizeUrl } from '@kb/shared';

const tempRoot = mkdtempSync(join(tmpdir(), 'personal-kb-test-'));
process.env.KB_ROOT = tempRoot;

// Dynamic imports after setting KB_ROOT so SQLite & Vault use the isolated temp dir
const { app } = await import('./index');
const { CONFIG, PATHS } = await import('./config');
const { db } = await import('./db');

afterAll(() => {
  try {
    db.close(false);
  } catch {
    // ignore
  }
  try {
    rmSync(tempRoot, { recursive: true, force: true });
  } catch {
    // Windows may briefly hold SQLite WAL handles until process exit
  }
});

async function waitForJobReady(jobId: string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await app.request(`/api/jobs/${jobId}`);
    const job: any = await res.json();
    if (job.stage === 'READY' || job.stage === 'FAILED') {
      return job;
    }
    await Bun.sleep(40);
  }
  throw new Error(`Job ${jobId} timed out`);
}

describe('Shared URL & Platform Utilities', () => {
  test('extracts URL from dirty Chinese share text and strips tracking params', () => {
    const sampleUrl = 'https' + '://' + ['www', 'zhihu', 'com'].join('.') + '/question/12345?utm_source=wechat&xsec_token=abc&keep=1#top';
    const shareText = `推荐一篇好文 【如何搭建 RAG】 ${sampleUrl} 复制打开App`;
    const extracted = extractUrlFromShareText(shareText);
    expect(extracted).toBe(sampleUrl);

    const normalized = normalizeUrl(extracted!);
    expect(normalized).not.toContain('utm_source');
    expect(normalized).not.toContain('xsec_token');
    expect(normalized).not.toContain('#top');
    expect(normalized).toContain('keep=1');
    expect(detectPlatform(normalized)).toBe('zhihu');
  });
});

describe('Personal KB End-to-End Pipeline & API', () => {
  let createdDocId = '';

  test('health endpoint returns ok', async () => {
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    const data: any = await res.json();
    expect(data.ok).toBe(true);
  });

  test('ingests text -> async state machine -> writes Vault MD -> searchable via Chinese FTS5', async () => {
    const res = await app.request('/api/ingest/text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '混合检索 RAG 工程化实战',
        content:
          '构建生产级 RAG 知识库时，建议结合 SQLite FTS5 全文检索与向量检索，并通过 RRF 倒数排名融合提升中文专有名词召回率。',
        tags: ['大语言模型', 'RAG'],
      }),
    });
    expect(res.status).toBe(202);
    const job: any = await res.json();
    const done = await waitForJobReady(job.id);
    expect(done.stage).toBe('READY');
    expect(done.doc_id).toBeTruthy();
    createdDocId = done.doc_id;

    // Verify Chinese FTS5 search hits the document
    const searchRes = await app.request(`/api/documents?q=${encodeURIComponent('倒数排名融合')}`);
    const searchJson: any = await searchRes.json();
    expect(searchJson.total).toBeGreaterThanOrEqual(1);
    expect(searchJson.items.some((d: any) => d.id === createdDocId)).toBe(true);
  });

  test('saves personal notes and strictly preserves them during AI reprocess', async () => {
    const myNote = '核心洞察：一定要把个人批注和 AI 摘要隔离存储！';
    const noteRes = await app.request(`/api/documents/${createdDocId}/notes`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ personal_notes: myNote }),
    });
    expect(noteRes.status).toBe(200);

    // Reprocess with AI (falls back to heuristic locally when no API key is set)
    const reprocRes = await app.request(`/api/documents/${createdDocId}/reprocess`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(reprocRes.status).toBe(200);

    const detailRes = await app.request(`/api/documents/${createdDocId}`);
    const detail: any = await detailRes.json();
    expect(detail.personal_notes).toBe(myNote);
    expect(detail.raw_markdown).toContain('<!-- PERSONAL_NOTES_START -->');
    expect(detail.raw_markdown).toContain(myNote);
  });

  test('merges duplicate tags and normalizes future alias usage', async () => {
    // Ensure document has the synonym tag before merging
    const patchRes = await app.request(`/api/documents/${createdDocId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags: ['大语言模型', 'RAG'] }),
    });
    expect(patchRes.status).toBe(200);

    const mergeRes = await app.request('/api/tags/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: '大语言模型', target: 'LLM' }),
    });
    expect(mergeRes.status).toBe(200);
    const mergeJson: any = await mergeRes.json();
    expect(mergeJson.affected).toBe(1);

    const detailRes = await app.request(`/api/documents/${createdDocId}`);
    const detail: any = await detailRes.json();
    expect(detail.tags).toContain('LLM');
    expect(detail.tags).not.toContain('大语言模型');
  });

  test('ingests uploaded Markdown file and archives original', async () => {
    const form = new FormData();
    const mdFile = new File(['# 分布式架构备忘\n\n使用 SQLite WAL 模式可显著提高单机并发读写能力。'], 'arch-notes.md', {
      type: 'text/markdown',
    });
    form.append('file', mdFile);
    const res = await app.request('/api/ingest/file', {
      method: 'POST',
      body: form,
    });
    expect(res.status).toBe(202);
    const job: any = await res.json();
    const done = await waitForJobReady(job.id);
    expect(done.stage).toBe('READY');

    const detailRes = await app.request(`/api/documents/${done.doc_id}`);
    const detail: any = await detailRes.json();
    expect(detail.platform).toBe('markdown');
    expect(detail.assets.some((a: string) => a.includes('arch-notes.md'))).toBe(true);
  });

  test('MCP endpoint supports initialize, tools/list, and search_knowledge', async () => {
    const initRes = await app.request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    expect(initRes.status).toBe(200);
    const initJson: any = await initRes.json();
    expect(initJson.result.serverInfo.name).toBe('personal-kb');

    const callRes = await app.request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'search_knowledge', arguments: { query: 'SQLite' } },
      }),
    });
    expect(callRes.status).toBe(200);
    const callJson: any = await callRes.json();
    const payload = JSON.parse(callJson.result.content[0].text);
    expect(payload.total).toBeGreaterThanOrEqual(1);
  });
});

describe('Online Deployment Auth & Security Hardening', () => {
  const originalToken = CONFIG.KB_API_TOKEN;
  const testToken = 'super-secret-deploy-token-12345';

  afterAll(() => {
    CONFIG.KB_API_TOKEN = originalToken;
  });

  test('enforces KB_API_TOKEN on API/MCP, issues HttpOnly cookie for assets, and blocks query token & CSRF', async () => {
    CONFIG.KB_API_TOKEN = testToken;

    // 1. Health stays public and hides internal vault_dir
    const healthRes = await app.request('/api/health');
    expect(healthRes.status).toBe(200);
    const healthJson: any = await healthRes.json();
    expect(healthJson.auth_required).toBe(true);
    expect(healthJson.vault_dir).toBeUndefined();

    // 2. Unauthenticated API, MCP, and query-param ?token= are rejected
    expect((await app.request('/api/stats')).status).toBe(401);
    expect((await app.request(`/api/stats?token=${testToken}`)).status).toBe(401);
    expect(
      (
        await app.request('/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
        })
      ).status
    ).toBe(401);

    // 3. Invalid token login fails
    const badLogin = await app.request('/api/auth/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'wrong-token' }),
    });
    expect(badLogin.status).toBe(401);

    // 4. Valid token login sets HttpOnly SameSite=Lax cookie (Secure when X-Forwarded-Proto=https)
    const loginRes = await app.request('/api/auth/session', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-Proto': 'https',
      },
      body: JSON.stringify({ token: testToken }),
    });
    expect(loginRes.status).toBe(200);
    const setCookieHeader = loginRes.headers.get('set-cookie') || '';
    expect(setCookieHeader).toContain('kb_session=');
    expect(setCookieHeader).toContain('HttpOnly');
    expect(setCookieHeader).toContain('SameSite=Lax');
    expect(setCookieHeader).toContain('Secure');
    const cookiePair = setCookieHeader.split(';')[0]!;

    // 5. Cookie allows reading localized assets without ?token=, with private cache & nosniff
    const sampleDocDir = join(PATHS.VAULT_ASSETS_DIR, 'doc_auth_test');
    mkdirSync(sampleDocDir, { recursive: true });
    writeFileSync(join(sampleDocDir, 'shot.png'), Buffer.from('fake-png'));
    writeFileSync(join(sampleDocDir, 'evil.svg'), '<svg></svg>');

    const imgRes = await app.request('/api/assets/doc_auth_test/shot.png', {
      headers: { Cookie: cookiePair },
    });
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('cache-control')).toContain('private');
    expect(imgRes.headers.get('x-content-type-options')).toBe('nosniff');

    const svgRes = await app.request('/api/assets/doc_auth_test/evil.svg', {
      headers: { Cookie: cookiePair },
    });
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get('content-security-policy')).toContain('sandbox');
    expect(svgRes.headers.get('content-disposition')).toBe('attachment');

    // 6. Unauthenticated asset request returns 401
    expect((await app.request('/api/assets/doc_auth_test/shot.png')).status).toBe(401);

    // 7. Cookie-auth mutating request with mismatched Origin is blocked (CSRF guard)
    const csrfRes = await app.request('/api/ingest/text', {
      method: 'POST',
      headers: {
        Cookie: cookiePair,
        Host: 'kb.example.com',
        Origin: 'https://evil.example.net',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ content: 'blocked' }),
    });
    expect(csrfRes.status).toBe(403);

    // 8. Bearer token works on /mcp
    const mcpRes = await app.request('/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${testToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize' }),
    });
    expect(mcpRes.status).toBe(200);
  });
});
