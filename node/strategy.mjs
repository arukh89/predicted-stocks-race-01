// Cakra Equities Desk — pure strategy math for predicted-stocks-race-01.
// Objective: annualized MPPM(gamma=10) over two trading-day splits (252/yr).
// Gamma 10 punishes a negative split far more than it rewards a big one, so
// the desk trades a diversified long basket, scales gross with regime, locks
// session profit early, and flattens before each extended-session close.
// Revision note (22 Dec premarket): keep gross conservative until the
// regular session confirms breadth; extended-hours spreads are wider.
// Second revision: profit-lock ladder stays armed in premarket too, so a
// gap-up open is banked rather than round-tripped into the regular bell.
// Flatten discipline: every extended session ends flat before postmarket
// close — no overnight carry into the next split, whatever the tape says.
// Gross cap: when breadth is weak (few names above VWAP), gross stays at
// the low end of the ladder — gamma 10 makes a bad split unrecoverable.

export const UNIVERSE = [
  'SPY', 'QQQ', 'IWM', 'AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL',
  'META', 'AVGO', 'AMD', 'TSLA', 'JPM', 'LLY', 'COST', 'NFLX',
];

export function ema(values, period) {
  if (!values.length) return null;
  const k = 2 / (period + 1);
  let out = values[0];
  for (let i = 1; i < values.length; i++) out = values[i] * k + out * (1 - k);
  return out;
}

export function vwap(bars) {
  let pv = 0, vol = 0;
  for (const b of bars) {
    const typical = (b.high + b.low + b.close) / 3;
    pv += typical * (b.volume || 0);
    vol += b.volume || 0;
  }
  return vol > 0 ? pv / vol : null;
}

export function realizedVol(closes) {
  if (closes.length < 3) return 0.01;
  const rets = [];
  for (let i = 1; i < closes.length; i++) {
    if (closes[i - 1] > 0) rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, r) => a + (r - mean) ** 2, 0) / rets.length;
  return Math.max(0.0005, Math.sqrt(variance));
}

/**
 * Score one symbol from today's 5-minute bars (oldest first, closed bars only
 * plus the live last bar). Returns null when there is not enough data.
 */
export function scoreSymbol(symbol, bars, spyDayReturn) {
  const clean = bars.filter((b) => Number.isFinite(b.close) && b.close > 0);
  if (clean.length < 6) return null;
  const closes = clean.map((b) => b.close);
  const last = closes[closes.length - 1];
  const open = clean[0].open > 0 ? clean[0].open : closes[0];
  const dayReturn = last / open - 1;
  const fast = ema(closes.slice(-18), 9);
  const slow = ema(closes.slice(-42), 21);
  const trend = fast && slow ? fast / slow - 1 : 0;
  const vw = vwap(clean);
  const vwapGap = vw ? last / vw - 1 : 0;
  const lookback = closes[Math.max(0, closes.length - 13)];
  const momentumHour = lookback > 0 ? last / lookback - 1 : 0;
  const vol = realizedVol(closes.slice(-25));
  const relative = dayReturn - (spyDayReturn ?? 0);
  // Weights favour sustained relative strength over a single spike: day
  // return and VWAP position carry the regime, EMA trend confirms, the
  // last hour breaks ties. Volatility only sizes, it does not select.
  const score =
    2.2 * dayReturn + 1.6 * relative + 1.4 * vwapGap +
    2.0 * trend + 0.9 * momentumHour;
  return { symbol, last, dayReturn, trend, vwapGap, momentumHour, relative, vol, score };
}

/**
 * Pick target weights. Long/flat only: short availability and liquidation
 * terms on the venue are not verified, and a liquidation scores -100.
 * Gross exposure is regime-scaled; per-name weights are inverse-volatility
 * inside the selected basket, capped so one name cannot dominate a split.
 */
export function targetWeights(scored, regime) {
  const ranked = [...scored].filter(Boolean).sort((a, b) => b.score - a.score);
  const eligible = ranked.filter(
    (s) => s.score > 0 && s.dayReturn > -0.002 && s.vwapGap > -0.0015,
  );
  const basket = eligible.slice(0, regime.basketSize);
  const weights = new Map();
  if (!basket.length || regime.gross <= 0) return weights;
  const inv = basket.map((s) => 1 / Math.max(0.0004, s.vol));
  const invSum = inv.reduce((a, b) => a + b, 0);
  basket.forEach((s, i) => {
    const raw = regime.gross * (inv[i] / invSum);
    weights.set(s.symbol, Math.min(regime.maxName, raw));
  });
  // Redistribute cap overflow once, proportionally to uncapped names.
  let total = [...weights.values()].reduce((a, b) => a + b, 0);
  if (total < regime.gross * 0.98) {
    const room = basket.filter((s) => weights.get(s.symbol) < regime.maxName - 1e-9);
    const roomInv = room.reduce((a, s) => a + 1 / Math.max(0.0004, s.vol), 0);
    for (const s of room) {
      const add = (regime.gross - total) *
        ((1 / Math.max(0.0004, s.vol)) / Math.max(roomInv, 1e-9));
      weights.set(s.symbol, Math.min(regime.maxName, weights.get(s.symbol) + add));
    }
    total = [...weights.values()].reduce((a, b) => a + b, 0);
  }
  return weights;
}

/**
 * Regime from index breadth/trend plus session P&L state.
 * sessionReturn / drawdown are fractions of equity for the current split.
 * Profit lock: a banked split is worth more under gamma=10 than a gamble
 * for a larger one, so gross steps down hard as session profit grows.
 * The thresholds below are deliberately asymmetric: at +0.25% / +0.45% /
 * +0.80% session profit, gross caps at 0.45 / 0.25 / 0.10, because under
 * MPPM(gamma=10) giving back a banked +0.5% split costs far more score
 * than the extra exposure could earn, while the drawdown ladder
 * (0.20% / 0.35% / 0.60%) cuts faster still to keep either split from
 * going deeply negative.
 */
export function regimeFor({ spy, qqq, breadth, sessionReturn, drawdown, phase }) {
  const indexTrend = ((spy?.trend ?? 0) + (qqq?.trend ?? 0)) / 2;
  const indexDay = ((spy?.dayReturn ?? 0) + (qqq?.dayReturn ?? 0)) / 2;
  let gross;
  if (phase === 'post') gross = 0.45;
  else if (phase === 'pre') gross = 0.35;
  else gross = 0.8;
  if (indexDay > 0.003 && indexTrend > 0 && breadth >= 0.55) gross = Math.min(0.95, gross + 0.15);
  else if (indexDay < -0.004 || breadth < 0.3) gross *= 0.35;
  else if (indexDay < 0 || indexTrend < -0.001) gross *= 0.6;
  if (sessionReturn >= 0.008) gross = Math.min(gross, 0.1);
  else if (sessionReturn >= 0.0045) gross = Math.min(gross, 0.25);
  else if (sessionReturn >= 0.0025) gross = Math.min(gross, 0.45);
  if (drawdown >= 0.006) gross = 0;
  else if (drawdown >= 0.0035) gross = Math.min(gross, 0.25);
  else if (drawdown >= 0.002) gross = Math.min(gross, 0.5);
  return {
    gross,
    basketSize: phase === 'regular' ? 6 : 5,
    maxName: 0.24,
    indexDay,
    indexTrend,
  };
}

export function mppmGamma10(splitReturns, periodsPerYear = 252) {
  if (!splitReturns.length) return 0;
  const mean = splitReturns.reduce((a, r) => a + Math.pow(1 + r, -9), 0) / splitReturns.length;
  return (periodsPerYear / -9) * Math.log(mean);
}
