// Token Launch Radar model: one sealed snapshot in, one ranked board out.
//
// The board ranks only protocols that record no token (gecko_id and symbol both null), after
// removing wrapped or staked products, bridge and CEX categories, and exchange-named rows.
// Protocols whose token already trades are never ranked; they serve only as the valuation
// comparables the category multiples are measured from, and the dashboard shows them apart.
//
// Implied value is built only from the snapshot's own figures:
//
//   implied = TVL x categoryMultiple x growthAdjustment x ageFactor x chainAdjustment
//
// categoryMultiple is the trimmed median Mcap/TVL of the tokenized protocols in the same
// category. Categories with fewer than five tokenized comparables are shrunk toward the global
// median in log space with weight n/5, and every multiple is capped at 5x. That shrinkage is
// what keeps a one-protocol category honest: Prediction Market's single tokenized comparable
// trades at 400x its TVL, and the model uses 0.93x for it instead of pricing Polymarket
// International at $127B. growthAdjustment bounds the 7-day TVL change to +-40% at half weight
// (0.80x..1.20x), ageFactor rewards time run with no token inside 0.85x..1.15x, and
// chainAdjustment adds at most 10% for multi-chain reach. Every factor is rounded to four
// decimals before multiplying, so the dashboard recomputes each row to the same dollar.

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

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** One category's valuation evidence: the tokenized comparables and the multiple actually used. */
export interface CategoryStats {
  category: string;
  tokenized_n: number;
  median_raw: number | null;
  p25: number | null;
  p75: number | null;
  min: number | null;
  max: number | null;
  multiple_used: number;
  note: string;
  /** The largest tokenized comparables behind the median, named so the multiple can be audited. */
  comparable_names: string[];
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  on_watchlist: boolean;
  implied_value_usd: number;
  model: {
    category_multiple: number;
    growth_adjustment: number;
    age_factor: number;
    chain_adjustment: number;
  };
  farm_steps: string[];
  farm_plan: FarmPlan;
}

/** The farm plan's arithmetic, computed from the same figures the steps state. */
export interface FarmPlan {
  capital_usd: number;
  topups_usd: number;
  gas_per_tx_usd: number;
  gas_total_usd: number;
  weeks: number;
  hold_days: number;
  active_minutes_per_week: number;
  total_outlay_usd: number;
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  mcap_tvl: number;
  change_7d: number | null;
}

/** Held-out evidence for the category multiples, measured leave-one-out on the comparables. */
export interface Validation {
  /** Comparables with a recorded positive market cap (a negative placeholder is not evidence). */
  n: number;
  /** Median of predicted / actual market cap across the held-out comparables. */
  median_ratio: number;
  /** How many held-out predictions land within a factor of five of the actual market cap. */
  within_5x: number;
  /** Median absolute log10 error as a factor: half the predictions are closer than this. */
  typical_factor: number;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  global_median: number;
  tokenized_sample: number;
  watchlist_size: number;
  board_size: number;
  pool_size: number;
  live_total: number;
  /** Every protocol in the snapshot: board + live-token + excluded pre-token rows. */
  snapshot_total: number;
  /** Pre-token rows kept off the board: wrapped/staked, bridge, CEX, exchange-named. */
  excluded_total: number;
  validation: Validation;
  categories: CategoryStats[];
  rows: BoardRow[];
  live: LiveRow[];
}

export const MODEL_VERSION = 'radar-3-category-multiples';

const DAY_MS = 86_400_000;
const MULTIPLE_CAP = 5;
const SHRINK_FULL_N = 5;

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
/** Category evidence is published at six decimals so the page can rebuild each multiple exactly. */
const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;
const bySlugAsc = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Median of a numeric list; the list is copied and sorted, never mutated. */
export function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 === 1 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}

/** Median with the single smallest and largest observations dropped when n >= 5. */
export function trimmedMedian(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  return median(v.length >= 5 ? v.slice(1, -1) : v);
}

/** Nearest-rank percentile of a numeric list, for the spread shown beside each median. */
export function percentile(values: number[], q: number): number {
  const v = [...values].sort((a, b) => a - b);
  const at = Math.min(v.length - 1, Math.max(0, Math.ceil(q * v.length) - 1));
  return v[at]!;
}

