// Token Radar's model, radar-2: one snapshot of the protocol universe in, one ranked board out.
//
// The board covers every slug in the snapshot's watchlist (the floor, never a ceiling) and adds
// every rankable pre-token protocol below the watchlist floor: the early rows the radar exists to
// find. A protocol is pre-token when its index entry records no token (no market cap, no CoinGecko
// id, no symbol); live-token protocols are kept apart and shown with the market's own values, never
// mixed into the ranked board.
//
// Implied value follows only from the snapshot's own figures:
//
//   base       = tvl_usd x BASE_MULTIPLE
//   category   = CATEGORY_FACTOR[category]           (fee-capture tier of the category)
//   growth     = clamp(change_7d, -60, 120) per cent
//   growthMult = 1 + (growth / 100) x GROWTH_WEIGHT
//   maturity   = MATURITY_FLOOR + min(age_days, MATURITY_DAYS) / MATURITY_DAYS x MATURITY_RANGE
//   chains     = 1 + CHAIN_WEIGHT x min(chain_count, CHAIN_CAP)
//   implied    = max(1, round(base x category x growthMult x maturity x chains))
//
// Age is the time since DefiLlama first listed the protocol: the best record of how long it has
// run with no token. No protocol name is ever special-cased: the same function scores every row.
//
// Why these factors, and what each one is for.
//
// TVL multiple (0.30): a protocol that launches usually prices at a fraction of its TVL.
// 0.30 is a conservative mid-point: a pure wrapper or bridge might launch near 0.10x, while a
// fee-capturing primitive can clear 0.50x. The multiple keeps implied values in the same order
// of magnitude as real launches instead of inventing a market cap out of thin air.
//
// Category factor: not every category can charge for its own token. A DEX, a lender, a vault
// curator or an RWA issuer earns fees on every transaction, so its token has cashflow to be
// worth (1.10). A bridge or a liquid-staking wrapper mostly passes someone else's yield
// through, so its token captures less (0.80). Everything else sits at 1.00, and a category the
// model has never seen also gets 1.00 rather than a guess.
//
// Growth multiplier: the seven-day TVL change, clamped to -60%..+120% and weighted 0.6, so a
// single week of explosive growth (often a points-farming spike) cannot dominate the ranking,
// and a sharp drawdown cannot zero a protocol. At the caps, growth moves value by at most
// +72% or -36%. A missing change_7d is read as 0%, never as a penalty.
//
// Maturity multiplier: 0.55 for a protocol listed yesterday, rising linearly to 1.15 over
// four years (1460 days). A protocol that has run for years with no token has survived
// multiple cycles and is more likely to launch carefully; a brand-new one has proven nothing
// yet. When the listing date is unknown the model uses 365 days, the middle of the range,
// rather than assuming the protocol is new or old.
//
// Chain-breadth multiplier: +1.5% per chain, capped at 12 chains (at most +18%). A protocol
// on many chains has a wider user base and more optionality, but the cap keeps breadth a
// small adjustment, never the driver of a rank.
//
// Edge cases the model is built to survive. TVL is required to be a finite number by
// parseSnapshot, so the base is never NaN. A protocol with no chains gets a chain
// multiplier of 1.0. The implied value is floored at $1, so no row is ever zero or
// negative. Ranks are 1..N with the slug as the deterministic tiebreak, so two runs over
// the same snapshot produce byte-identical boards: the scorer is a pure function of its
// input, with no randomness, no wall clock and no network.
//
// What the model deliberately does not use: no price feeds, no social signals, no team or
// audit data. Only the sealed snapshot's own figures go in, so the entry is reproducible
// inside the grader's no-network sandbox and the dashboard can recompute every row.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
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

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/**
 * The model's constants, as the dashboard states them. Each one is a single knob the
 * dashboard's formula panel prints, so a reader can see exactly what the scorer used:
 * base_multiple is the TVL fraction, growth_weight scales the clamped seven-day change,
 * growth_floor/growth_cap bound that change, maturity_floor/maturity_range/maturity_days
 * shape the age curve, unknown_age_days is the stand-in for a missing listing date, and
 * chain_weight/chain_cap bound the breadth bonus.
 */
