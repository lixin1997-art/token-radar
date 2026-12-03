// lib/model.ts — token launch radar model.
//
// Reads the sealed DefiLlama snapshot (the competition kit's
// input/snapshot.json), keeps the protocols that still record no token
// and are not a wrapped/staked product of a traded token, estimates what
// a token launch would be worth (implied FDV from peer mcap/TVL
// multiples), scores launch signals, flags risks and writes a concrete
// farm plan per protocol. Fully deterministic: no clocks, no randomness,
// stable sorts everywhere.
//
// The board always covers every slug in the snapshot's watchlist (the
// house's floor list of tokenless, non-wrapped protocols at or above the
// floor): those rows are never filtered out by this model's own
// heuristics. Beyond the watchlist, the model adds every other tokenless
// protocol that passes its wrapped/staked exclusion.

/** One protocol entry of the sealed snapshot: exactly the ten fields it carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The sealed snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface FarmStep {
  action: string;
  frequency: string;
  effort: "low" | "medium" | "high";
  estCostUsd: number;
}

export interface BoardRow {
  rank: number;
  name: string;
  slug: string;
  category: string;
  chain: string;
  chains: string[];
  tvlUsd: number;
  change7dPct: number | null;
  listedAt: string | null;
  ageDays: number | null;
  /** The sealed snapshot carries no audit count; kept for the dashboard, always null. */
  audits: number | null;
  /** Estimated fully-diluted value if the protocol launched a token today. */
  impliedValueUsd: number;
  /** The same estimate under the board contract's field name. */
  implied_value_usd: number;
  /** Category median mcap/TVL multiple used for the estimate. */
  peerMultiple: number;
  /** Number of tokenized peers behind the multiple (confidence proxy). */
  peerCount: number;
  /** 0-100 launch-signal score. */
  signalScore: number;
  riskFlags: string[];
  farmPlan: FarmStep[];
  /** The farm plan as plain strings, the board contract's farm_steps. */
  farm_steps: string[];
  /** The sealed snapshot carries no links; kept for the dashboard, always null. */
  url: string | null;
  twitter: string | null;
}

export interface Board {
  generatedFrom: string;
  asOf: string;
  scanned: number;
  tokenless: number;
  excludedWrappedOrStaked: number;
  totalImpliedValueUsd: number;
  rows: BoardRow[];
}

/** The snapshot out of a file's text, refused unless it is the sealed shape. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("snapshot.json is not JSON");
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("snapshot.json is not a JSON object");
  }
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) {
    throw new Error("snapshot.json has no as_of date");
  }
  if (typeof o.source !== "string") throw new Error("snapshot.json has no source");
  if (typeof o.floor_usd !== "number" || !Number.isFinite(o.floor_usd) || o.floor_usd <= 0) {
    throw new Error("snapshot.json has no floor_usd");
  }
  if (!Array.isArray(o.protocols)) throw new Error("snapshot.json has no protocols array");
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== "string")) {
    throw new Error("snapshot.json has no watchlist of slugs");
  }
  const numOrNull = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  const strOrNull = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) {
      throw new Error(`snapshot.json's protocol ${i} is not an object`);
    }
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== "string" || typeof p.name !== "string" || typeof p.tvl_usd !== "number") {
      throw new Error(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    const symbol = strOrNull(p.symbol);
    return {
      slug: p.slug,
      name: p.name,
      category: strOrNull(p.category),
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === "string") : [],
      tvl_usd: p.tvl_usd,
      change_7d: numOrNull(p.change_7d),
      mcap_usd: numOrNull(p.mcap_usd),
      listed_at: strOrNull(p.listed_at),
      gecko_id: strOrNull(p.gecko_id),
      // DefiLlama's "-" placeholder means "no token recorded".
      symbol: symbol === "-" ? null : symbol,
    } satisfies SnapshotProtocol;
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

const WRAPPED_CATEGORIES = new Set([
  "Liquid Staking",
  "Liquid Restaking",
  "Staking",
]);

// DefiLlama tracks these for TVL, but they are not protocols with a farmable
// token launch: exchanges and L1 chains themselves.
const NON_PROTOCOL_CATEGORIES = new Set(["CEX", "Chain"]);

// L2 canonical bridges that DefiLlama files under plain "Bridge": their
// product is the bridged asset, i.e. a wrapped form of a traded token.
const CANONICAL_BRIDGE_NAME =
  /\b(coinbase|base|arbitrum|optimism|zksync|linea|scroll|mantle|blast|mode|zora|ink|unichain|soneium|taiko|fraxtal|kroma|manta|bob|boba|metis|celo|gnosis|polygon|avalanche|bnb|op|opbnb)\b.*\bbridge\b/i;

const WRAPPED_NAME = /\b(wrapped|staked|liquid)\b/i;
// Wrapper tickers such as WBTC, WETH, stETH, cbETH, rETH, wstETH, ezETH...
const WRAPPER_SYMBOL = /^(w|st|wst|cb|r|ez|rs|m|sw|ls|frx|sfrx)[A-Z]{2,5}$/;
// A bridge whose name carries a traded asset (WBTC, Binance Bitcoin, USDT0,
// BTCB...) exists to wrap/bridge that asset — a wrapped product, not a
// tokenless protocol. Generic bridges (Across, Stargate...) stay.
const BRIDGED_ASSET_NAME = /(btc|bitcoin|usdt|usdc|dai|weth|steth|solana|\bsol\b|\beth\b|ethereum)/i;

/** Whether the snapshot records no token for this protocol. */
export function recordsNoToken(p: SnapshotProtocol): boolean {
  const symbol = (p.symbol ?? "").trim();
  const hasSymbol = symbol !== "" && symbol !== "-";
  return !hasSymbol && !p.gecko_id && (p.mcap_usd ?? 0) <= 0;
}

