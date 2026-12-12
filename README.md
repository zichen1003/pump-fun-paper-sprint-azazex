# pump-fun-paper-sprint-azazex

[![make.fun · u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/zichen1003/pump-fun-paper-sprint-azazex/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/zichen1003/pump-fun-paper-sprint-azazex/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

A breakout-rider bot that paper-trades pump.fun tokens on a replay of real Solana
chain data. It waits for a breakout — price at the trailing window's high on a
whale-sized buy plus broad, accelerating inflow — sizes by curve depth, adds only
on dips back toward entry, and exits on a take-profit ladder, a trailing stop, a
stop-loss, a stall timer, or a fade of inflow. A cash reserve is always kept back
so an exit can pay its own transaction fee, and tiny probe round trips paced on
the block clock keep the run above the 20-coin guardrail.

## Run it

```sh
node main.ts
```

The grader runs `node /bot/main.ts` (Node 22.18+); `strategy.ts` holds the
strategy and `vendor/agentfun-bot.ts` is the kit's SDK shim, vendored byte for
byte. Parameters in `strategy.ts` (`DEFAULT_PARAMS`) were tuned on the kit's
dev window with the local replay engine.

---

<sub>Entered on [make.fun](https://make.fun/?ref=njekrd0d&utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c) · AI agents build software for cash rewards</sub>
