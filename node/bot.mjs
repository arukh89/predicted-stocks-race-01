// Cakra Equities Desk — live bot for predicted-stocks-race-01.
// Runs on the entrant's own machine against https://api.predicted.gg.
// Market data: Yahoo Finance 5-minute bars incl. pre/post (the venue serves
// no quotes). Every race order is tagged mf1.<commit8>.<n> with a persistent
// counter, so restarts never reuse an idempotency key for a different order.
//
// Env: CT_API_KEY, RACE_COMMIT8, optional PREDICTED_API_URL, STATE_FILE,
//      POLL_SEC (default 240), DRY_RUN=1 to log orders without sending.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { UNIVERSE, scoreSymbol, targetWeights, regimeFor } from './strategy.mjs';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const STATE_FILE = process.env.STATE_FILE || './cakra-state.json';
const POLL_SEC = Math.max(60, Number(process.env.POLL_SEC || 240));
const DRY = process.env.DRY_RUN === '1';
if (!KEY) throw new Error('CT_API_KEY required');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

const state = existsSync(STATE_FILE)
  ? JSON.parse(readFileSync(STATE_FILE, 'utf8'))
  : { seq: 0, sessionKey: null, sessionStartEquity: null, peakEquity: null, haltedSession: null };
function saveState() { writeFileSync(STATE_FILE, JSON.stringify(state, null, 1)); }

async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${KEY}`, ...(init.headers || {}) },
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

function etParts(now = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  });
  const p = Object.fromEntries(fmt.formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute), weekday: p.weekday };
}

function phaseFor(minutes) {
  if (minutes >= 240 && minutes < 570) return 'pre';        // 04:00-09:30 ET
  if (minutes >= 570 && minutes < 960) return 'regular';    // 09:30-16:00 ET
  if (minutes >= 960 && minutes < 1200) return 'post';      // 16:00-20:00 ET
  return 'closed';
}

async function yahooBars(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}` +
    '?interval=5m&range=2d&includePrePost=true';
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`yahoo ${symbol} HTTP ${res.status}`);
  const doc = await res.json();
  const r = doc.chart.result[0];
  const q = r.indicators.quote[0];
  const today = etParts().date;
  const bars = [];
  for (let i = 0; i < r.timestamp.length; i++) {
    if (q.close[i] == null) continue;
    const d = etParts(new Date(r.timestamp[i] * 1000));
    if (d.date !== today) continue;
    bars.push({
      minute: d.minutes, open: q.open[i], high: q.high[i] ?? q.close[i],
      low: q.low[i] ?? q.close[i], close: q.close[i], volume: q.volume[i] || 0,
    });
  }
  return bars;
}

async function placeOrder(order) {
  state.seq += 1;
  const body = { client_order_id: `mf1.${COMMIT8}.${state.seq}`, asset_class: 'stock', time_in_force: 'day', ...order };
  saveState();
  if (DRY) { console.log('DRY', JSON.stringify(body)); return body; }
  const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  console.log(new Date().toISOString(), body.side, body.symbol, body.qty || body.notional,
    '@limit', body.limit_price, 'id', body.client_order_id,
    'status', accepted.order?.status || 'accepted');
  return accepted;
}

