import http from 'node:http';
import os from 'node:os';

import { config } from './config.js';
import { createApp } from './app.js';

const app = await createApp();
const server = http.createServer(app.handler);

/** 只打印家用/办公网段的地址，过滤掉 VPN 虚拟网卡（198.18.x 等） */
function isLanAddress(address) {
  const [a, b] = address.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

server.listen(config.port, config.host, () => {
  console.log('\nxbloom 冲煮社区已启动');
  console.log(`  本机:      http://localhost:${config.port}`);
  if (config.host === '0.0.0.0' || config.host === '::') {
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
      for (const net of list ?? []) {
        if (net.family !== 'IPv4' || net.internal) continue;
        if (!isLanAddress(net.address)) continue;
        console.log(`  局域网:    http://${net.address}:${config.port}   ← 手机连同一 WiFi 后打开（${name}）`);
      }
    }
  }
  console.log(`  数据库:    ${config.dbPath}`);

  if (config.smtp) {
    console.log(`  登录验证码: 通过 SMTP 发送（${config.smtp.host}）`);
  } else {
    console.log('  登录验证码: 没配 SMTP，验证码直接打印在这个终端里（也写在 .data/dev-mailbox.log）');
  }

  if (config.adminEmails.length > 0) {
    console.log(`  管理员:    ${config.adminEmails.join('、')}`);
  } else {
    console.log('  管理员:    还没设置。用 ADMIN_EMAILS=你的邮箱 npm start 启动，第一个登录的人就能审核举报');
  }

  if (config.host !== '127.0.0.1' && config.host !== 'localhost') {
    console.log('\n  注意：服务监听在局域网可访问的地址上，xbloom 密码会以明文经过 WiFi，请只在可信网络使用。');
  }
  console.log('');
});
