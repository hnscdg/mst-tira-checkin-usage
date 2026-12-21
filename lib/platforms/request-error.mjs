/** 签到与积分接口的错误类型，保留上游状态码供调用方区分。 */
export class PlatformRequestError extends Error {
  constructor(message, code, status) {
    super(message);
    this.name = 'PlatformRequestError';
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}