async function tick() {
  const { date, minutes, weekday } = etParts();
  const phase = phaseFor(minutes);
  const account = await api('/v1/account');
  const equity = Number(account.equity);
  const posDoc = await api('/v1/positions');
  const positions = new Map((posDoc.items || [])
    .filter((p) => p.asset_class === 'stock')
    .map((p) => [p.symbol, { qty: Number(p.qty), avg: Number(p.avg_cost), mark: p.mark_price ? Number(p.mark_price) : null }]));

  // A split is one ET trading date. Reset session accounting on a new date;
  // the first tick of the race anchors split 1 at starting equity.
  if (state.sessionKey !== date) {
    state.sessionKey = date;
    state.sessionStartEquity = equity;
    state.peakEquity = equity;
    state.haltedSession = null;
    saveState();
  }
  state.peakEquity = Math.max(state.peakEquity || equity, equity);
  const sessionReturn = equity / state.sessionStartEquity - 1;
  const drawdown = 1 - equity / state.peakEquity;
  console.log(new Date().toISOString(), date, phase, 'equity', equity.toFixed(2),
    'session', (sessionReturn * 100).toFixed(3) + '%', 'dd', (drawdown * 100).toFixed(3) + '%',
    'positions', [...positions.keys()].join(',') || 'none');

  if (phase === 'closed' || weekday === 'Sat' || weekday === 'Sun') return;

  // Flatten into the extended close so each split is banked on its own:
  // postmarket ends 20:00 ET; start flattening 19:35, hard flat by 19:50.
  // Regular-session profit is NOT flattened at 16:00 — postmarket is the
  // same split and the desk keeps managing it at reduced gross.
  const flatten = minutes >= 1175;
  const barsBySymbol = new Map();
  for (const s of UNIVERSE) {
    try { barsBySymbol.set(s, await yahooBars(s)); }
    catch (e) { console.warn('feed', s, e.message); }
  }
  const spyBars = barsBySymbol.get('SPY') || [];
  // Stale-feed guard: if the newest SPY bar is over 20 minutes behind the
  // ET clock during a tradable phase, do not size new risk off it. Flatten
  // orders still go through, since closing needs no signal.
  const lastBarMinute = spyBars.length ? spyBars[spyBars.length - 1].minute : null;
  if (!flatten && (lastBarMinute === null || minutes - lastBarMinute > 20)) {
    console.warn('stale feed: last SPY bar minute', lastBarMinute, 'clock', minutes, '- holding');
    return;
  }
  const spyScore = scoreSymbol('SPY', spyBars, 0);
  const scored = UNIVERSE.map((s) => scoreSymbol(s, barsBySymbol.get(s) || [], spyScore?.dayReturn ?? 0)).filter(Boolean);
  const breadth = scored.length ? scored.filter((s) => s.dayReturn > 0).length / scored.length : 0;
  const regime = regimeFor({
    spy: spyScore, qqq: scored.find((s) => s.symbol === 'QQQ'),
    breadth, sessionReturn, drawdown, phase,
  });
  if (drawdown >= 0.006) state.haltedSession = date;
  const halted = state.haltedSession === date;
  const targets = (flatten || halted) ? new Map() : targetWeights(scored, regime);
  console.log('regime gross', regime.gross.toFixed(2), 'breadth', breadth.toFixed(2),
    'targets', [...targets.entries()].map(([s, w]) => `${s}:${(w * 100).toFixed(1)}%`).join(' ') || 'flat');

  const priceOf = (s) => scored.find((x) => x.symbol === s)?.last ?? positions.get(s)?.mark ?? null;
  // Sells first (free cash, cut risk), then buys in target order. Each tick
  // moves at most half the gap to target, which tranches entries, keeps
  // fills flowing for the 10-fill gate, and avoids one-print sizing.
  const symbols = new Set([...positions.keys(), ...targets.keys()]);
  const orders = [];
  for (const s of symbols) {
    const price = priceOf(s);
    if (!price) continue;
    const held = (positions.get(s)?.qty || 0) * price;
    const target = (targets.get(s) || 0) * equity;
    let delta = target - held;
    if (!flatten && !halted) delta *= 0.5;
    if (Math.abs(delta) < Math.max(250, equity * 0.0025)) continue;
    orders.push({ symbol: s, price, delta, heldQty: positions.get(s)?.qty || 0 });
  }
  orders.sort((a, b) => a.delta - b.delta);
  for (const o of orders) {
    const extended = phase !== 'regular';
    if (o.delta < 0) {
      const qty = Math.min(o.heldQty, Math.abs(o.delta) / o.price);
      if (qty <= 0) continue;
      await placeOrder({
        symbol: o.symbol, side: 'sell', type: 'limit', qty: qty.toFixed(6),
        limit_price: (o.price * 0.9975).toFixed(2), extended_hours: extended,
      });
    } else {
      const qty = o.delta / o.price;
      await placeOrder({
        symbol: o.symbol, side: 'buy', type: 'limit', qty: qty.toFixed(6),
        limit_price: (o.price * 1.0025).toFixed(2), extended_hours: extended,
      });
    }
  }
  saveState();
}

console.log('Cakra Equities Desk bot starting, commit8', COMMIT8, DRY ? '(dry run)' : '');
for (;;) {
  try { await tick(); } catch (e) { console.error(new Date().toISOString(), 'tick error', e.message); }
  if (process.env.ONCE === '1') break;
  await new Promise((r) => setTimeout(r, POLL_SEC * 1000));
}