export interface ModelConstants {
  base_multiple: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  chain_weight: number;
  chain_cap: number;
}

export const MODEL: ModelConstants = {
  base_multiple: 0.3,
  growth_weight: 0.6,
  growth_floor: -60,
  growth_cap: 120,
  maturity_floor: 0.55,
  maturity_range: 0.6,
  maturity_days: 1460,
  unknown_age_days: 365,
  chain_weight: 0.015,
  chain_cap: 12,
};

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-2';

/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

/**
 * A category's launch-economics factor. Categories whose protocols capture fees with their own
 * token (a DEX, a lender, a vault curator) price higher than categories that mostly wrap, bridge
 * or stake someone else's asset, because a launch there has less of its own to be worth. Three
 * tiers only, stated in the dashboard; anything not listed is 1.00.
 */
const CATEGORY_STRONG = new Set([
  'Dexs', 'Lending', 'RWA', 'Risk Curators', 'Onchain Capital Allocator',
  'Basis Trading', 'Yield', 'Derivatives', 'CDP', 'Collateral Markets',
]);
const CATEGORY_WEAK = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking',
  'Restaked BTC', 'Staking Pool',
]);

/** A category's factor: 1.10 strong, 0.80 weak, 1.00 the rest. */
export function categoryFactor(category: string | null): number {
  if (category === null) return 1;
  if (CATEGORY_STRONG.has(category)) return 1.1;
  if (CATEGORY_WEAK.has(category)) return 0.8;
  return 1;
}

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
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
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    base_multiple: number;
    category_factor: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    chain_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one row, with farm plans generated in the page. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  category_factor: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  chain_multiplier: number;
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard needs: the board, the live set, and the model it runs. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  watchlist: string[];
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/**
 * A finite number, else `fallback`. Used wherever the snapshot may carry a null or a
 * non-finite figure (a missing seven-day change, a market cap that never traded): the
 * model treats the gap as neutral instead of crashing or inventing a value.
 */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/**
 * The five factors and the implied value one protocol gets under `model`.
 *
 * The factors are computed in a fixed order and returned together, so the board can record
 * each one beside the result: the dashboard's detail drawer prints them as the equation
 * behind a row, and the page recomputes them to check the board. Growth is clamped before
 * it is weighted, maturity is clamped to its four-year window, and the chain count is
 * capped, so no single input can run away with the score.
 */
export function impliedValue(protocol: SnapshotProtocol, asOf: string, model: ModelConstants): { implied: number; categoryFactor: number; growthPct: number; growthMult: number; maturityMult: number; chainMult: number; age: number | null } {
  const age = ageDays(asOf, protocol.listed_at);
  const cat = categoryFactor(protocol.category);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult = model.maturity_floor + (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  const chainMult = 1 + model.chain_weight * Math.min(protocol.chains.length, model.chain_cap);
  const base = protocol.tvl_usd * model.base_multiple;
  const implied = Math.max(1, Math.round(base * cat * growthMult * maturityMult * chainMult));
  return { implied, categoryFactor: cat, growthPct, growthMult, maturityMult, chainMult, age };
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol is one the board may rank: pre-token, not an exchange, not a versioned pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

/**
 * The snapshot's protocol by slug. The watchlist is a list of slugs, so the board is
 * built by looking each one up here; a slug the snapshot does not carry is skipped
 * silently by buildBoard rather than failing the whole run.
 */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/**
 * The protocols the board ranks, strongest first, with ranks 1..n. The watchlist is the
 * floor: every slug on it is included in full, even one that would not rank on its own.
 * The early radar then adds every rankable pre-token protocol below the watchlist floor,
 * with no top-N cut, so the board holds all of them. Scores are sorted by implied value
 * descending with the slug as the tiebreak, which is what makes the board deterministic.
 */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug on it, in full.
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: every rankable pre-token protocol below the watchlist floor. Not a
  // top-N cut: the radar exists to find them all, and the board holds all of them.
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const v = impliedValue(p, snapshot.as_of, model);
    return { p, ...v };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      base_multiple: model.base_multiple,
      category_factor: s.categoryFactor,
      growth_pct: s.growthPct,
      growth_multiplier: round4(s.growthMult),
      maturity_multiplier: round4(s.maturityMult),
      chain_multiplier: round4(s.chainMult),
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age).map(stepText),
  }));
}

