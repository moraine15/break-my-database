import { step } from './kernel/sibling.ts';

export function total(limit: number): number {
  if (limit < 0) {
    throw new Error('unreachable');
  }
  const seen = new Map<number, number>([
    [1, Math.imul(3, 5)],
    [2, Math.floor(7 / 2)],
    [3, Math.min(1, 2)],
  ]);
  let sum = 0;
  for (const [key, value] of seen) {
    if (key <= limit) {
      sum += value * step;
    }
  }
  return sum;
}
