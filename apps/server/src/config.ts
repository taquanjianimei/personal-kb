import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const projectRoot = resolve(import.meta.dir, '..', '..', '..');

export const CONFIG = {
  PORT: Number(process.env.PORT ?? '3860'),
  HOST: process.env.HOST ?? '127.0.0.1',
  KB_ROOT: resolve(process.env.KB_ROOT ?? projectRoot),
  KB_API_TOKEN: (process.env.KB_API_TOKEN ?? '').trim(),
  MAX_UPLOAD_BYTES: Math.max(
    1024 * 1024,
    Number(process.env.KB_MAX_UPLOAD_BYTES ?? String(50 * 1024 * 1024)) || 50 * 1024 * 1024
  ),
  MEDIA_PARSER_URL: (process.env.MEDIA_PARSER_URL ?? '').trim().replace(/\/+$/, ''),
  MEDIA_PARSER_TIMEOUT_MS: Math.max(
    10_000,
    Number(process.env.MEDIA_PARSER_TIMEOUT_MS ?? '180000') || 180_000
  ),
  MEDIA_PARSER_TOKEN: (process.env.MEDIA_PARSER_TOKEN ?? '').trim(),
  KB_PUBLIC_URL: (process.env.KB_PUBLIC_URL ?? '').trim().replace(/\/+$/, ''),
  WECOM_CORP_ID: (process.env.WECOM_CORP_ID ?? '').trim(),
  WECOM_AGENT_ID: Number(process.env.WECOM_AGENT_ID ?? '0') || 0,
  WECOM_SECRET: (process.env.WECOM_SECRET ?? '').trim(),
  WECOM_TOKEN: (process.env.WECOM_TOKEN ?? '').trim(),
  WECOM_ENCODING_AES_KEY: (process.env.WECOM_ENCODING_AES_KEY ?? '').trim(),
  WECOM_ALLOWED_USERS: (process.env.WECOM_ALLOWED_USERS ?? '')
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean),
  WECOM_API_BASE_URL: (process.env.WECOM_API_BASE_URL ?? 'https://qyapi.weixin.qq.com')
    .trim()
    .replace(/\/+$/, ''),
  WEB_DIST_DIR: resolve(import.meta.dir, '..', '..', 'web', 'dist'),
};

export function isWecomConfigured(): boolean {
  return Boolean(
    CONFIG.WECOM_CORP_ID &&
      CONFIG.WECOM_AGENT_ID > 0 &&
      CONFIG.WECOM_SECRET &&
      CONFIG.WECOM_TOKEN &&
      CONFIG.WECOM_ENCODING_AES_KEY
  );
}

export const PATHS = {
  VAULT_DIR: resolve(CONFIG.KB_ROOT, 'vault'),
  VAULT_DOCS_DIR: resolve(CONFIG.KB_ROOT, 'vault', 'docs'),
  VAULT_ASSETS_DIR: resolve(CONFIG.KB_ROOT, 'vault', 'assets'),
  DATA_DIR: resolve(CONFIG.KB_ROOT, 'data'),
  TMP_UPLOADS_DIR: resolve(CONFIG.KB_ROOT, 'data', 'uploads'),
  DB_PATH: resolve(CONFIG.KB_ROOT, 'data', 'kb.sqlite'),
};

export function ensureRuntimeDirs() {
  mkdirSync(PATHS.VAULT_DOCS_DIR, { recursive: true });
  mkdirSync(PATHS.VAULT_ASSETS_DIR, { recursive: true });
  mkdirSync(PATHS.DATA_DIR, { recursive: true });
  mkdirSync(PATHS.TMP_UPLOADS_DIR, { recursive: true });
}