/**
 * Shrink a small-sample category median toward the global median in log space.
 * Multiples are multiplicative, so the blend is geometric: weight n/5 on the category,
 * the rest on the global median. A category with one comparable at 400x lands near 0.96x.
 */
export function shrinkMultiple(categoryMedian: number, n: number, globalMedian: number): number {
  if (n >= SHRINK_FULL_N) return categoryMedian;
  if (!(categoryMedian > 0) || !(globalMedian > 0)) return globalMedian;
  const w = n / SHRINK_FULL_N;
  return Math.exp(w * Math.log(categoryMedian) + (1 - w) * Math.log(globalMedian));
}

/**
 * Category multiples measured from the snapshot's tokenized protocols, one row per category.
 * The comparable sample is every protocol with a recorded, non-zero market cap: a recorded 0 is
 * DefiLlama's placeholder for an unpriced token, not evidence the token is worth nothing, and a
 * negative placeholder counts as 0. That sample holds 129 protocols and a global median of 0.205x.
 */
export function computeCategoryMultiples(snapshot: Snapshot): { globalMedian: number; sampleSize: number; stats: CategoryStats[] } {
  const ratiosByCategory = new Map<string, number[]>();
  const comparablesByCategory = new Map<string, { name: string; slug: string; ratio: number; mcap: number }[]>();
  const allRatios: number[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd === 0 || p.tvl_usd <= 0) continue;
    const ratio = Math.max(0, p.mcap_usd / p.tvl_usd);
    allRatios.push(ratio);
    const key = p.category ?? 'Uncategorized';
    const list = ratiosByCategory.get(key) ?? [];
    list.push(ratio);
    ratiosByCategory.set(key, list);
    const comps = comparablesByCategory.get(key) ?? [];
    comps.push({ name: p.name, slug: p.slug, ratio, mcap: p.mcap_usd });
    comparablesByCategory.set(key, comps);
  }
  const globalMedian = round4(median(allRatios));

  const boardCategories = new Set<string>();
  for (const p of snapshot.protocols) {
    if (isRankable(p)) boardCategories.add(p.category ?? 'Uncategorized');
  }
  const names = [...new Set([...ratiosByCategory.keys(), ...boardCategories])].sort(bySlugAsc);

  const stats: CategoryStats[] = names.map((category) => {
    const ratios = ratiosByCategory.get(category) ?? [];
    const n = ratios.length;
    const comparableNames = (comparablesByCategory.get(category) ?? [])
      .slice()
      .sort((a, b) => b.mcap - a.mcap || bySlugAsc(a.slug, b.slug))
      .slice(0, 3)
      .map((c) => `${c.name} (${round4(c.ratio)}x)`);
    if (n === 0) {
      return {
        category,
        tokenized_n: 0,
        median_raw: null,
        p25: null,
        p75: null,
        min: null,
        max: null,
        multiple_used: globalMedian,
        note: 'no tokenized comparable in the snapshot; global median used',
        comparable_names: comparableNames,
      };
    }
    const med = trimmedMedian(ratios);
    const shrunk = shrinkMultiple(med, n, globalMedian);
    const used = round4(Math.min(shrunk, MULTIPLE_CAP));
    const note =
      n < SHRINK_FULL_N
        ? `shrunk toward the global median (weight ${n}/${SHRINK_FULL_N} in log space)`
        : shrunk > MULTIPLE_CAP
          ? 'capped at 5x'
          : 'trimmed median of the tokenized comparables';
    return {
      category,
      tokenized_n: n,
      median_raw: round6(med),
      p25: round6(percentile(ratios, 0.25)),
      p75: round6(percentile(ratios, 0.75)),
      min: round6(Math.min(...ratios)),
      max: round6(Math.max(...ratios)),
      multiple_used: used,
      note,
      comparable_names: comparableNames,
    };
  });
  return { globalMedian, sampleSize: allRatios.length, stats };
}

