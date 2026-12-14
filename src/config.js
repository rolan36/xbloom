import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.DATA_DIR || path.join(root, '.data');

const ensureSlash = (url) => (url.endsWith('/') ? url : `${url}/`);
const emailList = (value) =>
  String(value ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);

const smtpHost = process.env.SMTP_HOST?.trim();

export const config = {
  port: Number(process.env.PORT || 8787),
  host: process.env.HOST || '0.0.0.0',
  dataDir,
  dbPath: process.env.DB_PATH || path.join(dataDir, 'forum.db'),
  publicDir: path.join(root, 'src', 'public'),

  // 国内账号走 clientcn-api，海外账号走 client-api
  apiBases: {
    cn: ensureSlash(process.env.XBLOOM_API_BASE || 'https://clientcn-api.xbloomcoffee.cn/'),
    global: ensureSlash(process.env.XBLOOM_API_BASE_GLOBAL || 'https://client-api.xbloom.com/'),
  },

  // 这些邮箱登录后自动是管理员（审核举报、配置模型）
  adminEmails: emailList(process.env.ADMIN_EMAILS),

  sessionCookie: 'xbloom_forum_sid',
  sessionTtlMs: 30 * 24 * 60 * 60 * 1000,
  // 放在 HTTPS 后面时设 COOKIE_SECURE=1；NODE_ENV=production 时默认开启
  cookieSecure: process.env.COOKIE_SECURE === '1' || process.env.NODE_ENV === 'production',
  // 放在 Nginx / Cloudflare 后面时设 TRUST_PROXY=1，限流才会按真实来源 IP 算
  trustProxy: process.env.TRUST_PROXY === '1',

  smtp: smtpHost
    ? {
        host: smtpHost,
        port: Number(process.env.SMTP_PORT || 465),
        secure: process.env.SMTP_SECURE !== '0',
        user: process.env.SMTP_USER?.trim() || '',
        pass: process.env.SMTP_PASS || '',
        from: process.env.SMTP_FROM?.trim() || '',
      }
    : null,
  // 没配 SMTP 时把验证码打到终端；正式环境必须显式打开，否则启动就报错
  allowConsoleMail: process.env.ALLOW_CONSOLE_MAIL === '1' || (!smtpHost && process.env.NODE_ENV !== 'production'),
};
