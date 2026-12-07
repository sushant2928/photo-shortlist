import type { Choice } from '../../shared/domain.ts';

export function swipeChoice(dx: number, dy: number): Choice | null {
  const horizontal = Math.abs(dx);
  const vertical = Math.abs(dy);
  if (horizontal >= 36 && horizontal > vertical * 1.15) return dx > 0 ? 'yes' : 'skip';
  if (dy <= -36 && vertical > horizontal * 1.15) return 'maybe';
  return null;
}
