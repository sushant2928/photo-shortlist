import type { Choice } from '../../shared/domain.ts';

export function swipeChoice(dx: number, dy: number, elapsed = Infinity): Choice | null {
  const horizontal = Math.abs(dx);
  const vertical = Math.abs(dy);
  const fast = Math.max(horizontal, vertical) / Math.max(elapsed, 16) >= 0.45;
  const threshold = fast ? 24 : 36;
  if (horizontal >= threshold && horizontal > vertical * 1.15) return dx > 0 ? 'yes' : 'skip';
  if (dy <= -threshold && vertical > horizontal * 1.15) return 'maybe';
  return null;
}
