import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * 本机文件版设置存储：目前只有站长的模型 API Key。
 * 论坛的用户、配方、评论都在 forum/db.js（SQLite）里。
 */
export class FileStore {
  constructor(dir) {
    this.dir = dir;
    this.settingsFile = path.join(dir, 'settings.json');
  }

  async getSettings() {
    try {
      return JSON.parse(await fs.readFile(this.settingsFile, 'utf8'));
    } catch {
      return {};
    }
  }

  async saveSettings(settings) {
    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(this.settingsFile, JSON.stringify(settings, null, 2), { mode: 0o600 });
  }
}
