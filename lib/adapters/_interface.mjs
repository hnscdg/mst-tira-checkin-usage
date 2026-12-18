/**
 * 适配器契约。
 *
 * 每个平台一个文件，导出同一个形状。引擎、HTTP 路由和界面只认这个形状，
 * 因此新增平台不需要改动引擎或 UI。
 *
 * 设计上刻意区分三类方法：
 *
 * - **只读**（`status` / `usage`）：可以随便调用，不进
 *   消耗额度。面板刷新、定时轮询都走它们。
 * - **写入**（`checkin`）：唯一的会改变上游状态的动作，必须由用户显式触发，
 *   且必须幂等（重复调用不能重复发放）。上游业务拒绝用返回值表达，不抛异常，
 *   这样调用方才能区分「上游拒绝了」和「请求根本没到」。
 * - **模型**（`createProvider`）：可选。返回给 DSH 的 provider 描述，
 *   没有就返回 undefined，插件其余功能照常工作。
 *
 * 凭据管理不在适配器内：适配器只接收一个已解析好的 credential 对象，
 * 由外层负责从各平台本机登录态读取，并对读取失败降级。
 *
 * @typedef {object} CheckinRow
 * @property {string} accountId
 * @property {string} accountName
 * @property {'claimed'|'already'|'device-already'|'disabled'|'failed'} status
 * @property {number} [credit] 本次或累计获得的积分
 * @property {number} [streakDays]
 * @property {string} [message] 面向用户的一句话说明（已裁剪长度）
 *
 * @typedef {object} Adapter
 * @property {string} id                     平台标识，如 'trae'
 * @property {string} displayName
 * @property {boolean} checkinSupported      是否有每日签到
 * @property {() => Promise<Account[]>} accounts   本机可用的账号列表
 * @property {(accountId: string) => Promise<Credential|undefined>} credentialOf
 * @property {(credential: Credential, signal?: AbortSignal) => Promise<CheckinStatus>} checkinStatus
 * @property {(credential: Credential, signal?: AbortSignal) => Promise<ClaimResult>} claimCheckin
 * @property {(credential: Credential, signal?: AbortSignal) => Promise<UsageSnapshot>} usage
 * @property {(deps: object) => object | undefined} [createProvider]
 */

/** 一个平台账号的对外描述，不含任何凭据。 */
export const ACCOUNT_FIELDS = ['id', 'name', 'enterprise', 'region'];

/** 判定一条行状态是否值得当天再试。 */
export function isRetryable(status) {
  return status === 'failed';
}

/** 判定一条行状态是否代表「今天已经结束，不用再试」。 */
export function isSettled(status) {
  return status === 'claimed' || status === 'already' || status === 'device-already';
}
