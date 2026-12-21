import { extname, basename } from 'node:path';
import mammoth from 'mammoth';
import { extractText, getDocumentProxy } from 'unpdf';
import { detectPlatform, type Platform } from '@kb/shared';
import { createTurndown, htmlToArticle } from './fetcher';

export interface ParsedFileContent {
  title: string;
  platform: Platform;
  markdown: string;
  imageForVision?: { mime: string; data: string };
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

export async function parseUploadedFile(
  filename: string,
  buffer: Uint8Array,
  savedAssetRelPath?: string
): Promise<ParsedFileContent> {
  const ext = extname(filename).toLowerCase();
  const baseTitle = basename(filename, ext).replace(/[_-]+/g, ' ').trim() || filename;
  const platform = detectPlatform(null, filename);

  if (IMAGE_MIME_BY_EXT[ext]) {
    const mime = IMAGE_MIME_BY_EXT[ext]!;
    const imgLine = savedAssetRelPath
      ? `![${baseTitle}](${savedAssetRelPath})`
      : `已归档图片文件：${filename}`;
    return {
      title: baseTitle,
      platform: 'manual',
      markdown: imgLine,
      imageForVision:
        buffer.byteLength > 0 && buffer.byteLength <= 6 * 1024 * 1024
          ? { mime, data: Buffer.from(buffer).toString('base64') }
          : undefined,
    };
  }

  if (ext === '.md' || ext === '.markdown' || ext === '.txt' || ext === '.csv' || ext === '.json') {
    const text = new TextDecoder('utf-8').decode(buffer).trim();
    const headingMatch = text.match(/^#\s+(.+)$/m);
    return {
      title: headingMatch ? headingMatch[1].trim() : baseTitle,
      platform: ext === '.md' || ext === '.markdown' ? 'markdown' : 'manual',
      markdown: text,
    };
  }

  if (ext === '.html' || ext === '.htm') {
    const html = new TextDecoder('utf-8').decode(buffer);
    const article = htmlToArticle(html, 'file:///' + encodeURIComponent(filename), baseTitle);
    return {
      title: article.title || baseTitle,
      platform: 'blog',
      markdown: article.markdown,
    };
  }

  if (ext === '.docx') {
    const result = await mammoth.convertToHtml({ buffer: Buffer.from(buffer) });
    const td = createTurndown();
    const markdown = td.turndown(result.value || '').trim();
    return {
      title: baseTitle,
      platform: 'docx',
      markdown: markdown || '（DOCX 文档未能提取到正文文本）',
    };
  }

  if (ext === '.pdf') {
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    const { text } = await extractText(pdf, { mergePages: false });
    const pages = Array.isArray(text) ? text : [String(text ?? '')];
    const formatted = pages
      .map((page, i) => `### 第 ${i + 1} 页\n\n${page.trim()}`)
      .filter((s) => s.length > 15)
      .join('\n\n---\n\n');
    return {
      title: baseTitle,
      platform: 'pdf',
      markdown: formatted || '（该 PDF 可能为纯扫描图片版，暂未提取到可选中文本）',
    };
  }

  // Fallback as UTF-8 text
  const fallbackText = new TextDecoder('utf-8', { fatal: false }).decode(buffer).trim();
  return {
    title: baseTitle,
    platform,
    markdown: fallbackText || `已归档原始文件：${filename}`,
  };
}
