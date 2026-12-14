/** 带着 HTTP 状态码的业务错误，app.js 会原样转成 JSON 响应 */
export class HttpError extends Error {
  constructor(message, { status = 400, ...extra } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.extra = extra;
  }
}