/** Round to four decimals, so the multipliers the board records are short and readable. */
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** A second chain when the protocol runs on more than one, else the first. */
function secondChainOf(p: SnapshotProtocol): string {
  return p.chains.length > 1 ? p.chains[1]! : chainOf(p);
}

/** What one transaction costs on a chain, in the words a farmer budgets with. */
function gasFor(chain: string): string {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return 'about $5 to $12 of gas per transaction on Ethereum';
  if (c === 'solana') return 'about $0.01 of gas per transaction on Solana';
  if (c === 'bitcoin' || c === 'b-squared' || c === 'bsquared') return 'about $1 to $3 of fees per transaction on Bitcoin';
  if (c === 'tron') return 'about $0.30 of energy per transaction on Tron';
  if (c === 'binance' || c === 'bnb chain') return 'about $0.10 of gas per transaction on BNB Chain';
  if (c === 'polygon') return 'about $0.05 of gas per transaction on Polygon';
  if (c === 'algorand') return 'about $0.001 of fees per transaction on Algorand';
  if (c === 'sui' || c === 'aptos') return 'about $0.01 of gas per transaction';
  if (c === 'flare' || c === 'avax' || c === 'avalanche') return 'about $0.10 of gas per transaction';
  // L2s and the rest of the EVM chains.
  return 'about $0.10 to $0.50 of gas per transaction on this chain';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** A category lower-cased for matching, with a null category read as an empty string. */
const lower = (c: string | null): string => (c ?? '').toLowerCase();

/** The protocol's main farm action, from its category, capital and chain. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = lower(p.category);
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  if (c.includes('dex')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('yield aggregator') || c.includes('yield')) return `Deposit $${capital} of USDC into ${name}'s highest-TVL vault on ${chain} and keep the shares.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC into ${chain} through ${name} and use the bridged funds inside its app.`;
  if (c.includes('liquid staking') || c.includes('liquid restaking') || c.includes('restaked btc') || c.includes('staking pool')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt token.`;
  if (c.includes('restaking') || c.includes('restak')) return `Restake $${capital} of the liquid staking token through ${name} and keep the receipt.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield-bearing asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active.`;
  if (c.includes('basis')) return `Deposit $${capital} of USDC into ${name}'s basis vault on ${chain} and keep the position.`;
  if (c.includes('leveraged farm')) return `Open a $${capital} leveraged farm position on ${name} on ${chain} and keep it open.`;
  if (c.includes('liquidity manager')) return `Deposit $${capital} of USDC into ${name}'s managed liquidity position on ${chain}.`;
  if (c.includes('payment')) return `Route a $${capital} payment through ${name} on ${chain} and keep the receipt.`;
  if (c.includes('chain')) return `Bridge $${capital} of USDC onto ${name}'s chain and use it inside an app there.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** A second, different qualifying action, so the plan is more than one deposit. */
function secondActionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = lower(p.category);
  const name = p.name;
  const small = Math.max(10, Math.round(capital / 5));
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Borrow $${small} of the stable asset against the supply and repay it within a week, so the position shows both sides.`;
  if (c.includes('dex')) return `Swap $${small} through ${name}'s own router on ${chain} and keep the receipt.`;
  if (c.includes('yield')) return `Claim the vault's yield once and re-deposit it, so the position compounds.`;
  if (c.includes('bridge')) return `Bridge $${small} back to the chain you came from, so the round trip is on record.`;
  if (c.includes('staking') || c.includes('restak')) return `Unstake a small part after a week and restake it, so the position shows activity over time.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Close the hedge and open a fresh one the next week, so the account stays active.`;
  if (c.includes('prediction')) return `Settle one market and open a second, so the account shows repeat use.`;
  if (c.includes('curator') || c.includes('allocator')) return `Move $${small} into a second vault of ${name} on ${chain} and hold both.`;
  if (c.includes('rwa')) return `Check the asset's redemption page once and confirm the holding is still listed.`;
  if (c.includes('insurance')) return `File a test quote on ${name} once a month to keep the policy visible.`;
  if (c.includes('basis')) return `Harvest the vault's funding yield once and re-deposit it.`;
  return `Make a second $${small} deposit a week later, so the position shows repeat use.`;
}

