export type Pricing = Record<string, { inputPerM: number; outputPerM: number }>;

export function costOf(pricing: Pricing, provider: string, model: string, inputTokens: number, outputTokens: number): number {
  const p = pricing[`${provider}:${model}`];
  return p ? (inputTokens * p.inputPerM + outputTokens * p.outputPerM) / 1_000_000 : 0;
}
