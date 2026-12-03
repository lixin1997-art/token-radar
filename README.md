# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/lixin1997-art/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/lixin1997-art/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token Launch Radar reads a sealed snapshot of every protocol DefiLlama
tracks, keeps the ones that still record no token and are not a wrapped or
staked product of a traded token, estimates what a token launch would be
worth (TVL × median mcap/TVL of tokenized peers in the same category), and
ranks them with a 0–100 launch-signal score, risk flags and a concrete farm
plan per protocol. The dashboard renders fully offline: the board, a detail
dossier for every protocol, and filters by category, chain, TVL and score.

## Run it

```sh
node main.ts
```

Node 22.18 or later (TypeScript runs as-is). Reads the sealed snapshot
from `/input` (or `--input <file|dir>` / `MAKEFUN_INPUT_DIR`, fallback
`./input`) and writes `board.json`, `data.js`, `dashboard/`,
`screenshots/` and `dossier.json` to `/output` (or `--output <dir>` /
`MAKEFUN_OUTPUT_DIR`, fallback `./out`). Open `dashboard/index.html` in
a browser to view the board; deep links: `?category=Dexs&minScore=60`
filters, `#/p/<slug>` opens a protocol's detail view.

Tests: `node --test lib/model.test.ts`

## Method

- **Tokenless**: no symbol, CoinGecko id or market cap in the sealed
  snapshot. The board always covers the snapshot's watchlist.
- **Not wrapped/staked**: excludes Liquid Staking / Liquid Restaking /
  Staking / Canonical Bridge categories, L2 canonical bridges filed as
  Bridge, bridges named after a traded asset (WBTC, Binance Bitcoin,
  USDT0…), wrapper tickers, and CEX/Chain entries (tracked for TVL, not
  farmable protocols).
- **Implied launch value**: TVL × median mcap/TVL of tokenized peers in the
  same category (ratios trimmed to [0.01, 100]; global median fallback).
- **Signal score (0–100)**: TVL size 35, 7d growth 25, tokenless longevity
  20, multi-chain reach 10, category heat 10.
- **Farm plan**: per-category playbook steps with frequency, effort and
  estimated cost, plus generic community/governance steps.

Estimates are heuristics from snapshot data, not financial advice.

---

Entered on [make.fun](https://make.fun/?ref={referral_code}&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards
