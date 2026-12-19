/**
 * DSH 上下文压缩的容量口径，以及插件统一声明的窗口 / 输出上限。
 *
 * ── DSH 怎么算「还剩多少容量」────────────────────────────────────────
 * `compaction-basic` 在切换模型前会用目标模型做一次压缩估算：
 *
 *   thresholdTokens = contextWindow − headroomTokens − reservedCompletionTokens
 *
 * - `headroomTokens` 默认 **65536**（`compaction-config.ts` 的 `resolveConfig`）；
 * - `reservedCompletionTokens` 取这次请求的输出上限（模型没声明就按 0）；
 * - 结果 ≤ 0 时直接报 `leaving no pressure budget`；
 * - 阈值低于当前会话估算时再报 `no safe compaction range`；
 * - 两种错误最后都被包成 `MODEL_SWITCH_COMPACTION_FAILED`，界面上就是
 *   「无法切换模型」，旧模型保持不变。
 *
 * 所以插件声明的窗口必须**显著大于** headroom + 输出预留。此前清言声明
 * 65536（正好等于 headroom）、TeleAgent 声明 100000/16384（只剩 18080），
 * 切换模型必然失败 —— 这就是「插件里的模型一个都切不过去」的直接原因。
 *
 * ── 统一声明值 ────────────────────────────────────────────────────────
 * 128K 窗口 + 8K 输出，扣掉 65536 headroom 后仍有 57344 的可用预算。
 * 这个值对真实 64K / 100K / 128K 的上游都安全：压缩阈值 57344 落在真实窗口
 * 之内，不会把上游吃不下的上下文送上去。有上游真实值（Trae / WorkBuddy）时
 * 仍以上游为准，这里只做兜底与内置模型表的统一声明。
 */

/** DSH `compaction-basic` 的默认 headroom。 */
export const DSH_COMPACTION_HEADROOM_TOKENS = 65_536;

/** 上游不报窗口时，插件统一声明的上下文窗口（128K）。 */
export const ADAPTER_CONTEXT_WINDOW = 131_072;

/** 统一声明的单次输出上限（8K）；够用，同时把压缩前的输出预留压到最小。 */
export const ADAPTER_MAX_OUTPUT_TOKENS = 8_192;

/**
 * 按 DSH 的口径算一个模型的可用压力预算。
 *
 * @param {number} contextWindow 声明的上下文窗口
 * @param {number} [maxOutputTokens] 输出上限（模型没声明时按 0）
 * @returns {number} 可用的 token 预算；≤ 0 表示切换模型必然失败
 */
export function contextPressureBudget(contextWindow, maxOutputTokens = 0) {
  if (!Number.isFinite(contextWindow)) return Number.NEGATIVE_INFINITY;
  const output = Number.isFinite(maxOutputTokens) ? maxOutputTokens : 0;
  return contextWindow - DSH_COMPACTION_HEADROOM_TOKENS - output;
}