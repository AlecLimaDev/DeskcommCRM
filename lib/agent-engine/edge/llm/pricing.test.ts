import { expect, it } from 'vitest';
import { costCents } from './pricing';
const usage = { inputTokens: 100_000, outputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0 };
it('cota os modelos em uso e seus snapshots sem aceitar nomes parecidos', () => {
  expect(costCents('gpt-5.6-luna', usage)).toBeCloseTo(14);
  expect(costCents('gpt-5-mini-2025-08-07', usage)).toBeCloseTo(22.5);
  expect(costCents('gpt-5-minibus', usage)).toBeNull();
  expect(costCents('desconhecido', usage)).toBeNull();
});
it('desconta cache e aplica a faixa longa por chamada', () => {
  expect(costCents('gpt-5.6-luna', { ...usage, cacheReadTokens: 50_000 })).toBeCloseTo(13.1);
  expect(costCents('gpt-5.6-luna', { ...usage, inputTokens: 300_000 })).toBeCloseTo(30);
});
