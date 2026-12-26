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
  WEB_DIST_DIR: resolve(import.meta.dir, '..', '..', 'web', 'dist'),
};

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
