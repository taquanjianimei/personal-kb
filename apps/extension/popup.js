const DEFAULT_SERVER = 'http' + '://127.0.0.1:3860';

const serverUrlEl = document.getElementById('serverUrl');
const apiTokenEl = document.getElementById('apiToken');
const tagsEl = document.getElementById('tags');
const categoryEl = document.getElementById('category');
const pagePreviewEl = document.getElementById('pagePreview');
const statusBoxEl = document.getElementById('statusBox');
const clipBtn = document.getElementById('clipBtn');
const saveCfgBtn = document.getElementById('saveCfgBtn');

function showStatus(text, isError = false) {
  statusBoxEl.textContent = text;
  statusBoxEl.className = 'status ' + (isError ? 'err' : 'ok');
}

function normalizeServerBase(raw) {
  let v = (raw || '').trim();
  if (!v) return DEFAULT_SERVER;
  if (!/^https?:\/\//i.test(v)) {
    v = ('http' + '://') + v;
  }
  return v.replace(/\/+$/, '');
}

async function init() {
  const stored = await chrome.storage.local.get(['kb_server_url', 'kb_api_token']);
  serverUrlEl.value = stored.kb_server_url || DEFAULT_SERVER;
  apiTokenEl.value = stored.kb_api_token || '';

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab) {
    pagePreviewEl.textContent = tab.title || tab.url || '未知页面';
  }
}

saveCfgBtn.addEventListener('click', async () => {
  const url = normalizeServerBase(serverUrlEl.value);
  serverUrlEl.value = url;
  await chrome.storage.local.set({
    kb_server_url: url,
    kb_api_token: apiTokenEl.value.trim(),
  });
  showStatus('配置已保存到本地扩展存储');
});

function extractPageInTab() {
  const url = window.location.href;
  const host = window.location.hostname.toLowerCase();

  // Platform-aware main container selectors for cleaner extraction
  const selectorCandidates = [
    // WeChat MP
    '#js_content',
    // Zhihu answer / article
    '.Post-RichTextContainer',
    '.RichContent-inner',
    // Xiaohongshu note detail
    '#noteContainer',
    '.note-content',
    // X / Twitter primary article
    'article[data-testid="tweet"]',
    // Generic semantic containers
    'article',
    'main',
    '.markdown-body',
  ];

  let rootEl = null;
  for (const sel of selectorCandidates) {
    const el = document.querySelector(sel);
    if (el && (el.innerText || '').trim().length > 40) {
      rootEl = el;
      break;
    }
  }
  if (!rootEl) rootEl = document.body;

  // Collect high-res image URLs (handling lazy attributes + Xiaohongshu sliders)
  const imgSet = new Set();
  const collectImgs = (container) => {
    if (!container) return;
    container.querySelectorAll('img').forEach((img) => {
      const src =
        img.getAttribute('data-original') ||
        img.getAttribute('data-actualsrc') ||
        img.getAttribute('data-src') ||
        img.currentSrc ||
        img.getAttribute('src') ||
        '';
      if (src && /^https?:\/\//i.test(src) && (img.naturalWidth === 0 || img.naturalWidth > 120)) {
        imgSet.add(src);
      }
    });
  };
  collectImgs(rootEl);

  // Also grab gallery images on image-first platforms
  if (host.includes('xiaohongshu')) {
    collectImgs(document.querySelector('.media-container') || document.body);
  }

  const title =
    document.querySelector('meta[property="og:title"]')?.getAttribute('content') ||
    document.querySelector('h1')?.textContent?.trim() ||
    document.title;

  const author =
    document.querySelector('meta[name="author"]')?.getAttribute('content') ||
    document.querySelector('#js_name')?.textContent?.trim() ||
    document.querySelector('.AuthorInfo-name')?.textContent?.trim() ||
    document.querySelector('.username')?.textContent?.trim() ||
    null;

  return {
    url,
    title: (title || '').trim(),
    author,
    html: rootEl ? rootEl.innerHTML : '',
    text: rootEl ? rootEl.innerText : document.body.innerText,
    images: Array.from(imgSet).slice(0, 20),
  };
}

clipBtn.addEventListener('click', async () => {
  clipBtn.disabled = true;
  showStatus('正在提取当前页面已登录 DOM 与图片...');

  try {
    const serverBase = normalizeServerBase(serverUrlEl.value);
    const token = apiTokenEl.value.trim();
    await chrome.storage.local.set({ kb_server_url: serverBase, kb_api_token: token });

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('未能获取当前标签页');

    const [{ result: extracted }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractPageInTab,
    });

    if (!extracted?.url) throw new Error('页面内容提取失败');

    const tags = tagsEl.value
      .split(/[,，\s]+/)
      .map((s) => s.trim().replace(/^#+/, ''))
      .filter(Boolean);

    const headers = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(`${serverBase}/api/ingest/clip`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...extracted,
        tags: tags.length ? tags : undefined,
        category: categoryEl.value || undefined,
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error || `HTTP ${res.status}`);
    }

    showStatus(`剪藏已入队（任务 ${data.id}），后台正在本地化图片并调用 AI 整理摘要与标签。`);
  } catch (err) {
    showStatus(`剪藏失败：${err.message || err}`, true);
  } finally {
    clipBtn.disabled = false;
  }
});

init();