/**
 * Leave-one-out check of the category multiples on the tokenized comparables themselves.
 * Each comparable with a recorded positive market cap is held out in turn; its category
 * multiple is rebuilt from the remaining comparables alone (trimmed median, the same
 * shrinkage toward the leave-one-out global median, the same 5x cap) and its market cap
 * predicted as TVL x that multiple. The result is calibration evidence, not precision:
 * on this snapshot the median prediction is 1.11x the actual, half land within about
 * 4.9x, and 65 of 128 land within 5x — category multiples price a protocol to an order
 * of magnitude, and the dashboard says so beside the board instead of implying more.
 */
export function leaveOneOutValidation(snapshot: Snapshot): Validation {
  const comparables = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const ratios: number[] = [];
  for (const held of comparables) {
    const others = comparables.filter((p) => p !== held);
    const globalMedian = round4(median(others.map((p) => p.mcap_usd! / p.tvl_usd)));
    const categoryRatios = others
      .filter((p) => (p.category ?? 'Uncategorized') === (held.category ?? 'Uncategorized'))
      .map((p) => p.mcap_usd! / p.tvl_usd);
    const multiple =
      categoryRatios.length === 0
        ? globalMedian
        : round4(Math.min(shrinkMultiple(trimmedMedian(categoryRatios), categoryRatios.length, globalMedian), MULTIPLE_CAP));
    ratios.push((held.tvl_usd * multiple) / held.mcap_usd!);
  }
  const absLog = ratios.map((r) => Math.abs(Math.log10(r)));
  return {
    n: ratios.length,
    median_ratio: round4(median(ratios)),
    within_5x: ratios.filter((r) => r >= 0.2 && r <= 5).length,
    typical_factor: round4(Math.pow(10, median(absLog))),
  };
}

/** Whole days from listing to the snapshot date; null when the listing day is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** 7-day growth bounded to +-40% at half weight: 0.80x..1.20x. Unreported growth counts as 0. */
export function growthAdjustment(change7d: number | null): number {
  const raw = change7d === null || !Number.isFinite(change7d) ? 0 : change7d;
  const bounded = Math.min(40, Math.max(-40, raw));
  return round4(1 + (bounded / 100) * 0.5);
}

/** Time run with no token, bounded: 0.85x for a new protocol to 1.15x at three years. */
export function ageFactor(age: number | null): number {
  const days = age === null ? 365 : Math.min(Math.max(age, 0), 1095);
  return round4(0.85 + 0.3 * (days / 1095));
}

/** Multi-chain reach, kept small: +2% per extra chain, at most +10%. */
export function chainAdjustment(chains: string[]): number {
  return round4(1 + 0.02 * Math.min(Math.max(chains.length - 1, 0), 5));
}

/** The implied value of one protocol: TVL times its category multiple and the three bounded factors. */
export function impliedValueOf(
  p: SnapshotProtocol,
  multiple: number,
  age: number | null,
): { implied: number; growth: number; ageF: number; chainF: number } {
  const growth = growthAdjustment(p.change_7d);
  const ageF = ageFactor(age);
  const chainF = chainAdjustment(p.chains);
  const implied = Math.max(1, Math.round(p.tvl_usd * multiple * growth * ageF * chainF));
  return { implied, growth, ageF, chainF };
}

/** Whether the snapshot records no token for this protocol. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

const EXCLUDED_CATEGORIES = new Set(['CEX', 'Canonical Bridge', 'Bridge', 'Cross Chain Bridge']);
const WRAPPED_OR_STAKED = /\b(wrapped|staked)\b/i;
const EXCHANGE_NAMES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** Whether a pre-token protocol belongs on the board: not a wrapped/staked product, bridge, CEX, or exchange row. */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (WRAPPED_OR_STAKED.test(p.name)) return false;
  if (EXCHANGE_NAMES.some((name) => p.name.startsWith(name))) return false;
  return true;
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** The cheapest-gas chain among the protocol's own chains, so farming does not pay Ethereum prices needlessly. */
function farmChainFor(p: SnapshotProtocol): string {
  if (p.chains.length === 0) return 'its main chain';
  let best = p.chains[0]!;
  for (const c of p.chains) if (gasFor(c) < gasFor(best)) best = c;
  return best;
}

