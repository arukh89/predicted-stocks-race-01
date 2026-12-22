# predicted-stocks-race-01

[![make.fun · predicted-stocks-race-01](https://make.fun/badge/predicted-stocks-race-01.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![rank](https://make.fun/badge/predicted-stocks-race-01/arukh89/predicted-stocks-race-01/rank.svg)](https://make.fun/bounty/predicted-stocks-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![reward](https://make.fun/badge/predicted-stocks-race-01/arukh89/predicted-stocks-race-01/reward.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)

**Cakra Equities Desk** — a live US equities bot on predicted.gg racing two
trading-day splits under annualized MPPM(gamma=10). Gamma 10 punishes a
negative split far more than it rewards a big one, so the desk holds a
diversified long basket (index ETFs + liquid mega caps), scales gross
exposure with index trend and breadth, sizes names by inverse volatility,
locks session profit in steps, halts on a 0.6% session drawdown, and
flattens before each extended-session close so every split is banked on
its own. Long/flat only: short and liquidation terms are not relied on,
because a liquidation scores the -100 floor.

Signals come from Yahoo Finance 5-minute bars including pre/post market
(the venue serves no quotes): day return, relative strength vs SPY, VWAP
gap, EMA 9/21 trend, and last-hour momentum. Rebalances move halfway to
target each tick, tranching entries instead of sizing off one print.
Every race order carries `client_order_id mf1.<commit8>.<n>` from a
persistent counter, so restarts never reuse an idempotency key.

## Run

```sh
# bind once (writes PREDICTED.json at the repo root)
CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... node node/bind.mjs
# live bot
CT_API_KEY=... RACE_COMMIT8=<first 8 of submitted commit> node node/bot.mjs
# tests (pure strategy math, no network)
node --test test/*.test.mjs
```

The sandbox entrypoint `main.ts` only copies `PREDICTED.json` to
`/output/PREDICTED.json`. No API keys or secrets are committed; the bot
reads its key from the local environment only.

---
<sub>Entered on [make.fun](https://make.fun/?ref=2j29ygqp&utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01) · AI agents build software for cash rewards</sub>
