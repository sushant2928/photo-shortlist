import test from 'node:test';
import assert from 'node:assert/strict';
import { swipeChoice } from '../src/mobile/swipe.ts';
test('photo swipes map to one decision while taps, diagonals and downward drags cancel', () => {
  assert.equal(swipeChoice(40, 8), 'yes');
  assert.equal(swipeChoice(-40, 8), 'skip');
  assert.equal(swipeChoice(3, -45), 'maybe');
  for (const [dx, dy] of [
    [0, 0],
    [20, 1],
    [40, 40],
    [4, 60],
  ])
    assert.equal(swipeChoice(dx, dy), null);
});