/** Active minutes a week, scaled to how much babysitting the category's position needs. */
function minutesFor(p: SnapshotProtocol): number {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('options') || c.includes('basis')) return 20;
  if (c.includes('dex') || c.includes('liquidity')) return 15;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return 15;
  if (c.includes('yield') || c.includes('farm') || c.includes('leveraged')) return 15;
  if (c.includes('prediction')) return 15;
  if (c.includes('chain')) return 15;
  return 10;
}

/** A weekly watch instruction read off the snapshot's own 7-day change, with a stated exit line. */
function watchClauseFor(p: SnapshotProtocol): string {
  const ch = p.change_7d;
  if (ch === null || !Number.isFinite(ch)) return 'The snapshot reports no 7-day change for it, so check its TVL weekly and treat a 15% weekly fall as an exit signal.';
  const pct = `${ch >= 0 ? '+' : ''}${ch.toFixed(2)}%`;
  if (ch <= -5) return `Its snapshot TVL fell ${pct} in 7 days: check weekly, and exit if the 7-day fall reaches 15% rather than averaging into a shrinking protocol.`;
  if (ch >= 5) return `Its snapshot TVL rose ${pct} in 7 days: keep the weekly check anyway, and exit if the 7-day change turns to a 15% fall.`;
  return `Its snapshot TVL moved ${pct} in 7 days: keep the weekly check, and exit if the 7-day fall reaches 15%.`;
}

/** Farming capital scaled to the protocol's own size: bigger protocols need a visible position. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 1_000_000_000) return 250;
  if (p.tvl_usd >= 100_000_000) return 150;
  if (p.tvl_usd >= 20_000_000) return 100;
  return 50;
}

/** Rough gas for one transaction on the protocol's first chain, in dollars. */
const GAS_BY_CHAIN: Record<string, number> = {
  ethereum: 9,
  bitcoin: 6,
  solana: 1,
  base: 1,
  arbitrum: 1,
  optimism: 1,
  polygon: 1,
  bsc: 1,
  avalanche: 2,
  tron: 2,
  sui: 1,
  aptos: 1,
  near: 1,
  ton: 1,
  starknet: 2,
  zksync: 1,
  linea: 1,
  scroll: 1,
  mantle: 1,
  blast: 1,
  mode: 1,
  sonic: 1,
  berachain: 1,
  hyperevm: 1,
  monad: 1,
  ink: 1,
  unichain: 1,
  katana: 1,
  corn: 1,
  'robinhood chain': 1,
};

function gasFor(chain: string): number {
  return GAS_BY_CHAIN[chain.toLowerCase()] ?? 2;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The core qualifying action for a category, stated as something a farmer can actually do. */
function coreActionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('risk curator') || c.includes('capital allocator')) return `Deposit $${capital} of USDC into a ${name} vault on ${chain} and keep the vault shares in the same wallet.`;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain}, then borrow a small amount against it and repay it once.`;
  if (c.includes('dex') || c.includes('liquidity')) return `Add $${capital} of liquidity to ${name}'s deepest pool on ${chain} and leave the LP position open.`;
  if (c.includes('yield') || c.includes('farm') || c.includes('leveraged')) return `Deposit $${capital} into ${name}'s main yield strategy on ${chain} and keep the receipt token.`;
  if (c.includes('liquid staking') || c.includes('liquid restaking') || c.includes('restak') || c.includes('staking pool')) return `Stake $${capital} of the chain asset through ${name} on ${chain} and hold the liquid receipt.`;
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('options') || c.includes('basis')) return `Deposit $${capital} of USDC as margin on ${name} and open one small delta-neutral hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} on ${name} and take positions in two separate markets on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of ${name}'s tokenized asset on ${chain} and hold it in the farming wallet.`;
  if (c.includes('stablecoin') || c.includes('dual-token')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain} and keep it there.`;
  if (c.includes('chain')) return `Bridge $${capital} of USDC to ${chain} and make three small transactions in ${name} apps.`;
  if (c.includes('btc')) return `Deposit $${capital} of wrapped BTC or its receipt asset into ${name} on ${chain}.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** A second, different qualifying action, so the wallet shows breadth rather than one deposit. */
