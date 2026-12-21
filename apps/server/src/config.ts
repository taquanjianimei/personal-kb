import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const projectRoot = resolve(import.meta.dir, '..', '..', '..');

export const CONFIG = {
  PORT: Number(process.env.PORT ?? '3860'),
  HOST: process.env.HOST ?? '127.0.0.1',
  KB_ROOT: resolve(process.env.KB_ROOT ?? projectRoot),
  KB_API_TOKEN: (process.env.KB_API_TOKEN ?? '').trim(),
  WEB_DIST_DIR: resolve(import.meta.dir, '..', '..', 'web', 'dist'),
};

export const PATHS = {
  VAULT_DIR: resolve(CONFIG.KB_ROOT, 'vault'),
  VAULT_DOCS_DIR: resolve(CONFIG.KB_ROOT, 'vault', 'docs'),
  VAULT_ASSETS_DIR: resolve(CONFIG.KB_ROOT, 'vault', 'assets'),
  DATA_DIR: resolve(CONFIG.KB_ROOT, 'data'),
  DB_PATH: resolve(CONFIG.KB_ROOT, 'data', 'kb.sqlite'),
};

export function ensureRuntimeDirs() {
  mkdirSync(PATHS.VAULT_DOCS_DIR, { recursive: true });
  mkdirSync(PATHS.VAULT_ASSETS_DIR, { recursive: true });
  mkdirSync(PATHS.DATA_DIR, { recursive: true });
}
