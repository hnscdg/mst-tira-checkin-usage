/**
 * 清言模型积分消耗：实测与本地缓存。
 *
 * 为什么不用上游数据：Trae 的模型在 DSH 里带「· x0.78」这样的倍率，
 * 那来自上游的 `consumption_rate.rate`（每 token 消耗积分的倍率）。
 * 清言上游**没有**这个字段 —— 前端主 bundle、96 个懒加载分块、
 * 各种模型目录接口都翻过，没有定价数据，积分流水里也只有总额没有单价。
 *
 * 所以只能自己量：发一条固定探针，比对前后的积分余额，差值就是这条消息的消耗。
 *
 * 实测结论（2026-12-18）：清言的**普通对话不扣积分** —— 三个模型各发一条，
 * 余额 12482.28 纹丝不动，积分流水里连记录都没有。真正扣积分的是
 * AgentMore / 群聊 / 伙伴任务，而且按 token 用量算，上游不按模型定价，
 * 所以本插件给出的只能是「普通对话的实测消耗」，不是上游官方倍率。
 *
 * 缓存一天过期：上游随时可能改计费，写死一个数字是不诚实的。
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** 缓存文件名（放在 DSH_HOME 下，和签到进度文件放一起）。 */
export const RATES_FILE = '.mst-tira-checkin-qingyan-rates.json';

/** 本地日期（本地时区，和签到进度同一口径）。 */
export function ratesDay(now = Date.now()) {
  const date = new Date(now);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function ratesPath(dshHome) {
  return join(dshHome, RATES_FILE);
}

/** 读缓存；不存在或损坏都当没有。 */
export async function readRates(dshHome) {
  try {
    const parsed = JSON.parse(await readFile(ratesPath(dshHome), 'utf8'));
    if (parsed === null || typeof parsed !== 'object') return undefined;
    const models = parsed.models !== null && typeof parsed.models === 'object' ? parsed.models : {};
    return { day: typeof parsed.day === 'string' ? parsed.day : '', models };
  } catch {
    return undefined;
  }
}

/** 写缓存；写不进去最多下次重测，不该因此报错。 */
export async function writeRates(dshHome, data) {
  try {
    await mkdir(dirname(ratesPath(dshHome)), { recursive: true });
    await writeFile(ratesPath(dshHome), JSON.stringify(data, null, 2), 'utf8');
  } catch {
    // 静默：缓存只是加速用，丢了不影响功能。
  }
}

/**
 * 实测值 → 显示后缀。
 *
 * 0 说明这条消息不扣积分，直接说「不扣积分」；
 * 大于 0 是近似值（探针消息固定，长回复会更贵），所以写「约」。
 */
export function creditLabel(rate) {
  if (rate === undefined || rate === null) return undefined;
  const credit = Number(rate?.credit);
  if (!Number.isFinite(credit)) return undefined;
  if (credit <= 0) return '不扣积分';
  return `约 ${credit.toFixed(2)} 积分/条`;
}

/**
 * 缓存是不是该重测。
 *
 * 没数据、不是今天的、或者少了某个模型，都算过期。
 */
export function ratesAreStale(rates, modelIds, now = Date.now()) {
  if (rates === undefined || rates === null) return true;
  if (rates.day !== ratesDay(now)) return true;
  const models = rates.models ?? {};
  return (modelIds ?? []).some((id) => models[id] === undefined);
}

/**
 * 积分实测的管理器：读缓存、按需重测。
 *
 * @param {object} options
 * @param {string} options.dshHome 缓存目录
 * @param {Array<{id: string, assistantId: string}>} options.models 要测的模型
 * @param {(model: object, credential: object) => Promise<{credit: number, chars: number}>} options.measure 实测函数
 * @param {() => Promise<object|undefined>} options.credentialOf 取登录态
 * @param {object} [options.logger]
 */
export function createQingyanRateManager(options = {}) {
  const { dshHome, models = [], measure, credentialOf, logger } = options;
  const modelIds = models.map((model) => model.id);
  let cache;
  let running = false;

  const load = async () => {
    if (cache === undefined) cache = await readRates(dshHome);
    return cache;
  };

  return {
    /** 模型 id → 显示后缀；没有实测数据就没有这一项。 */
    async labelMap() {
      const rates = await load();
      const map = {};
      for (const model of models) {
        const label = creditLabel(rates?.models?.[model.id]);
        if (label !== undefined) map[model.id] = label;
      }
      return map;
    },

    /**
     * 缓存过期就重测一次。
     *
     * 返回 true 表示数据变了（调用方据此通知宿主刷新模型目录）。
     */
    async refreshIfStale(now = Date.now()) {
      const rates = await load();
      if (!ratesAreStale(rates, modelIds, now)) return false;
      if (running) return false;
      running = true;
      try {
        const credential = await credentialOf();
        if (credential === undefined) return false;
        const measured = {};
        for (const model of models) {
          try {
            const result = await measure(model, credential);
            measured[model.id] = {
              credit: Number(result?.credit ?? 0),
              chars: Number(result?.chars ?? 0),
              at: new Date(now).toISOString(),
            };
          } catch (error) {
            logger?.warn?.(`mst-tira-checkin-usage: 清言 ${model.id} 积分实测失败`, error);
          }
        }
        if (Object.keys(measured).length === 0) return false;
        cache = { day: ratesDay(now), models: { ...(rates?.models ?? {}), ...measured } };
        await writeRates(dshHome, cache);
        return true;
      } finally {
        running = false;
      }
    },
  };
}