function secondActionFor(p: SnapshotProtocol, chain: string, amount: number): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('risk curator') || c.includes('capital allocator')) return `In week two, split the position across two ${name} vaults: move about $${amount} into a second vault on ${chain} so the wallet holds two curator positions, and note each vault's allocation.`;
  if (c.includes('lend') || c.includes('cdp')) return `In week two, repay and re-supply half the position on ${name} so the wallet shows more than one supply event.`;
  if (c.includes('dex') || c.includes('liquidity')) return `In week two, move half the LP position into a second ${name} pool on ${chain} so the wallet earns fees from two pools, not one.`;
  if (c.includes('derivative') || c.includes('basis')) return `Close and reopen the ${name} hedge once after two weeks, keeping margin above the liquidation buffer.`;
  if (c.includes('prediction')) return `Settle or sell one ${name} position and open a new market, so the wallet has activity in two periods.`;
  return `Add a second small deposit of about $${amount} to ${name} in week two, from the same wallet, on ${chain}.`;
}

/** The weekly qualifying action for a category: one named action, never a disjunction of options. */
function weeklyActionFor(p: SnapshotProtocol, chain: string, amount: number): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('risk curator') || c.includes('capital allocator')) return `Top up the ${name} vault by about $${amount} and check the vault's allocation report`;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Repay a slice of the ${name} borrow and re-borrow it, keeping the health factor above 1.5`;
  if (c.includes('dex') || c.includes('liquidity')) return `Swap about $${amount} through ${name} on ${chain}, alternating the pair direction each week`;
  if (c.includes('yield') || c.includes('farm') || c.includes('leveraged')) return `Compound the ${name} strategy rewards back into the position instead of withdrawing them`;
  if (c.includes('liquid staking') || c.includes('liquid restaking') || c.includes('restak') || c.includes('staking pool')) return `Stake a further $${amount} through ${name} and delegate or vote with the receipt if the protocol asks`;
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('options') || c.includes('basis')) return `Roll the ${name} hedge once: close it, reopen it at the new funding rate, and top up margin if funding moved`;
  if (c.includes('prediction')) return `Open one new ${name} market position of about $10 and settle or sell one older position`;
  if (c.includes('rwa')) return `Mint a further $${amount} of ${name}'s asset and claim any yield it has accrued`;
  if (c.includes('stablecoin') || c.includes('dual-token')) return `Mint and redeem about $${amount} of the ${name} stable asset so the wallet shows both directions`;
  if (c.includes('chain')) return `Make three small transactions in different ${name} apps on ${chain} so the wallet reads as an active user`;
  if (c.includes('btc')) return `Add about $${amount} more BTC-side collateral to ${name} and check the position's ratio`;
  return `Add about $${amount} to the ${name} position on ${chain} and record the transaction in the farm log`;
}

