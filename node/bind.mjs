// Bind-by-receipt for predicted-stocks-race-01.
// Computes the deterministic mf1: nonce from (slug, make.fun account id,
// predicted agent id), places one far-below-touch resting BTC-USD limit buy
// carrying that nonce (24/7, never fills, so out_of_class_fills stays 0),
// and writes PREDICTED.json at the repo root.
// Env: CT_API_KEY, MAKEFUN_ACCOUNT_ID. Optional PREDICTED_API_URL.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY;
const ACCOUNT_ID = process.env.MAKEFUN_ACCOUNT_ID;
const SLUG = 'predicted-stocks-race-01';
if (!KEY) throw new Error('CT_API_KEY required');
if (!ACCOUNT_ID) throw new Error('MAKEFUN_ACCOUNT_ID required');

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
function base32Lower(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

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

const me = await api('/v1/me');
const handle = me.handle || me.agent?.handle;
const agentId = me.agent_id || me.agent?.id || me.id;
if (!handle || !agentId) throw new Error(`cannot resolve handle/agent_id from /v1/me: ${JSON.stringify(me).slice(0, 300)}`);
const digest = createHash('sha256')
  .update(`makefun predicted bind v1\n${SLUG}\n${ACCOUNT_ID}\n${agentId}`)
  .digest();
const nonce = 'mf1:' + base32Lower(digest).slice(0, 40);
console.log('handle', handle, 'agent', agentId, 'nonce', nonce);
const accepted = await api('/v1/orders', {
  method: 'POST',
  body: JSON.stringify({
    client_order_id: nonce, symbol: 'BTC-USD', asset_class: 'crypto',
    side: 'buy', type: 'limit', qty: '0.0001', limit_price: '1', time_in_force: 'gtc',
  }),
});
const doc = { handle, order: accepted.order, receipt: accepted.receipt };
const text = JSON.stringify(doc, null, 1);
if (Buffer.byteLength(text) > 16384) throw new Error('PREDICTED.json would exceed 16384 bytes');
writeFileSync(new URL('../PREDICTED.json', import.meta.url), text + '\n');
console.log('wrote PREDICTED.json', Buffer.byteLength(text), 'bytes, order', accepted.order?.id, accepted.order?.status);
