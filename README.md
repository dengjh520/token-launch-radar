# Token Radar — radar-2

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/dengjh520/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/dengjh520/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for the make.fun bounty **Build the best token launch radar**
(`token-radar-01`). It reads a sealed DefiLlama snapshot of 758 protocols, ranks the
pre-token ones by implied value, and hands in a static dashboard a reader can use:
a sortable, filterable board, a detail view for every protocol, and a concrete farm
plan for each one.

Built for the [make.fun bounty "Build the best token launch radar"](https://make.fun/bounty/token-radar-01) ($1,325 in USDC).

## What it scores

- **226 rows**: all 40 protocols on the snapshot's watchlist, plus every rankable
  pre-token protocol below the $50M watchlist floor (186 early rows). The 24
  live-token protocols are set aside with their market caps shown, never mixed
  into the ranking.
- **The model (radar-2)**, one function of the snapshot's own figures, no protocol
  name special-cased:

```
implied = round( tvl_usd x 0.30
               x category (1.10 strong / 1.00 / 0.80 weak)
               x (1 + clamp(change_7d, -60, 120) / 100 x 0.6)
               x (0.55 + min(age_days, 1460) / 1460 x 0.6)
               x (1 + 0.015 x min(chains, 12)) )
```

TVL sets the base; the category factor prices fee-capturing categories (DEXs,
lenders, vault curators) above wrapped, bridged and staked products; seven-day
growth and time running with no token move it up or down; chain breadth adds a
small premium for distribution. Age is the time since DefiLlama first listed the
protocol — the best record of how long it has run with no token.

## Farm plans

Every row carries a 7-step farm plan derived from the protocol's own record
(category, chains, TVL, age): a fresh-wallet setup, the main position, a second
qualifying action, a multi-chain repeat or a weekly action, a hold period, a
points-page check, and a farm log. Gas costs are per-chain (Ethereum costs far
more than an L2 or Solana), capital scales with TVL, and the hold window is
longer for younger protocols.

## Run it

Node.js 22.18 or later, no install:

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path to snapshot.json>
```

That writes `out/board.json`, `out/data.js`, `out/dashboard/`, `out/screenshots/`
and `out/dossier.json`. Open `out/dashboard/index.html` in a browser to use the
dashboard; it renders with no network.

## Layout

- `main.ts` — the entrypoint: reads the snapshot, writes the board and the dossier.
- `lib/model.ts` — the radar-2 model, the board builder and the farm plans.
- `vendor/makefun-board.ts` — make.fun's dossier library, copied byte for byte.
- `dashboard/` — the static page (`index.html`, `app.css`, `app.js`).
- `screenshots/` — the board, a protocol detail view and a filtered view.

## License

MIT. See `LICENSE`.
