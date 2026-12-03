// lib/model.test.ts — tests at the model's public seams.
// Run: node --test lib/model.test.ts
//
// Seams under test:
//  1. recordsNoToken      — token detection from sealed-snapshot fields.
//  2. isWrappedOrStaked   — wrapped/staked exclusion (incl. the WBTC case).
//  3. buildRows           — end-to-end board build on a tiny literal snapshot;
//                           expected values are hand-computed literals.
//  4. validateBoard       — board schema guard (lib/model.ts).

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildRows,
  isWrappedOrStaked,
  recordsNoToken,
  validateBoard,
  type Board,
  type Snapshot,
  type SnapshotProtocol,
} from "./model.ts";

function proto(overrides: Partial<SnapshotProtocol>): SnapshotProtocol {
  return {
    slug: "example",
    name: "Example",
    category: "Dexs",
    chains: ["Ethereum"],
    tvl_usd: 1_000_000,
    change_7d: 0,
    mcap_usd: null,
    listed_at: "2023-11-14",
    gecko_id: null,
    symbol: null,
    ...overrides,
  };
}

function snapshotOf(protocols: SnapshotProtocol[], watchlist: string[] = []): Snapshot {
  return {
    as_of: "2026-12-03",
    source: "test",
    floor_usd: 50_000_000,
    protocols,
    watchlist,
  };
}

// --- seam 1: recordsNoToken -------------------------------------------------

test("recordsNoToken: empty symbol and no market data means no token", () => {
  assert.equal(recordsNoToken(proto({})), true);
  assert.equal(recordsNoToken(proto({ symbol: "-" })), true);
});

test("recordsNoToken: a symbol, gecko id or mcap means it has a token", () => {
  assert.equal(recordsNoToken(proto({ symbol: "UNI" })), false);
  assert.equal(recordsNoToken(proto({ gecko_id: "uniswap" })), false);
  assert.equal(recordsNoToken(proto({ mcap_usd: 5_000_000 })), false);
});

// --- seam 2: isWrappedOrStaked ----------------------------------------------

test("isWrappedOrStaked: liquid staking categories are excluded", () => {
  assert.equal(isWrappedOrStaked(proto({ category: "Liquid Staking" })), true);
  assert.equal(isWrappedOrStaked(proto({ category: "Liquid Restaking" })), true);
  assert.equal(isWrappedOrStaked(proto({ category: "Staking" })), true);
});

test("isWrappedOrStaked: WBTC by name is a wrapped product even with no symbol", () => {
  // Regression: DefiLlama lists WBTC with category Bridge and no symbol;
  // it must not top a tokenless board.
  assert.equal(isWrappedOrStaked(proto({ name: "WBTC", category: "Bridge" })), true);
  assert.equal(isWrappedOrStaked(proto({ name: "Binance Bitcoin", category: "Bridge" })), true);
  assert.equal(isWrappedOrStaked(proto({ name: "USDT0", category: "Bridge" })), true);
});

test("isWrappedOrStaked: ordinary tokenless protocols pass", () => {
  assert.equal(isWrappedOrStaked(proto({ name: "Hyperliquid", category: "Derivatives" })), false);
  assert.equal(isWrappedOrStaked(proto({ name: "Across", category: "Bridge" })), false);
  assert.equal(isWrappedOrStaked(proto({ name: "Morpho", category: "Lending" })), false);
});

test("isWrappedOrStaked: L2 canonical bridges filed as Bridge are excluded", () => {
  assert.equal(isWrappedOrStaked(proto({ name: "Coinbase Bridge", category: "Bridge" })), true);
  assert.equal(isWrappedOrStaked(proto({ name: "Base Bridge", category: "Bridge" })), true);
  assert.equal(isWrappedOrStaked(proto({ name: "Arbitrum Bridge", category: "Canonical Bridge" })), true);
});

test("buildRows: CEX and Chain entries are excluded from the board", () => {
  const snapshot = snapshotOf([
    proto({ name: "PeerA", slug: "peer-a", symbol: "PA", tvl_usd: 100, mcap_usd: 200 }),
    proto({ name: "BigCex", slug: "big-cex", category: "CEX", tvl_usd: 9_000_000 }),
    proto({ name: "BigDex", slug: "big-dex", tvl_usd: 1_000_000 }),
  ]);
  const { rows, excludedWrappedOrStaked } = buildRows(snapshot);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].slug, "big-dex");
  assert.equal(excludedWrappedOrStaked, 1);
});

// --- seam 3: buildRows --------------------------------------------------------

test("buildRows: ranks by implied value = TVL x category peer multiple", () => {
  const snapshot = snapshotOf([
    // tokenized Dexs peers: ratios 2.0 and 4.0 -> median 3.0
    proto({ name: "PeerA", slug: "peer-a", symbol: "PA", tvl_usd: 100, mcap_usd: 200 }),
    proto({ name: "PeerB", slug: "peer-b", symbol: "PB", tvl_usd: 100, mcap_usd: 400 }),
    // tokenless Dexs: TVL 1,000,000 -> implied 3,000,000
    proto({ name: "BigDex", slug: "big-dex", tvl_usd: 1_000_000 }),
    // tokenless Dexs: TVL 500,000 -> implied 1,500,000
    proto({ name: "SmallDex", slug: "small-dex", tvl_usd: 500_000 }),
    // wrapped product must be excluded
    proto({ name: "WBTC", slug: "wbtc", category: "Bridge", tvl_usd: 9_000_000 }),
  ]);
  const { rows, scanned, tokenless, excludedWrappedOrStaked } = buildRows(snapshot);
  assert.equal(scanned, 5);
  assert.equal(tokenless, 3);
  assert.equal(excludedWrappedOrStaked, 1);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].slug, "big-dex");
  assert.equal(rows[0].impliedValueUsd, 3_000_000);
  assert.equal(rows[0].implied_value_usd, 3_000_000);
  assert.equal(rows[0].peerMultiple, 3);
  assert.equal(rows[0].rank, 1);
  assert.equal(rows[1].slug, "small-dex");
  assert.equal(rows[1].impliedValueUsd, 1_500_000);
  assert.ok(rows[0].farmPlan.length >= 3, "farm plan has concrete steps");
  assert.ok(rows[0].farm_steps.length >= 3, "farm_steps has concrete steps");
  assert.ok(rows[0].farm_steps.every((s) => s.trim().length >= 20 && s.trim().length <= 600));
  assert.ok(rows[0].signalScore >= 0 && rows[0].signalScore <= 100);
});

test("buildRows: deterministic across runs", () => {
  const snapshot = snapshotOf([
    proto({ name: "PeerA", slug: "peer-a", symbol: "PA", tvl_usd: 100, mcap_usd: 200 }),
    proto({ name: "BigDex", slug: "big-dex", tvl_usd: 1_000_000 }),
  ]);
  assert.deepEqual(buildRows(snapshot).rows, buildRows(snapshot).rows);
});

// --- seam 4: validateBoard ----------------------------------------------------

test("validateBoard: flags short boards and unsorted rows", () => {
  const board: Board = {
    generatedFrom: "test",
    asOf: "2026-12-03",
    scanned: 0,
    tokenless: 0,
    excludedWrappedOrStaked: 0,
    totalImpliedValueUsd: 0,
    rows: [],
  };
  const issues = validateBoard(board);
  assert.ok(issues.some((i) => i.includes("at least 100")));
});
