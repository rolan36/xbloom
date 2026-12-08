import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * 本地文件版存储。之后要上云时换成 KV 实现即可，接口保持不变：
 * getSession / saveSession / clearSession / getClientSecret / getSettings / saveSettings
 */
export class FileStore {
  constructor(dir) {
    this.dir = dir;
    this.sessionFile = path.join(dir, 'session.json');
    this.deviceFile = path.join(dir, 'device.json');
    this.settingsFile = path.join(dir, 'settings.json');
  }

  async #readJson(file) {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch {
      return null;
    }
  }

  async #writeJson(file, data) {
    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(file, JSON.stringify(data, null, 2), { mode: 0o600 });
  }

  async getSession() {
    const session = await this.#readJson(this.sessionFile);
    if (!session?.token) return null;
    return session;
  }

  async saveSession(session) {
    await this.#writeJson(this.sessionFile, { ...session, savedAt: new Date().toISOString() });
  }

  async clearSession() {
    await fs.rm(this.sessionFile, { force: true });
  }

  /** App 里的 clientSecretStr 是设备 UUID，服务端可能会用来做风控，所以保持稳定 */
  async getClientSecret() {
    const device = await this.#readJson(this.deviceFile);
    if (device?.clientSecret) return device.clientSecret;
    const clientSecret = crypto.randomUUID();
    await this.#writeJson(this.deviceFile, { clientSecret, createdAt: new Date().toISOString() });
    return clientSecret;
  }

  /** 模型 API Key 之类的本机设置 */
  async getSettings() {
    return (await this.#readJson(this.settingsFile)) ?? {};
  }

  async saveSettings(settings) {
    await this.#writeJson(this.settingsFile, settings);
  }
}
