/** 按 pricing 表算钱。价格会变，缓存命中价、错峰折扣各家都不一样，所以不硬编码 */
export interface Price {
  inputPerM: number;
  outputPerM: number;
  cachedInputPerM: number;
  currency: string;
  fxRate: number;
}

export function costOf(
  price: Price,
  usage: { promptTokens: number; completionTokens: number; cachedTokens?: number },
): number {
  const cached = Math.min(usage.cachedTokens ?? 0, usage.promptTokens);
  const fresh = Math.max(0, usage.promptTokens - cached);
  const raw =
    (fresh * price.inputPerM) / 1_000_000 +
    (cached * price.cachedInputPerM) / 1_000_000 +
    (usage.completionTokens * price.outputPerM) / 1_000_000;
  return Math.round(raw * Math.max(0.0001, price.fxRate) * 10000) / 10000;
}

/** 那一行极淡的小字：`入 2,186 · 出 634 · ¥0.0034` */
export function usageLine(usage: { promptTokens: number; completionTokens: number }, cost: number): string {
  const f = (n: number) => n.toLocaleString('en-US');
  return `入 ${f(usage.promptTokens)} · 出 ${f(usage.completionTokens)} · ¥${cost.toFixed(4)}`;
}

/** 生成前的粗略预估，用于设置项旁边那个"约 ¥0.02 / 次" */
export function estimateCost(price: Price, inputTokens: number, outputWords: number, charsPerToken = 1.6): number {
  return costOf(price, {
    promptTokens: inputTokens,
    completionTokens: Math.round(outputWords / charsPerToken),
  });
}
