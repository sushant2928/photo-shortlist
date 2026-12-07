import test from 'node:test';
import assert from 'node:assert/strict';
import { swipeChoice } from '../src/mobile/swipe.ts';
test('photo swipes map to one decision while taps, diagonals and downward drags cancel', () => {
  assert.equal(swipeChoice(40, 8), 'yes');
  assert.equal(swipeChoice(-40, 8), 'skip');
  assert.equal(swipeChoice(3, -45), 'maybe');
  assert.equal(swipeChoice(27, 2, 48), 'yes');
  assert.equal(swipeChoice(-27, 2, 60), 'skip');
  assert.equal(swipeChoice(2, -27, 48), 'maybe');
  assert.equal(swipeChoice(27, 2, 450), null);
  assert.equal(swipeChoice(23, 2, 32), null);
  assert.equal(swipeChoice(30, -28, 25), null);
  assert.equal(swipeChoice(0, 40, 22), null);
  for (const [dx, dy] of [
    [0, 0],
    [20, 1],
    [40, 40],
    [4, 60],
  ])
    assert.equal(swipeChoice(dx, dy), null);
});
