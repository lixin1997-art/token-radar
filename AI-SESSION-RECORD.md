# AI Session Record — Token Launch Radar (make.fun "Build the best token launch radar")

This entry was built with an AI assistant. Summary of the work
(personal identifiers redacted):

1. **Spec verification.** Read the bounty page (token-radar-01): read a
   sealed snapshot of every protocol DefiLlama tracks, keep the ones that
   record no token and are not a wrapped/staked product of a traded one,
   rank by implied launch value, and hand in an offline web dashboard
   (board, per-protocol detail view, filters, farm steps) plus
   board.json (≥100 rows), dossier.json and 3 screenshots. Runtime:
   Node 22.18+, program at main.ts, grader layout via
   MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR / MAKEFUN_BOT_DIR.
2. **Model (lib/model.ts).** Implemented tokenless detection (no symbol,
   CoinGecko id or market cap in the snapshot), wrapped/staked exclusion
   (Liquid Staking / Liquid Restaking / Staking / Canonical Bridge
   categories, L2 canonical bridges filed as Bridge, bridges named after
   traded assets, wrapper tickers, CEX/Chain entries; the snapshot's
   watchlist is always covered), implied launch value = TVL × median
   mcap/TVL of tokenized peers in the same category (ratios trimmed to
   [0.01, 100], global median fallback), a 0–100 launch-signal score
   (TVL size, 7d growth, tokenless longevity, multi-chain reach,
   category heat), risk flags, and a per-category farm plan with
   frequency, effort and estimated cost.
3. **Board + dossier.** Board row schema and validation live in
   lib/model.ts (row count, rank order, implied-value order, farm_steps
   shape, watchlist coverage). `vendor/makefun-board.ts` is the
   competition kit's own copy, byte for byte, and dossier.json is
   written with its `buildDossier` exactly as the scorer rebuilds it.
4. **Dashboard (dashboard/).** Static page that renders fully offline:
   board table, detail view per protocol (deep link `#/p/<slug>`), and
   filters by category, chain, TVL and score (deep links
   `?category=…&minScore=…`). Board embedded as JS (`data.js` beside the
   page) so `file://` rendering needs no fetch.
5. **Testing.** 10 unit tests (lib/model.test.ts) covering tokenless
   detection, wrapped/staked exclusion cases, CEX/Chain exclusion,
   ranking by implied value, determinism across runs, and board
   validation; all pass. Full run verified end to end on the sealed
   snapshot: board.json (225 rows, watchlist 40/40), dossier.json
   (byte-identical to a scorer-style rebuild) and dashboard/ written,
   deterministic console summary.
6. **Screenshots.** Captured the board, a protocol detail view and a
   filtered view under screenshots/, rendered from the sealed
   snapshot's board.

Data note: development first used a snapshot built from the public
DefiLlama `/protocols` API (TVL ≥ $10k, fields trimmed). The submission
build now reads the competition kit's sealed `input/snapshot.json`
(DefiLlama https://api.llama.fi/protocols fetched 2026-11-14, 758
protocols, watchlist 40; kit bundle sha256
ea1c9dccab78e6846655e81b921a79465c7267677ea2e0908624ddbc8a012d43,
snapshot sha256
42a71213519479f3a180cc5010cbbf6bd18a2447fa0ad29e4c5122b6c9184393, all
20 kit files verified against kit.json). `vendor/makefun-board.ts` was
likewise replaced with the kit's copy (sha256
9ca51b6e5cd84fe46cb0efa61e2ea99365a1fb0e21f2b75e6007f977f0dc326e), and
the model and tests were adapted to the sealed snapshot's fields and
the board contract.

No third-party code was copied beyond the kit's vendored library;
everything else is original, zero-dependency TypeScript/JavaScript.