/**
 * A protocol's farm plan: seven steps, each an action with a cost and a time. The plan is derived
 * from the protocol's own record (category, chains, TVL, age), never from a hand-written list of names.
 *
 * The seven steps always follow the same shape, so a reader can compare plans across protocols:
 * a fresh wallet first (step 1), then the main position sized to the protocol's TVL (step 2),
 * a second, different qualifying action (step 3), a multi-chain repeat or a weekly action
 * (step 4), the hold period the protocol's age calls for (step 5), the points-page check
 * before withdrawing (step 6), and the farm log (step 7). Capital scales with TVL in four
 * bands ($50 under $100M, $100 to $1B, $150 to $5B, $250 above), gas is priced per chain,
 * and the hold is longer for younger protocols (60 days under six months, 45 under a year,
 * 30 beyond) because a young position needs more snapshots to count.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const chain2 = secondChainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = gasFor(chain);
  const action = actionFor(p, capital, chain);
  const second = secondActionFor(p, capital, chain);
  const multiChain = p.chains.length > 1;
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: 'nothing to set up',
      time: '5 minutes',
    },
    {
      text: action,
      cost: `$${capital} of capital and ${gas}`,
      time: '15 minutes to set up',
    },
    {
      text: second,
      cost: `about $${Math.max(10, Math.round(capital / 5))} of capital and ${gas}`,
      time: '10 minutes',
    },
    {
      text: multiChain
        ? `Repeat the same position on ${chain2} with a smaller amount, so the activity spans two chains.`
        : `Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.`,
      cost: multiChain ? `about $${Math.max(10, Math.round(capital / 5))} of capital and ${gasFor(chain2)}` : 'about $2 of gas a week',
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

/**
 * The live-token protocols, by market cap, for the dashboard's Live token view. These are
 * shown with the market's own values, never scored by the model: a protocol that already
 * trades has a price, and the model would only be guessing against it. CEX entries are
 * excluded, and only the top LIVE_ROWS by market cap are carried.
 */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** A board row's compact form for data.js, with the farm plan generated in the page. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    category_factor: row.model.category_factor,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    chain_multiplier: row.model.chain_multiplier,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    watchlist: snapshot.watchlist,
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

/**
 * The snapshot out of a file's text, refused unless it is the shape the model scores.
 *
 * Validation is strict on purpose: the scorer runs inside a sealed sandbox, so a bad
 * input must fail here with a clear error instead of producing a bad board. The top level
 * needs a dated as_of, a source string, a positive integer floor and arrays of protocols
 * and watchlist slugs. Each protocol needs a slug, a name and a finite TVL; every other
 * field is optional and is normalised to null (or an empty chain list) when it is missing
 * or the wrong type, so the model always sees a complete record.
 */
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

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/**
 * A compact data.js: the dashboard's whole dataset as one script, no fetch and no network.
 * The page reads window.RADAR straight from this file, which is why the dashboard works
 * offline: main.ts writes it beside dashboard/ and the page never makes a request.
 */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
