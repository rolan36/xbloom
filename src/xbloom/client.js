import { encryptForm } from './crypto.js';

/** App 当前版本号；服务端只校验 skey，版本号仅用于日志 */
const APP_VERSION = '2.2.5a';
/** App 的配方相关表单都用这个接口版本 */
const INTERFACE_VERSION = 20240918;
/** App 内置的默认 skey；换成空值服务端会直接回「Update Required」 */
const SKEY = 'testskey';

export class XbloomError extends Error {
  constructor(message, { status = 502, payload = null, requiresLogin = false } = {}) {
    super(message);
    this.name = 'XbloomError';
    this.status = status;
    this.payload = payload;
    this.requiresLogin = requiresLogin;
  }
}

export class XbloomClient {
  /**
   * @param {{ baseUrl: string, clientSecret: string }} options
   */
  constructor({ baseUrl, clientSecret }) {
    this.baseUrl = baseUrl;
    this.clientSecret = clientSecret;
  }

  baseForm(session) {
    return {
      interfaceVersion: INTERFACE_VERSION,
      skey: SKEY,
      phoneType: 'android',
      appVersion: APP_VERSION,
      clientDetail: 'xbloom-recipe-maker',
      clientSecretStr: this.clientSecret,
      clientType: 7,
      languageType: 0,
      pageNumber: 1,
      countPerPage: 10,
      token: session?.token ?? '',
      memberId: session?.memberId ?? null,
    };
  }

  async post(path, form) {
    let response;
    try {
      response = await fetch(new URL(path, this.baseUrl), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json;charset=utf-8' },
        body: JSON.stringify(encryptForm(form)),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new XbloomError(`连不上 xbloom 服务（${error.message}）`, { status: 504 });
    }

    const text = await response.text();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new XbloomError(`xbloom 返回了无法解析的响应（HTTP ${response.status}）`, { status: 502 });
    }

    if (payload.result && payload.result !== 'success') {
      const requiresLogin = payload.resultCode === 2000 || /log in/i.test(payload.info ?? '');
      throw new XbloomError(payload.info || 'xbloom 接口返回失败', {
        status: requiresLogin ? 401 : 400,
        payload,
        requiresLogin,
      });
    }
    if (!response.ok) {
      throw new XbloomError(`xbloom 接口 HTTP ${response.status}`, { status: 502, payload });
    }
    return payload;
  }

  /** 邮箱 + 密码登录，返回会话信息 */
  async login(email, password) {
    const payload = await this.post('tMemberLogin.thtml', {
      ...this.baseForm(null),
      email,
      password,
      jpushId: '',
    });
    const member = payload.member ?? {};
    if (!payload.token || member.tableId === undefined) {
      throw new XbloomError('登录成功但没拿到 token，请重试', { payload });
    }
    return {
      token: payload.token,
      memberId: member.tableId,
      email: member.email || email,
      showName: member.showName || member.theName || '',
    };
  }

  /** 用户的配方分组；新建配方要挂到默认分组下 */
  async listSubsets(session) {
    const payload = await this.post('tuSubsetList.tuhtml', {
      ...this.baseForm(session),
      creatorId: session.memberId,
    });
    return Array.isArray(payload.list) ? payload.list : [];
  }

  /** 新建配方，返回服务端分配的真实 tableId */
  async addRecipe(session, form) {
    const payload = await this.post('tuRecipeAdd.tuhtml', { ...this.baseForm(session), ...form });
    if (!payload.tableId) {
      throw new XbloomError('配方已提交但没拿到 tableId', { payload });
    }
    return payload.tableId;
  }

  /** 查配方详情，里面带着服务端生成的分享链接 */
  async getRecipe(tableId, session = null) {
    const payload = await this.post('tRecipeDetail.thtml', { ...this.baseForm(session), tableId });
    return {
      recipe: payload.recipeVo ?? null,
      shareLink: payload.shareRecipeLink || payload.recipeVo?.shareRecipeLink || '',
      isShare: payload.isShare ?? null,
    };
  }
}
