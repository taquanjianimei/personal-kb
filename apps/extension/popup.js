const DEFAULT_SERVER = 'http' + '://127.0.0.1:3860';

const serverUrlEl = document.getElementById('serverUrl');
const apiTokenEl = document.getElementById('apiToken');
const tagsEl = document.getElementById('tags');
const categoryEl = document.getElementById('category');
const selectionOnlyEl = document.getElementById('selectionOnly');
const forceUpdateEl = document.getElementById('forceUpdate');
const pagePreviewEl = document.getElementById('pagePreview');
const statusBoxEl = document.getElementById('statusBox');
const clipBtn = document.getElementById('clipBtn');
const saveCfgBtn = document.getElementById('saveCfgBtn');

function showStatus(text, isError = false) {
  statusBoxEl.textContent = text;
  statusBoxEl.className = 'status ' + (isError ? 'err' : 'ok');
}

function isLocalHostInput(hostPort) {
  const host = hostPort.split('/')[0].replace(/^\[|\]$/g, '').split(':')[0].toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.startsWith('192.168.') ||
    host.startsWith('10.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host.endsWith('.local')
  );
}

function normalizeServerBase(raw) {
  let v = (raw || '').trim();
  if (!v) return DEFAULT_SERVER;
  if (!/^https?:\/\//i.test(v)) {
    v = (isLocalHostInput(v) ? 'http://' : 'https://') + v;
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

function extractPageInTab(preferSelection) {
  const url = window.location.href;
  const host = window.location.hostname.toLowerCase();

  const imgSet = new Set();
  const addImgUrl = (src, minWidthOk = true) => {
    if (src && /^https?:\/\//i.test(src) && minWidthOk) {
      imgSet.add(src);
    }
  };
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
      addImgUrl(src, img.naturalWidth === 0 || img.naturalWidth > 120);
    });
    // Also check background-image slides (common on Xiaohongshu galleries)
    container.querySelectorAll('[style*="background-image"]').forEach((el) => {
      const style = el.getAttribute('style') || '';
      const m = style.match(/url\(["']?(https?:\/\/[^"')]+)["']?\)/i);
      if (m) addImgUrl(m[1], true);
    });
  };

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

  // 1. Optional selection-first clipping
  if (preferSelection) {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && sel.toString().trim().length > 20) {
      const wrapper = document.createElement('div');
      for (let i = 0; i < sel.rangeCount; i += 1) {
        wrapper.appendChild(sel.getRangeAt(i).cloneContents());
      }
      collectImgs(wrapper);
      return {
        url,
        title: (title || '').trim(),
        author,
        html: wrapper.innerHTML.slice(0, 500000),
        text: sel.toString().trim(),
        images: Array.from(imgSet).slice(0, 20),
      };
    }
  }

  // 2. X / Twitter thread extraction (gather consecutive tweets on the page)
  if (host === 'x.com' || host.endsWith('.x.com') || host.includes('twitter.com')) {
    const tweets = Array.from(document.querySelectorAll('article[data-testid="tweet"]'));
    if (tweets.length > 0) {
      const handleMatch = window.location.pathname.match(/^\/([^/]+)\/status\//);
      const primaryHandle = handleMatch ? handleMatch[1].toLowerCase() : null;
      const parts = [];
      const texts = [];
      for (const tw of tweets.slice(0, 12)) {
        if (primaryHandle) {
          const authorLink = tw.querySelector('a[href^="/"]')?.getAttribute('href')?.toLowerCase() || '';
          if (authorLink && !authorLink.startsWith(`/${primaryHandle}`)) continue;
        }
        collectImgs(tw);
        parts.push(`<article>${tw.innerHTML}</article>`);
        texts.push((tw.innerText || '').trim());
      }
      if (parts.length > 0) {
        return {
          url,
          title: (title || '').trim(),
          author: author || (primaryHandle ? `@${primaryHandle}` : null),
          html: parts.join('<hr/>').slice(0, 500000),
          text: texts.join('\n\n---\n\n'),
          images: Array.from(imgSet).slice(0, 20),
        };
      }
    }
  }

  // 3. Platform-aware main container selectors for cleaner extraction
  const selectorCandidates = [
    '#js_content',
    '.Post-RichTextContainer',
    '.QuestionAnswer-content .RichContent-inner',
    '.RichContent-inner',
    '#noteContainer',
    '.note-content',
    'article[data-testid="tweet"]',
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

  collectImgs(rootEl);

  if (host.includes('xiaohongshu')) {
    collectImgs(document.querySelector('.media-container') || document.body);
  }

  return {
    url,
    title: (title || '').trim(),
    author,
    html: (rootEl ? rootEl.innerHTML : '').slice(0, 800000),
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
      args: [Boolean(selectionOnlyEl?.checked)],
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
        force: Boolean(forceUpdateEl?.checked),
      }),
    });

    const rawText = await res.text();
    let data = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      throw new Error(data?.error || `HTTP ${res.status} ${res.statusText || ''}`.trim());
    }

    showStatus(`剪藏已入队（任务 ${data?.id || ''}），后台正在本地化图片并调用 AI 整理摘要与标签。`);
  } catch (err) {
    showStatus(`剪藏失败：${err.message || err}`, true);
  } finally {
    clipBtn.disabled = false;
  }
});

init();
