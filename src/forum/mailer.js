import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * 登录验证码怎么发出去。
 * - 本机/局域网：ConsoleMailer，验证码直接打到终端，并追加到 .data/dev-mailbox.log
 * - 正式环境：SmtpMailer（需要另外 npm i nodemailer）
 *
 * echo = true 时接口会把验证码一起回给浏览器，只给 ConsoleMailer 用。
 */

export class ConsoleMailer {
  echo = true;

  constructor(logFile = null) {
    this.logFile = logFile;
  }

  async sendCode({ email, code, minutes }) {
    const line = `[${new Date().toISOString()}] 登录验证码 ${email}: ${code}（${minutes} 分钟内有效）`;
    console.log(`\n  ✉️  ${line}\n`);
    if (this.logFile) {
      await fs.mkdir(path.dirname(this.logFile), { recursive: true }).catch(() => {});
      await fs.appendFile(this.logFile, `${line}\n`).catch(() => {});
    }
  }
}

export class SmtpMailer {
  echo = false;

  constructor(transport, from) {
    this.transport = transport;
    this.from = from;
  }

  async sendCode({ email, code, minutes }) {
    await this.transport.sendMail({
      from: this.from,
      to: email,
      subject: 'xbloom 冲煮社区 · 登录验证码',
      text: `你的登录验证码是 ${code}，${minutes} 分钟内有效。\n\n如果不是你本人操作，忽略这封邮件就行。`,
    });
  }
}

export async function createMailer({ smtp, allowConsoleMail, logFile }) {
  if (smtp) {
    let nodemailer;
    try {
      nodemailer = (await import('nodemailer')).default;
    } catch {
      throw new Error('配置了 SMTP_* 环境变量，但没装 nodemailer：先运行 npm i nodemailer');
    }
    const transport = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined,
    });
    return new SmtpMailer(transport, smtp.from || smtp.user);
  }

  if (!allowConsoleMail) {
    throw new Error(
      '正式环境要发真邮件：配置 SMTP_HOST / SMTP_USER / SMTP_PASS / SMTP_FROM；' +
        '或者临时设 ALLOW_CONSOLE_MAIL=1，把验证码打到终端（只有看得到终端的人能登录）',
    );
  }
  return new ConsoleMailer(logFile);
}