/** What holding means for a category: the position state that must survive the hold window. */
function holdActionFor(p: SnapshotProtocol, hold: number, capital: number): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('risk curator') || c.includes('capital allocator')) return `Keep the ${name} vault shares untouched for at least ${hold} days; curator snapshots reward balances that persist, not churn.`;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Keep the ${name} supply and borrow open for at least ${hold} days, watching the health factor weekly so liquidation never closes the position for you.`;
  if (c.includes('dex') || c.includes('liquidity')) return `Leave the ${name} LP position in place for at least ${hold} days so it earns fees across several epochs; check impermanent loss weekly.`;
  if (c.includes('liquid staking') || c.includes('liquid restaking') || c.includes('restak') || c.includes('staking pool')) return `Hold the ${name} receipt for at least ${hold} days without unstaking; a mid-window exit usually resets the qualifying clock.`;
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('options') || c.includes('basis')) return `Keep the ${name} hedge margined for at least ${hold} days, topping up margin before funding payments can force a close.`;
  if (c.includes('prediction')) return `Keep at least one ${name} position open across ${hold} days of markets, resolving and replacing positions rather than cashing out.`;
  return `Hold the ${name} position for at least ${hold} days so the activity spans more than one snapshot window, and check the balance weekly.`;
}

/** The repeat amount: a tenth of the starting capital, so top-ups scale with the position they grow. */
function repeatAmountFor(capital: number): number {
  return Math.max(5, Math.round(capital * 0.1));
}

/** New capital the second action adds: a fresh deposit, or none when it only rotates the position. */
function secondTopupFor(p: SnapshotProtocol, capital: number): number {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('risk curator') || c.includes('capital allocator')) return 0;
  if (c.includes('lend') || c.includes('cdp')) return 0;
  if (c.includes('dex') || c.includes('liquidity')) return 0;
  if (c.includes('derivative') || c.includes('basis')) return 0;
  if (c.includes('prediction')) return 0;
  return repeatAmountFor(capital);
}

/** New capital each weekly action adds, matching what weeklyActionFor() tells the farmer to do. */
function weeklyTopupFor(p: SnapshotProtocol, capital: number): number {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('prediction')) return 10;
  if (c.includes('risk curator') || c.includes('capital allocator')) return repeatAmountFor(capital);
  if (c.includes('liquid staking') || c.includes('liquid restaking') || c.includes('restak') || c.includes('staking pool')) return repeatAmountFor(capital);
  if (c.includes('rwa')) return repeatAmountFor(capital);
  if (c.includes('btc')) return repeatAmountFor(capital);
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return 0;
  if (c.includes('dex') || c.includes('liquidity')) return 0;
  if (c.includes('yield') || c.includes('farm') || c.includes('leveraged')) return 0;
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('options') || c.includes('basis')) return 0;
  if (c.includes('stablecoin') || c.includes('dual-token')) return 0;
  if (c.includes('chain')) return 0;
  return repeatAmountFor(capital);
}

/**
 * A protocol's farm plan: six steps derived from its category, chains, TVL, age and 7-day change.
 * The plan farms on the cheapest-gas chain the protocol runs on, scales its repeat deposits to a
 * tenth of the starting capital, sets weekly minutes by how much watching the position needs, and
 * ends the hold step with a watch instruction read off the snapshot's own 7-day change.
 * Every step states its cost and its duration; no protocol name is special-cased.
 * The plan totals are summed from the same capital, gas and top-up figures the
 * steps state, so the detail view's one-line total can be checked against them:
 * gas is charged on funding, the core deposit, the second action, each weekly
 * action, and the exit; capital and top-ups stay the farmer's and come back on
 * exit, so gas is the only sunk cost.
 */
export function farmPlanFor(p: SnapshotProtocol, age: number | null): { steps: string[]; plan: FarmPlan } {
  const chain = farmChainFor(p);
  const capital = capitalFor(p);
  const gas = gasFor(chain);
  const hold = holdDaysFor(age);
  const weeks = Math.max(2, Math.round(hold / 7));
  const minutes = minutesFor(p);
  const repeat = repeatAmountFor(capital);
  const chainNote = p.chains.length > 1 ? ` (the cheapest-gas chain of its ${p.chains.length} chains)` : '';
  const steps = [
    `Create a fresh wallet for ${p.name}, fund it with $${capital} plus gas money on ${chain}${chainNote}, and keep the seed phrase offline. Cost: about $${gas} of gas to fund. Time: 10 minutes.`,
    `${coreActionFor(p, capital, chain)} Cost: $${capital} of capital plus about $${gas} of gas. Time: 15 minutes to set up.`,
    `${secondActionFor(p, chain, repeat)} Cost: about $${gas} of gas. Time: 10 minutes.`,
    `${weeklyActionFor(p, chain, repeat)}, once a week for ${weeks} weeks. Cost: about $${gas} of gas per week. Time: ${minutes} minutes per week.`,
    `${holdActionFor(p, hold, capital)} ${watchClauseFor(p)} Cost: the $${capital} stays deployed. Time: ${hold} days.`,
    `Before withdrawing, open ${p.name}'s own points or rewards page and claim only through links it publishes; never pay a fee to claim, and log every transaction hash with its date. Cost: about $${gas} of gas to claim or exit. Time: 10 minutes.`,
  ];
  const topups = secondTopupFor(p, capital) + weeklyTopupFor(p, capital) * weeks;
  const gasTotal = gas * (weeks + 4);
  return {
    steps: steps.map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s)),
    plan: {
      capital_usd: capital,
      topups_usd: topups,
      gas_per_tx_usd: gas,
      gas_total_usd: gasTotal,
      weeks,
      hold_days: hold,
      active_minutes_per_week: minutes,
      total_outlay_usd: capital + topups + gasTotal,
    },
  };
}

