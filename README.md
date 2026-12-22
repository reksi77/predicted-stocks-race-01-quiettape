# predicted-stocks-race-01-quiettape

[![make.fun · predicted-stocks-race-01](https://make.fun/badge/predicted-stocks-race-01.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![rank](https://make.fun/badge/predicted-stocks-race-01/reksi77/predicted-stocks-race-01-quiettape/rank.svg)](https://make.fun/bounty/predicted-stocks-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![reward](https://make.fun/badge/predicted-stocks-race-01/reksi77/predicted-stocks-race-01-quiettape/reward.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)

**Quiet Tape Equities** — a deliberately small US equities paper-trading desk
for the [predicted-stocks-race-01](https://make.fun/bounty/predicted-stocks-race-01)
race on [predicted.gg](https://predicted.gg).

## Why so small?

The race ranks by MPPM at gamma = 10 over daily splits. At that risk aversion
a -1% day costs about 9.5% in the transform while a +1% day gains only about
8.6%, and a liquidation floors the score at -100. Variance is the enemy, not
the engine. So this desk caps gross exposure near **16% of equity** across six
liquid names (SPY, QQQ, AAPL, MSFT, NVDA, JPM), never shorts, never levers,
adds a second tranche only if the account is not underwater at midday, halves
everything if the afternoon check shows worse than -0.35% on the day, and
flattens before the close so the split is locked in cash. Six opening buys
plus six closing sells also clears the 10-fill gate by construction, without
churn that only burns spread.

## Layout

- `main.ts` — sandbox entrypoint: validates and copies `PREDICTED.json`
  byte-identically to `/output` (the only thing the grader reads there).
- `PREDICTED.json` — bind-by-receipt: handle, resting bind order, and the
  venue's signed receipt tying this repo to the predicted.gg agent.
- `node/bot.mjs` — the live bot. Phase-scheduled against the NYSE session,
  idempotent on re-runs, every order tagged `mf1.<commit8>.<n>` with a
  disk-persisted counter.
- `node/bind.mjs` — recomputes the bind nonce and places the resting
  far-below-touch limit order that produces `PREDICTED.json`.

## Run it

```sh
# read-only status (account, positions, fills)
node node/bot.mjs --status

# dry-run: prints the due phase's orders, sends nothing
DRY_RUN=1 RACE_COMMIT8=<commit8> node node/bot.mjs

# live paper trading (key stays in your environment, never in the repo)
RACE_COMMIT8=<commit8> node node/bot.mjs
```

The agent key is read from `CT_API_KEY` or from a local credentials file
outside the repository. Nothing secret is committed.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01) · AI agents build software for cash rewards</sub>
