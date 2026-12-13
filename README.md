# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/khairuliqbal01/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/khairuliqbal01/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for the make.fun Token Launch Radar bounty. It reads the
sealed DefiLlama snapshot (758 protocols), ranks the 244 pre-token protocols
that survive its exclusions by implied value, covers all 40 watchlist
protocols, and gives every row a concrete farm plan with costs and durations.

## The value model

Implied value is built only from the snapshot's own figures:

```
implied = round(TVL x categoryMultiple x growthAdjustment x ageFactor x chainAdjustment)
```

- `categoryMultiple` is the trimmed median Mcap/TVL of the tokenized protocols
  in the same category (129 comparables, global median 0.205x). Categories
  with fewer than five comparables are shrunk toward the global median in log
  space with weight n/5, and every multiple is capped at 5x. That shrinkage
  keeps a one-protocol category honest: Prediction Market's single comparable
  trades at 400x its TVL, and the model uses 0.93x instead of pricing
  Polymarket International at $127B.
- `growthAdjustment` bounds the 7-day TVL change to +-40% at half weight
  (0.80x..1.20x).
- `ageFactor` rewards time run with no token recorded (0.85x..1.15x).
- `chainAdjustment` adds at most 10% for multi-chain reach.

The dashboard shows the formula, every category's count and spread, and a
per-protocol breakdown that recomputes each value in the page. Protocols whose
token already trades are set aside in a Live token view and used only as
comparables. Risk Curators carry a stated caveat: their TVL is assets curated
for others, not their own.

The multiples are also checked held-out: leave-one-out over the 128 tokenized
comparables with a recorded positive market cap, each predicted from the
others alone, gives a median prediction of 1.11x the actual market cap, with
65 of 128 within 5x and half within 4.9x — calibrated, and honestly an
order-of-magnitude instrument. The cover reconciles the whole snapshot:
758 = 244 ranked + 416 live-token set aside + 98 pre-token rows excluded
(wrapped/staked, bridge, CEX, exchange-named).

Each row also carries its farm cost on the board itself (total outlay, sunk
gas, hold length) and its combined growth/age/chain adjustment beside its
multiple, so cost and ranking logic compare at a glance. The detail view opens
on the farm plan: six steps derived from the protocol's category, its
cheapest-gas chain, a capital tier scaled to its TVL, weekly minutes set by
how much watching the position needs, and a watch instruction read off its
own 7-day change with a stated exit line. Category evidence names the largest
tokenized comparables behind each multiple.

## Run it

Node 22 standard library only; nothing is installed.

```
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

This writes `out/board.json`, `out/data.js`, `out/dashboard/`,
`out/screenshots/` and `out/dossier.json`. Open `out/dashboard/index.html` in
a browser; the page runs with no network. Two runs write identical bytes.

## Layout

- `main.ts` — entry point: snapshot in, board and dossier out.
- `lib/model.ts` — category multiples with shrinkage, the board, farm plans.
- `dashboard/` — the static page (index.html, app.css, app.js).
- `screenshots/` — board, protocol detail, filtered, and methodology views.
- `vendor/makefun-board.ts` — the kit's dossier library.
