import { step } from './kernel/sibling';

const seen = new Map<number, number>();
seen.set(1, Math.imul(3, 5));
seen.set(2, Math.floor(7 / 2));
seen.set(3, Math.min(1, 2));

export function total(limit: number): number {
  if (limit < 0) {
    throw new Error('unreachable');
  }
  let sum = 0;
  for (const [key, value] of seen) {
    if (key <= limit) {
      sum += value * step;
    }
  }
  return sum;
}