export function isWrappedOrStaked(p: SnapshotProtocol): boolean {
  const category = p.category ?? "";
  if (WRAPPED_CATEGORIES.has(category)) return true;
  // Canonical bridges exist to wrap assets onto their chain.
  if (category === "Canonical Bridge") return true;
  if (category === "Bridge" && CANONICAL_BRIDGE_NAME.test(p.name)) return true;
  if (WRAPPED_NAME.test(p.name)) return true;
  const symbol = (p.symbol ?? "").trim();
  if (symbol && WRAPPER_SYMBOL.test(symbol)) return true;
  // Name itself is a wrapper ticker (WBTC, BTCB, tBTC...) with no symbol recorded.
  if (/^\S+$/.test(p.name) && WRAPPER_SYMBOL.test(p.name)) return true;
  if (category === "Bridge" && BRIDGED_ASSET_NAME.test(p.name)) return true;
  return false;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export interface CategoryMultiple {
  medianMcapTvl: number;
  peers: number;
}

const categoryOf = (p: SnapshotProtocol): string => p.category ?? "Uncategorized";

export function computeCategoryMultiples(
  protocols: SnapshotProtocol[],
): { byCategory: Record<string, CategoryMultiple>; global: CategoryMultiple } {
  const ratiosByCategory = new Map<string, number[]>();
  const allRatios: number[] = [];
  for (const p of protocols) {
    const mcap = p.mcap_usd ?? 0;
    if (mcap > 0 && p.tvl_usd > 0) {
      const ratio = mcap / p.tvl_usd;
      if (ratio >= 0.01 && ratio <= 100) {
        const list = ratiosByCategory.get(categoryOf(p)) ?? [];
        list.push(ratio);
        ratiosByCategory.set(categoryOf(p), list);
        allRatios.push(ratio);
      }
    }
  }
  const byCategory: Record<string, CategoryMultiple> = {};
  for (const [category, ratios] of [...ratiosByCategory.entries()].sort((a, b) =>
    a[0] < b[0] ? -1 : 1,
  )) {
    byCategory[category] = {
      medianMcapTvl: round4(median(ratios)),
      peers: ratios.length,
    };
  }
  return {
    byCategory,
    global: { medianMcapTvl: round4(median(allRatios)) || 1, peers: allRatios.length },
  };
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

const DAY_MS = 86_400_000;

export function ageDays(p: SnapshotProtocol, asOf: string): number | null {
  if (!p.listed_at) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${p.listed_at}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

export function riskFlags(p: SnapshotProtocol, age: number | null): string[] {
  const flags: string[] = [];
  if ((p.change_7d ?? 0) < -20) flags.push("tvl-dropping");
  if (age !== null && age < 45) flags.push("very-new");
  if ((p.chains?.length ?? 0) <= 1) flags.push("single-chain");
  // The sealed snapshot's smallest TVL is $5M; under $10M is the thin tail.
  if (p.tvl_usd < 10_000_000) flags.push("tiny-tvl");
  return flags;
}

/** Category heat: rank categories by summed implied value of their tokenless set. */
export function categoryHeat(rows: { category: string; impliedValueUsd: number }[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const r of rows) totals.set(r.category, (totals.get(r.category) ?? 0) + r.impliedValueUsd);
  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const heat = new Map<string, number>();
  ranked.forEach(([category], i) => {
    heat.set(category, ranked.length <= 1 ? 1 : 1 - i / (ranked.length - 1));
  });
  return heat;
}

export function signalScore(
  p: SnapshotProtocol,
  age: number | null,
  heat: number,
  tvlPercentile: number,
): number {
  const size = 35 * clamp(tvlPercentile, 0, 1);
  const growth = 25 * clamp(((p.change_7d ?? 0) + 30) / 90, 0, 1); // -30%..+60% -> 0..1
  const longevity = age === null ? 8 : 20 * clamp(age / 720, 0, 1); // saturates at ~2y
  const reach = 10 * clamp(((p.chains?.length ?? 1) - 1) / 7, 0, 1);
  const heatPts = 10 * clamp(heat, 0, 1);
  const score = size + growth + longevity + reach + heatPts;
  return Math.round(clamp(score, 0, 100));
}

const GENERIC_STEPS: FarmStep[] = [
  { action: "Follow the protocol on X and join its Discord/Telegram", frequency: "once", effort: "low", estCostUsd: 0 },
  { action: "Use the core product with a fresh wallet (keep main funds separate)", frequency: "weekly", effort: "low", estCostUsd: 5 },
  { action: "Join governance forum / snapshot space and vote when live", frequency: "monthly", effort: "low", estCostUsd: 0 },
];

const PLAYBOOKS: Record<string, FarmStep[]> = {
  Dexs: [
    { action: "Swap on the DEX across 3+ pairs", frequency: "weekly", effort: "low", estCostUsd: 15 },
    { action: "Provide liquidity in a top pool and hold 30+ days", frequency: "once, hold", effort: "medium", estCostUsd: 50 },
    { action: "Place limit / TWAP orders if supported", frequency: "weekly", effort: "low", estCostUsd: 10 },
  ],
  Lending: [
    { action: "Supply a stablecoin or blue-chip asset", frequency: "once, hold", effort: "medium", estCostUsd: 40 },
    { action: "Borrow a small amount and repay after a few days", frequency: "monthly", effort: "low", estCostUsd: 10 },
    { action: "Repeat supply/borrow across 2+ markets", frequency: "monthly", effort: "medium", estCostUsd: 20 },
  ],
  Derivatives: [
    { action: "Open and close small perp positions to build volume", frequency: "weekly", effort: "medium", estCostUsd: 30 },
    { action: "Use limit (maker) orders instead of market orders", frequency: "weekly", effort: "low", estCostUsd: 10 },
    { action: "Deposit into the vault / liquidity pool if offered", frequency: "once, hold", effort: "medium", estCostUsd: 50 },
  ],
  Bridge: [
    { action: "Bridge assets in both directions", frequency: "weekly", effort: "low", estCostUsd: 20 },
    { action: "Use 2+ routes / destination chains", frequency: "monthly", effort: "medium", estCostUsd: 30 },
  ],
  "Canonical Bridge": [
    { action: "Bridge canonical assets to the L2 and back", frequency: "monthly", effort: "low", estCostUsd: 20 },
    { action: "Transact on the destination chain after bridging", frequency: "weekly", effort: "low", estCostUsd: 10 },
  ],
  Yield: [
    { action: "Deposit into a main vault and auto-compound", frequency: "once, hold 30d+", effort: "medium", estCostUsd: 50 },
    { action: "Spread across 2+ vaults / strategies", frequency: "once", effort: "medium", estCostUsd: 50 },
  ],
  "Yield Aggregator": [
    { action: "Deposit into the aggregator's top strategy", frequency: "once, hold 30d+", effort: "medium", estCostUsd: 50 },
    { action: "Claim and restake rewards on schedule", frequency: "monthly", effort: "low", estCostUsd: 5 },
  ],
  Farm: [
    { action: "Stake LP tokens in a farm and hold 30+ days", frequency: "once, hold", effort: "medium", estCostUsd: 50 },
    { action: "Harvest and restake rewards", frequency: "weekly", effort: "low", estCostUsd: 5 },
  ],
  Launchpad: [
    { action: "Join IDO / launch rounds with small tickets", frequency: "per launch", effort: "medium", estCostUsd: 50 },
    { action: "Complete quests / allowlist tasks for allocation", frequency: "weekly", effort: "low", estCostUsd: 5 },
  ],
  "Prediction Market": [
    { action: "Trade several markets with small size", frequency: "weekly", effort: "low", estCostUsd: 20 },
    { action: "Provide liquidity to active markets", frequency: "once, hold", effort: "medium", estCostUsd: 40 },
  ],
  RWA: [
    { action: "Complete KYC/onboarding if required (check eligibility first)", frequency: "once", effort: "high", estCostUsd: 0 },
    { action: "Take a small allocation and hold", frequency: "once, hold", effort: "medium", estCostUsd: 100 },
  ],
  Gaming: [
    { action: "Play daily / complete in-game quests", frequency: "daily", effort: "medium", estCostUsd: 10 },
    { action: "Hold in-game assets across seasons", frequency: "once, hold", effort: "low", estCostUsd: 20 },
  ],
  SoFi: [
    { action: "Post / engage daily and grow an on-platform following", frequency: "daily", effort: "medium", estCostUsd: 5 },
    { action: "Hold creator keys / social assets of active accounts", frequency: "once, hold", effort: "medium", estCostUsd: 30 },
  ],
  "DEX Aggregator": [
    { action: "Route swaps through the aggregator UI", frequency: "weekly", effort: "low", estCostUsd: 15 },
    { action: "Use advanced orders (limit / DCA) if supported", frequency: "weekly", effort: "low", estCostUsd: 10 },
  ],
  Interface: [
    { action: "Transact through the interface instead of direct contracts", frequency: "weekly", effort: "low", estCostUsd: 15 },
    { action: "Try new features / beta releases early", frequency: "monthly", effort: "low", estCostUsd: 5 },
  ],
  CDP: [
    { action: "Mint the stablecoin against collateral", frequency: "once, hold", effort: "medium", estCostUsd: 50 },
    { action: "Keep the position healthy and add collateral once", frequency: "monthly", effort: "low", estCostUsd: 10 },
  ],
  "Risk Curators": [
    { action: "Deposit into a curated vault", frequency: "once, hold 30d+", effort: "medium", estCostUsd: 50 },
    { action: "Spread across 2+ curators / risk tiers", frequency: "once", effort: "medium", estCostUsd: 50 },
  ],
  Indexes: [
    { action: "Buy and hold an index token", frequency: "once, hold", effort: "low", estCostUsd: 50 },
    { action: "Rebalance / add monthly", frequency: "monthly", effort: "low", estCostUsd: 20 },
  ],
  CEX: [
    { action: "Trade spot volume on the exchange (mind regional eligibility)", frequency: "weekly", effort: "medium", estCostUsd: 30 },
    { action: "Use earn / staking products with a small balance", frequency: "once, hold", effort: "low", estCostUsd: 50 },
  ],
};

export function farmPlan(p: SnapshotProtocol): FarmStep[] {
  const specific = PLAYBOOKS[categoryOf(p)] ?? [];
  const steps = [...specific, ...GENERIC_STEPS];
  // Dedupe by action text, keep order.
  const seen = new Set<string>();
  return steps.filter((s) => {
    if (seen.has(s.action)) return false;
    seen.add(s.action);
    return true;
  });
}

/** One farm step as a board-contract string: action, cadence, effort, cost; 20..600 chars. */
export function farmStepText(step: FarmStep): string {
  let s = `${step.action} (${step.frequency}; ${step.effort} effort; ~$${step.estCostUsd}).`;
  if (s.length < 20) s = `${s} Hold the position and review it weekly.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  return s;
}

export function buildRows(snapshot: Snapshot): {
  rows: BoardRow[];
  scanned: number;
  tokenless: number;
  excludedWrappedOrStaked: number;
  categoryMultiples: Record<string, CategoryMultiple>;
} {
  const { byCategory, global } = computeCategoryMultiples(snapshot.protocols);
  const watchlist = new Set(snapshot.watchlist);

  let tokenless = 0;
  let excluded = 0;
  const candidates: SnapshotProtocol[] = [];
  for (const p of snapshot.protocols) {
    if (!recordsNoToken(p)) continue;
    tokenless += 1;
    // The watchlist is the floor: the house already vetted these as
    // tokenless and not wrapped/staked, so they are never filtered out.
    if (watchlist.has(p.slug)) {
      candidates.push(p);
      continue;
    }
    if (NON_PROTOCOL_CATEGORIES.has(categoryOf(p)) || isWrappedOrStaked(p)) {
      excluded += 1;
      continue;
    }
    candidates.push(p);
  }

  // TVL percentile within the candidate set (log scale).
  const logTvls = candidates.map((p) => Math.log10(Math.max(1, p.tvl_usd))).sort((a, b) => a - b);
  const percentile = (v: number): number => {
    if (logTvls.length === 0) return 0;
    let lo = 0;
    let hi = logTvls.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (logTvls[mid] <= v) lo = mid + 1;
      else hi = mid;
    }
    return lo / logTvls.length;
  };

  const partial = candidates.map((p) => {
    const mult = byCategory[categoryOf(p)] ?? global;
    const implied = Math.max(1, Math.round(p.tvl_usd * (mult.medianMcapTvl || 1)));
    return { p, mult, implied };
  });
  const heat = categoryHeat(
    partial.map(({ p, implied }) => ({ category: categoryOf(p), impliedValueUsd: implied })),
  );

  const rows: BoardRow[] = partial.map(({ p, mult, implied }) => {
    const age = ageDays(p, snapshot.as_of);
    const plan = farmPlan(p);
    return {
      rank: 0,
      name: p.name,
      slug: p.slug,
      category: categoryOf(p),
      chain: p.chains[0] ?? "",
      chains: [...(p.chains ?? [])].sort(),
      tvlUsd: Math.round(p.tvl_usd),
      change7dPct: p.change_7d === null ? null : round2(p.change_7d),
      listedAt: p.listed_at,
      ageDays: age,
      audits: null,
      impliedValueUsd: implied,
      implied_value_usd: implied,
      peerMultiple: mult.medianMcapTvl,
      peerCount: mult.peers,
      signalScore: signalScore(p, age, heat.get(categoryOf(p)) ?? 0, percentile(Math.log10(Math.max(1, p.tvl_usd)))),
      riskFlags: riskFlags(p, age),
      farmPlan: plan,
      farm_steps: plan.map(farmStepText),
      url: null,
      twitter: null,
    };
  });

  rows.sort((a, b) => b.impliedValueUsd - a.impliedValueUsd || (a.slug < b.slug ? -1 : 1));
  rows.forEach((row, i) => {
    row.rank = i + 1;
  });

  return {
    rows,
    scanned: snapshot.protocols.length,
    tokenless,
    excludedWrappedOrStaked: excluded,
    categoryMultiples: byCategory,
  };
}

/**
 * Board validation against the gate's shape: 100..4000 rows, ranks exactly
 * 1..N, implied value positive and never rising as rank ascends (and not
 * one shared value), farm_steps 3..12 strings of 20..600 chars; with a
 * snapshot, every slug must be one of its protocols and every watchlist
 * slug must appear.
 */
export function validateBoard(board: Board, snapshot?: Snapshot): string[] {
  const issues: string[] = [];
  if (board.rows.length < 100) {
    issues.push(`board has ${board.rows.length} rows, needs at least 100`);
  }
  if (board.rows.length > 4000) {
    issues.push(`board has ${board.rows.length} rows, at most 4000 allowed`);
  }
  const byRank = [...board.rows].sort((a, b) => a.rank - b.rank);
  const seen = new Set<string>();
  let prev = Number.POSITIVE_INFINITY;
  byRank.forEach((row, i) => {
    if (row.rank !== i + 1) issues.push(`row ${row.slug}: rank ${row.rank} != ${i + 1}`);
    if (!/^\S{1,128}$/.test(row.slug)) issues.push(`row ${row.slug}: slug is not 1..128 non-space characters`);
    if (seen.has(row.slug)) issues.push(`duplicate slug ${row.slug}`);
    seen.add(row.slug);
    if (!row.name) issues.push(`row ${row.slug}: empty name`);
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd <= 0) {
      issues.push(`row ${row.slug}: implied value not a positive whole number`);
    }
    if (row.implied_value_usd > 100_000_000_000_000) {
      issues.push(`row ${row.slug}: implied value over the cap`);
    }
    if (row.implied_value_usd > prev) issues.push(`row ${row.slug}: board not sorted by implied value`);
    prev = row.implied_value_usd;
    if (!row.farm_steps || row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      issues.push(`row ${row.slug}: farm_steps must hold 3..12 steps`);
    } else {
      for (const s of row.farm_steps) {
        const t = s.trim();
        if (t.length < 20 || t.length > 600) {
          issues.push(`row ${row.slug}: farm step of ${t.length} characters`);
          break;
        }
      }
    }
    if (row.signalScore < 0 || row.signalScore > 100) issues.push(`row ${row.slug}: score out of range`);
  });
  if (byRank.length >= 2 && byRank[0]!.implied_value_usd === byRank[byRank.length - 1]!.implied_value_usd) {
    issues.push("all rows share the same implied value: a board that ranks nothing by value is not a ranking");
  }
  if (snapshot) {
    const known = new Set(snapshot.protocols.map((p) => p.slug));
    for (const row of board.rows) {
      if (!known.has(row.slug)) issues.push(`row ${row.slug}: not one of the snapshot's protocols`);
    }
    const missing = snapshot.watchlist.filter((s) => !seen.has(s));
    if (missing.length > 0) {
      issues.push(`board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(", ")}`);
    }
  }
  return issues;
}
