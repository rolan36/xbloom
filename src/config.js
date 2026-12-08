import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const config = {
  port: Number(process.env.PORT || 8787),
  host: process.env.HOST || '0.0.0.0',
  dataDir: process.env.DATA_DIR || path.join(root, '.data'),
  publicDir: path.join(root, 'src', 'public'),
  // 国内账号走 clientcn-api；海外账号把 XBLOOM_API_BASE 设为 https://client-api.xbloom.com/
  apiBase: ensureSlash(process.env.XBLOOM_API_BASE || 'https://clientcn-api.xbloomcoffee.cn/'),
  shareBase: ensureSlash(process.env.XBLOOM_SHARE_BASE || 'https://share-h5.xbloomcoffee.cn/'),
};

function ensureSlash(url) {
  return url.endsWith('/') ? url : `${url}/`;
}
