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
const { assertSafePublicUrl, isPrivateOrReservedIp, parseDouyinHtml, parseXiaohongshuHtml } = await import('./fetcher');
const { parseVaultMarkdown, resolveVaultFile } = await import('./vault');
const { parseJsonLoose, resolveModelForRole } = await import('./providers');
const { recoverInterruptedJobs, reindexVaultFromDisk } = await import('./pipeline');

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

    // Reprocess with AI asynchronously via job queue (falls back to heuristic locally when no API key is set)
    const reprocRes = await app.request(`/api/documents/${createdDocId}/reprocess`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(reprocRes.status).toBe(202);
    const reprocJob: any = await reprocRes.json();
    expect(reprocJob.input_type).toBe('reprocess');
    expect(reprocJob.doc_id).toBe(createdDocId);

    const jobsRes = await app.request('/api/jobs');
    const jobsJson: any = await jobsRes.json();
    expect(jobsJson.items.some((j: any) => j.id === reprocJob.id)).toBe(true);

    const doneJob = await waitForJobReady(reprocJob.id);
    expect(doneJob.stage).toBe('READY');
    expect(doneJob.doc_id).toBe(createdDocId);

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

    // 9. Derived session cookie never leaks raw KB_API_TOKEN
    expect(cookiePair).not.toContain(testToken);

    // 10. Cookie-auth mutation without Origin/Referer is blocked (403)
    const noOriginCsrf = await app.request('/api/ingest/text', {
      method: 'POST',
      headers: {
        Cookie: cookiePair,
        Host: 'kb.example.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ content: 'blocked-no-origin' }),
    });
    expect(noOriginCsrf.status).toBe(403);

    // 11. Asset directory dot-segment and subdirectory return 404 instead of EISDIR 500 or SPA 200
    mkdirSync(join(sampleDocDir, 'subdir'), { recursive: true });
    const dotAssetRes = await app.request('/api/assets/doc_auth_test/%2e', {
      headers: { Cookie: cookiePair },
    });
    expect(dotAssetRes.status).toBe(404);
    const subDirAssetRes = await app.request('/api/assets/doc_auth_test/subdir', {
      headers: { Cookie: cookiePair },
    });
    expect(subDirAssetRes.status).toBe(404);
    const unknownApiRes = await app.request('/api/does-not-exist', {
      headers: { Cookie: cookiePair },
    });
    expect(unknownApiRes.status).toBe(404);

    // 12. Brute-force login rate limit returns 429 after repeated failures
    const bruteIp = '203.0.113.99';
    for (let i = 0; i < 10; i += 1) {
      const r = await app.request('/api/auth/session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': bruteIp,
        },
        body: JSON.stringify({ token: 'bad-attempt' }),
      });
      expect(r.status).toBe(401);
    }
    const throttled = await app.request('/api/auth/session', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': bruteIp,
      },
      body: JSON.stringify({ token: 'bad-attempt' }),
    });
    expect(throttled.status).toBe(429);
  });

  test('blocks SSRF targets, invalid clip protocols, vault sibling bypass, and preserves notes on clip force=true', async () => {
    CONFIG.KB_API_TOKEN = '';

    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('10.20.30.40')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);

    await expect(assertSafePublicUrl('http://127.0.0.1:3860/api/stats')).rejects.toThrow();
    await expect(assertSafePublicUrl('http://localhost:3860/')).rejects.toThrow();
    await expect(assertSafePublicUrl('http://169.254.169.254/latest/meta-data/')).rejects.toThrow();
    await expect(assertSafePublicUrl('file:///etc/passwd')).rejects.toThrow();
    await expect(assertSafePublicUrl('javascript:alert(1)')).rejects.toThrow();

    // Sibling path traversal guard in vault.ts
    expect(() => resolveVaultFile('../vault-evil/secret.md')).toThrow();

    // Reject javascript: clip URL
    const badClip = await app.request('/api/ingest/clip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'javascript:alert(1)', text: 'xss' }),
    });
    expect(badClip.status).toBe(400);

    // Clip initial + save notes + force re-clip preserves notes and avoids UNIQUE crash
    const clipUrl = 'https://example.com/clip-force-test';
    const firstClip = await app.request('/api/ingest/clip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: clipUrl, title: 'Clip V1', markdown: '第一版正文内容足够长以供测试。' }),
    });
    expect(firstClip.status).toBe(202);
    const firstDone = await waitForJobReady(((await firstClip.json()) as any).id);
    expect(firstDone.stage).toBe('READY');

    const noteSave = await app.request(`/api/documents/${firstDone.doc_id}/notes`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ personal_notes: '我的强制重剪藏批注' }),
    });
    expect(noteSave.status).toBe(200);

    const secondClip = await app.request('/api/ingest/clip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: clipUrl,
        title: 'Clip V2',
        markdown: '第二版更新后的正文内容足够长以供测试。',
        force: true,
      }),
    });
    expect(secondClip.status).toBe(202);
    const secondDone = await waitForJobReady(((await secondClip.json()) as any).id);
    expect(secondDone.stage).toBe('READY');
    expect(secondDone.doc_id).toBe(firstDone.doc_id);

    const detail: any = await (await app.request(`/api/documents/${firstDone.doc_id}`)).json();
    expect(detail.personal_notes).toBe('我的强制重剪藏批注');

    // Non-numeric limit/offset handled safely
    const badQuery = await app.request('/api/documents?limit=abc&offset=xyz');
    expect(badQuery.status).toBe(200);
  });

  test('syncs FTS5 on PATCH title/body, cleans deleted files on reindex, parses inline tags & think blocks, and guards vision_model fallback', async () => {
    CONFIG.KB_API_TOKEN = '';

    // 1. parseJsonLoose strips <think>{...}</think> blocks cleanly
    const thinkJson = parseJsonLoose('<think>先思考一下 {"draft": 1}</think>\n```json\n{"title":"实测标题","summary":"摘要"}\n```');
    expect(thinkJson.title).toBe('实测标题');

    // 2. parseVaultMarkdown handles Obsidian inline tags: [a, b]
    const inlineParsed = parseVaultMarkdown([
      '---',
      'id: "doc_inline_test"',
      'title: "Inline Tags"',
      'tags: [RAG, "AI 工程", \'LLM\']',
      '---',
      '',
      '## 原文归档',
      '<!-- ORIGINAL_CONTENT_START -->',
      '正文测试',
    ].join('\n'));
    expect(inlineParsed?.tags).toEqual(['RAG', 'AI 工程', 'LLM']);

    // 3. vision_model does not silently fall back to text-only providers
    const provRes = await app.request('/api/providers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'TextOnly',
        type: 'openai-compatible',
        base_url: 'https://api.openai.com/v1',
        default_model: 'gpt-4o-mini',
      }),
    });
    const prov: any = await provRes.json();
    expect(resolveModelForRole('summary_model')?.provider.id).toBe(prov.id);
    expect(resolveModelForRole('vision_model')).toBeNull();
    await app.request(`/api/providers/${prov.id}`, { method: 'DELETE' });

    // 4. PATCH updates title + body_markdown and immediately reflects in FTS5 search
    const createRes = await app.request('/api/ingest/text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '旧标题占位', content: '原始正文内容' }),
    });
    const done = await waitForJobReady(((await createRes.json()) as any).id);
    const patchRes = await app.request(`/api/documents/${done.doc_id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '量子纠错编码新标题',
        body_markdown: '补充一段包含表面码容错阈值的全新正文。',
      }),
    });
    expect(patchRes.status).toBe(200);

    const ftsHit: any = await (
      await app.request(`/api/documents?q=${encodeURIComponent('表面码容错阈值')}`)
    ).json();
    expect(ftsHit.items.some((d: any) => d.id === done.doc_id)).toBe(true);

    // 5. Removing Vault file from disk + reindex removes stale DB record
    const detail: any = await (await app.request(`/api/documents/${done.doc_id}`)).json();
    rmSync(resolveVaultFile(detail.file_path), { force: true });
    const reindexRes = reindexVaultFromDisk();
    expect(reindexRes.removed).toBeGreaterThanOrEqual(1);
    expect((await app.request(`/api/documents/${done.doc_id}`)).status).toBe(404);

    // 6. Startup recovery marks interrupted mid-flight jobs as FAILED
    const stuckId = 'job_stuck_recovery_test';
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO jobs (id, doc_id, input_type, input_preview, input_payload, stage, retry_count, error_stage, error_message, stage_logs, created_at, updated_at)
       VALUES (?, NULL, 'text', 'stuck', '{}', 'FETCHING', 0, NULL, NULL, '[]', ?, ?)`
    ).run(stuckId, now, now);
    const rec = recoverInterruptedJobs();
    expect(rec.markedFailed).toBeGreaterThanOrEqual(1);
    const recoveredJob: any = await (await app.request(`/api/jobs/${stuckId}`)).json();
    expect(recoveredJob.stage).toBe('FAILED');
  });

  test('supports image file upload archiving and extended MCP protocol & tools', async () => {
    CONFIG.KB_API_TOKEN = '';

    // 1. Uploading PNG image embeds asset link instead of decoding binary as UTF-8
    const form = new FormData();
    const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
    form.append('file', new File([fakePng], '架构草图.png', { type: 'image/png' }));
    const upRes = await app.request('/api/ingest/file', { method: 'POST', body: form });
    expect(upRes.status).toBe(202);
    const imgJob = await waitForJobReady(((await upRes.json()) as any).id);
    expect(imgJob.stage).toBe('READY');

    const imgDetail: any = await (await app.request(`/api/documents/${imgJob.doc_id}`)).json();
    expect(imgDetail.body_markdown).toContain('![架构草图](../../assets/');
    expect(imgDetail.assets.some((a: string) => a.includes('架构草图.png'))).toBe(true);

    // 2. GET /mcp returns 405 instead of SPA HTML
    const getMcp = await app.request('/mcp', { method: 'GET' });
    expect(getMcp.status).toBe(405);

    // 3. MCP ping, get_job_status, and save_notes work end-to-end
    const pingRes = await app.request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'ping' }),
    });
    expect(pingRes.status).toBe(200);
    expect(((await pingRes.json()) as any).result).toEqual({});

    const statusRes = await app.request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'get_job_status', arguments: { job_id: imgJob.id } },
      }),
    });
    const statusJson: any = await statusRes.json();
    expect(JSON.parse(statusJson.result.content[0].text).doc_id).toBe(imgJob.doc_id);

    const saveNoteRes = await app.request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: {
          name: 'save_notes',
          arguments: { id: imgJob.doc_id, personal_notes: '由 MCP 助手写入的批注' },
        },
      }),
    });
    const saveNoteJson: any = await saveNoteRes.json();
    expect(saveNoteJson.result.isError).toBeUndefined();
    const afterNote: any = await (await app.request(`/api/documents/${imgJob.doc_id}`)).json();
    expect(afterNote.personal_notes).toBe('由 MCP 助手写入的批注');
  });

  test('parses Xiaohongshu INITIAL_STATE with non-JSON expressions, deletes completed job without deleting doc, and validates preview models endpoint', async () => {
    CONFIG.KB_API_TOKEN = '';

    // 1. parseXiaohongshuHtml extracts note despite `new Set([])` and bare `undefined`
    const xhsHtml = `<html><head><title>测试笔记 - 小红书</title></head><body><script>window.__INITIAL_STATE__={"global":{"seen":new Set([])},"note":{"noteDetailMap":{"6b293c4a0000000025038928":{"note":{"noteId":"6b293c4a0000000025038928","title":"小红书实测标题","desc":"第一行正文\\n包含 undefined 字符串的说明","extra":undefined,"user":{"nickname":"测试作者"},"time":1797864522000,"tagList":[{"name":"效率工具"}],"imageList":[{"infoList":[{"imageScene":"WB_PRV","url":"http://sns-webpic-qc.xhscdn.com/prv.jpg"},{"imageScene":"WB_DFT","url":"http://sns-webpic-qc.xhscdn.com/dft.jpg"}]}]}}}}</script></body></html>`;
    const xhsFinalUrl = 'https://www.xiaohongshu.com/discovery/item/6b293c4a0000000025038928?xsec_token=SECRET123&xsec_source=app_share';
    const parsed = parseXiaohongshuHtml(xhsHtml, xhsFinalUrl);
    expect(parsed).not.toBeNull();
    expect(parsed!.title).toBe('小红书实测标题');
    expect(parsed!.author).toBe('测试作者');
    expect(parsed!.markdown).toContain('包含 undefined 字符串的说明');
    expect(parsed!.markdown).toContain('#效率工具');
    expect(parsed!.extracted_images).toEqual(['https://sns-webpic-qc.xhscdn.com/dft.jpg']);
    expect(parsed!.canonical_url).not.toContain('xsec_token');

    // 2. DELETE /api/jobs/:id removes completed job while keeping document intact
    const createRes = await app.request('/api/ingest/text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '删除队列记录测试', content: '删除任务不应影响文档本身。' }),
    });
    const done = await waitForJobReady(((await createRes.json()) as any).id);
    expect(done.stage).toBe('READY');

    const delRes = await app.request(`/api/jobs/${done.id}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
    expect((await app.request(`/api/jobs/${done.id}`)).status).toBe(404);
    expect((await app.request(`/api/jobs/${done.id}`, { method: 'DELETE' })).status).toBe(404);
    expect((await app.request(`/api/documents/${done.doc_id}`)).status).toBe(200);

    // 3. POST /api/providers/models validates base_url
    const badModelsRes = await app.request('/api/providers/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'openai-compatible', base_url: 'ftp://invalid.example.com' }),
    });
    expect(badModelsRes.status).toBe(400);
  });

  test('extracts lightweight video metadata & cover notice for Xiaohongshu video notes and Douyin links', () => {
    // 1. Xiaohongshu video note
    const xhsVideoHtml = `<html><head><title>视频笔记</title></head><body><script>window.__INITIAL_STATE__={"note":{"noteDetailMap":{"v123":{"note":{"noteId":"v123","type":"video","title":"小红书视频实测","desc":"视频简介内容","user":{"nickname":"视频作者"},"time":1797864522000,"video":{"capa":{"duration":125},"cover":{"urlDefault":"http://sns-webpic-qc.xhscdn.com/cover.jpg"}}}}}}}</script></body></html>`;
    const xhsVideo = parseXiaohongshuHtml(xhsVideoHtml, 'https://www.xiaohongshu.com/explore/v123');
    expect(xhsVideo).not.toBeNull();
    expect(xhsVideo!.title).toBe('小红书视频实测');
    expect(xhsVideo!.markdown).toContain('小红书视频笔记');
    expect(xhsVideo!.markdown).toContain('2:05');
    expect(xhsVideo!.markdown).toContain('暂不支持视频下载、字幕或语音转写');
    expect(xhsVideo!.extracted_images).toEqual(['https://sns-webpic-qc.xhscdn.com/cover.jpg']);

    // 2. Douyin platform detection (including short link)
    expect(detectPlatform('https://v.douyin.com/iRNBxyz/')).toBe('douyin');
    expect(detectPlatform('https://www.douyin.com/video/7400000000000000000')).toBe('douyin');
    expect(detectPlatform('https://www.iesdouyin.com/share/video/7400000000000000000')).toBe('douyin');

    // 3. Douyin RENDER_DATA parsing
    const renderPayload = encodeURIComponent(
      JSON.stringify({
        app: {
          videoDetail: {
            aweme_id: '7400000000000000000',
            desc: '三分钟学会 Bun SQLite 调优',
            author: { nickname: '抖音测试号' },
            create_time: 1797864522,
            video: {
              duration: 95000,
              cover: { url_list: ['http://p3-sign.douyinpic.com/cover.jpg'] },
            },
          },
        },
      })
    );
    const douyinHtml = `<html><head><title>抖音-记录美好生活</title></head><body><script id="RENDER_DATA" type="application/json">${renderPayload}</script></body></html>`;
    const dyParsed = parseDouyinHtml(douyinHtml, 'https://www.douyin.com/video/7400000000000000000');
    expect(dyParsed).not.toBeNull();
    expect(dyParsed!.platform).toBe('douyin');
    expect(dyParsed!.title).toBe('三分钟学会 Bun SQLite 调优');
    expect(dyParsed!.author).toBe('抖音测试号');
    expect(dyParsed!.markdown).toContain('抖音视频');
    expect(dyParsed!.markdown).toContain('1:35');
    expect(dyParsed!.markdown).toContain('暂不支持视频下载、字幕或语音转写');
    expect(dyParsed!.extracted_images).toEqual(['https://p3-sign.douyinpic.com/cover.jpg']);

    // 4. Douyin captcha / generic shell returns null so fetchWebContent emits explicit error
    const dyBlocked = parseDouyinHtml(
      `<html><head><title>验证码中间页</title></head><body>请完成下列验证后继续</body></html>`,
      'https://www.douyin.com/video/1'
    );
    expect(dyBlocked).toBeNull();

    // 5. Douyin OG meta fallback
    const dyMetaHtml = `<html><head><meta property="og:title" content="OG 标题 - 抖音"/><meta property="og:description" content="OG 视频文案"/><meta property="og:image" content="//p3-sign.douyinpic.com/og.jpg"/></head><body></body></html>`;
    const dyMeta = parseDouyinHtml(dyMetaHtml, 'https://www.douyin.com/video/2');
    expect(dyMeta).not.toBeNull();
    expect(dyMeta!.title).toBe('OG 标题');
    expect(dyMeta!.markdown).toContain('OG 视频文案');
    expect(dyMeta!.extracted_images).toEqual(['https://p3-sign.douyinpic.com/og.jpg']);
  });
});