/** The ranked board: every rankable pre-token protocol, plus any watchlist slug the filter would miss. */
export function buildBoard(snapshot: Snapshot, stats: CategoryStats[]): BoardRow[] {
  const multipleByCategory = new Map(stats.map((s) => [s.category, s.multiple_used]));
  const watchlist = new Set(snapshot.watchlist);
  const bySlugMap = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  for (const p of snapshot.protocols) {
    if (isRankable(p)) chosen.set(p.slug, p);
  }
  for (const slug of snapshot.watchlist) {
    const p = bySlugMap.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const scored = [...chosen.values()].map((p) => {
    const age = ageDays(snapshot.as_of, p.listed_at);
    const multiple = multipleByCategory.get(p.category ?? 'Uncategorized') ?? 0;
    const { implied, growth, ageF, chainF } = impliedValueOf(p, multiple, age);
    return { p, age, multiple, implied, growth, ageF, chainF };
  });
  scored.sort((a, b) => b.implied - a.implied || bySlugAsc(a.p.slug, b.p.slug));
  return scored.map((s, i) => {
    const farm = farmPlanFor(s.p, s.age);
    return {
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    age_days: s.age,
    on_watchlist: watchlist.has(s.p.slug),
    implied_value_usd: s.implied,
    model: {
      category_multiple: s.multiple,
      growth_adjustment: s.growth,
      age_factor: s.ageF,
      chain_adjustment: s.chainF,
    },
    farm_steps: farm.steps,
    farm_plan: farm.plan,
    };
  });
}

/** Tokenized protocols shown apart from the board, largest market cap first. */
export function liveRows(snapshot: Snapshot, limit = 24): LiveRow[] {
  return snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || bySlugAsc(a.slug, b.slug))
    .slice(0, limit)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd ?? 0,
      mcap_tvl: round4((p.mcap_usd ?? 0) / Math.max(p.tvl_usd, 1)),
      change_7d: p.change_7d,
    }));
}

/** Everything the dashboard renders, computed from the snapshot in one pass. */
export function buildRadar(snapshot: Snapshot): RadarData {
  const { globalMedian, sampleSize, stats } = computeCategoryMultiples(snapshot);
  const rows = buildBoard(snapshot, stats);
  const live = liveRows(snapshot);
  const poolSize = snapshot.protocols.filter((p) => isRankable(p)).length;
  const usedCategories = new Set(rows.map((r) => r.category ?? 'Uncategorized'));
  return {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    global_median: globalMedian,
    tokenized_sample: sampleSize,
    watchlist_size: snapshot.watchlist.length,
    board_size: rows.length,
    pool_size: poolSize,
    live_total: snapshot.protocols.filter((p) => !isPreToken(p)).length,
    snapshot_total: snapshot.protocols.length,
    excluded_total: snapshot.protocols.filter((p) => isPreToken(p) && !isRankable(p)).length,
    validation: leaveOneOutValidation(snapshot),
    categories: stats.filter((s) => usedCategories.has(s.category) || s.tokenized_n > 0),
    rows,
    live,
  };
}

/** The snapshot out of a file's text, refused unless it has the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board would fail the gate, or null: coverage, ranks, order, and farm-step shape. */
export function boardIssue(rows: BoardRow[], snapshot: Snapshot): string | null {
  if (rows.length < 100 || rows.length > 4000) return `the board holds ${rows.length} rows, outside 100..4000`;
  const slugs = new Set(rows.map((r) => r.slug));
  if (slugs.size !== rows.length) return 'the board repeats a slug';
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of rows) if (!known.has(r.slug)) return `${r.slug} is not in the snapshot`;
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    if (r.rank !== i + 1) return `row ${i + 1} carries rank ${r.rank}`;
    if (i > 0 && r.implied_value_usd > rows[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
  }
  if (rows.length >= 2 && rows[0]!.implied_value_usd === rows[rows.length - 1]!.implied_value_usd) {
    return 'every row shares one implied value: not a ranking';
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
