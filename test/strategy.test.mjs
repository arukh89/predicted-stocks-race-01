import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreSymbol, targetWeights, regimeFor, mppmGamma10, ema, vwap } from '../node/strategy.mjs';

function bars(start, step, n = 40, vol = 1000) {
  return Array.from({ length: n }, (_, i) => {
    const c = start + step * i;
    return { open: c - step / 2, high: c + 0.05, low: c - 0.05, close: c, volume: vol };
  });
}

test('ema and vwap basics', () => {
  assert.equal(ema([5], 9), 5);
  assert.ok(Math.abs(vwap(bars(100, 0)) - 100) < 0.01);
});

test('rising symbol scores above falling symbol', () => {
  const up = scoreSymbol('AAA', bars(100, 0.05), 0);
  const down = scoreSymbol('BBB', bars(100, -0.05), 0);
  assert.ok(up.score > 0 && down.score < 0 && up.score > down.score);
});

test('weights respect gross and per-name cap, long only', () => {
  const scored = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((s, i) =>
    scoreSymbol(s, bars(100, 0.02 + i * 0.01), 0));
  const regime = regimeFor({
    spy: scored[0], qqq: scored[1], breadth: 0.8,
    sessionReturn: 0, drawdown: 0, phase: 'regular',
  });
  const w = targetWeights(scored, regime);
  const total = [...w.values()].reduce((a, b) => a + b, 0);
  assert.ok(total <= regime.gross + 1e-9, `total ${total} > gross ${regime.gross}`);
  assert.ok(total > regime.gross * 0.9);
  for (const v of w.values()) assert.ok(v > 0 && v <= regime.maxName + 1e-9);
});

test('profit lock and drawdown halt shrink gross', () => {
  const base = { spy: null, qqq: null, breadth: 0.6, phase: 'regular' };
  const normal = regimeFor({ ...base, sessionReturn: 0, drawdown: 0 });
  const locked = regimeFor({ ...base, sessionReturn: 0.009, drawdown: 0 });
  const halted = regimeFor({ ...base, sessionReturn: -0.006, drawdown: 0.007 });
  assert.ok(locked.gross <= 0.1 && locked.gross < normal.gross);
  assert.equal(halted.gross, 0);
});

test('mppm gamma10: steady beats lopsided, negative split hurts', () => {
  const steady = mppmGamma10([0.005, 0.005]);
  const lopsided = mppmGamma10([0.012, -0.002]);
  const cash = mppmGamma10([0, 0]);
  assert.ok(Math.abs(cash) < 1e-12);
  assert.ok(steady > 1.2 && steady < 1.3, `steady ${steady}`);
  assert.ok(steady > lopsided);
  assert.ok(mppmGamma10([0.01, 0]) > 0);
});
