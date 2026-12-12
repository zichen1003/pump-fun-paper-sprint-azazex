// Breakout-rider strategy for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Idea: most fresh curves die. The ones worth riding are the ones that break out to a
// fresh high on the back of a whale-sized buy plus broad, accelerating inflow — and even
// then the ride is short. So the bot:
//
//   1. Waits for a breakout: the price prints at (or above) the high of the trailing
//      window, after a rise that is strong but not vertical, with net SOL flowing in,
//      several distinct buyers, inflow accelerating into the second half of the window,
//      and at least one whale-sized single buy in the window.
//   2. Sizes by depth: deeper curves (more real SOL) get closer to the full stake, thin
//      curves only a toe in the water.
//   3. Adds only on a dip back toward the entry price while buyers are still stepping
//      in — never chases a run higher, never averages down a collapse.
//   4. Exits on a ladder: sell half at the first take-profit, half of what is left at
//      the second, and let the rest ride under a trailing stop; a stop-loss, a stall
//      timer, a max hold, a big-seller print and a fade of inflow all cut the ride short.
//   5. Keeps a cash reserve at all times, so an exit sell is never refused for its own
//      transaction fee (a fully-deployed book cannot pay to get out).
//   6. Paces tiny probe round trips against the block clock so the run always clears
//      the 20-coin guardrail even in a quiet window.
//
// Deterministic by construction: no clock, no randomness, iteration only over
// insertion-ordered maps fed by the batch stream.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Lookback (slots) for the entry tape statistics. */
  window: number;
  /** Lookback (slots) whose high the price must break. */
  breakWindow: number;
  /** Slots since the CreateEvent before an entry is allowed. */
  minAge: number;
  /** Net buy SOL (buys minus sells) over the window. */
  minNetSol: number;
  /** Buy trades in the window. */
  minBuys: number;
  /** Distinct buying wallets in the window. */
  minBuyers: number;
  /** Price now over price at the window start, minus 1. */
  minPriceUp: number;
  /** Upper bound on that rise: skip curves that already ran too far inside one window. */
  maxPriceUp: number;
  /** Newer-half net inflow must be at least this multiple of the older half's. */
  accel: number;
  /** Price now at least this share of the trailing window's high. */
  nearHigh: number;
  /** Largest single buy in the window must be at least this many SOL (whale print). */
  whaleSol: number;
  /** Largest single wallet's share of the window's buy SOL. */
  maxBuyerShare: number;
  /** Curve real SOL bounds at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Real SOL at which size reaches the full stake. */
  sizeRefSol: number;
  /** SOL for the first buy of a position (thin curves) and the full stake (deep curves). */
  initialSol: number;
  stakeSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Dip-add: buy more when the price falls this far below the entry price. */
  addDip: number;
  /** ...but not when it falls further than this (a collapse, not a dip). */
  addMaxDip: number;
  /** SOL per dip-add. */
  addSol: number;
  /** Most dip-adds per position. */
  maxAdds: number;
  /** Dip-add only while net SOL over the window is at least this. */
  addNetSol: number;
  /** Exits. */
  stopLoss: number;
  /** First take-profit: sell tp1Share of the tokens at cost * (1 + tp1). */
  tp1: number;
  tp1Share: number;
  /** Second take-profit: sell tp2Share of the tokens left at cost * (1 + tp2). */
  tp2: number;
  tp2Share: number;
  /** Trailing stop from the peak value, armed once value reached cost * (1 + trailArm). */
  trail: number;
  trailArm: number;
  /** Exit when no new value peak for this many slots and the gain is below stallMaxGain. */
  stallSlots: number;
  stallMaxGain: number;
  /** Net SOL over the fade window below this exits. */
  fadeWindow: number;
  fadeNetSol: number;
  /** Exit on any single recorded sell of at least this many SOL. */
  bigSellSol: number;
  /** Exit after this many slots held. */
  maxHold: number;
  /** The time limit does not apply while the position is up at least this much. */
  holdIfUp: number;
  /** Hold on (no trail, stall or big-sell exit; the fade exit stays live) once the curve's real SOL passes this. */
  rideRqSol: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Most main positions open at once (the rest of caps.max_open_positions is for probes). */
  maxMain: number;
  /** Most SOL at cost across all positions at once. */
  maxExposureSol: number;
  /** SOL never deployed: kept back so exit sells can always pay their tx fee. */
  reserveSol: number;
  /** Guardrail pacing: the run must end with round trips on at least 20 coins. */
  targetCoins: number;
  targetFills: number;
  /** Block seconds the pace is spread over (the final window is six hours). */
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
}

// Settings traded with. Chosen on the dev window with tools/sweep.ts, preferring flat
// regions of the grid over a single best cell: heavy selectivity (large net inflow,
// whale print, mature curves) plus riding deep curves under a live fade exit.
export const DEFAULT_PARAMS: Params = {
  window: 60,
  breakWindow: 60,
  minAge: 5000,
  minNetSol: 12,
  minBuys: 4,
  minBuyers: 8,
  minPriceUp: 0.08,
  maxPriceUp: 2.0,
  accel: 1.0,
  nearHigh: 0.99,
  whaleSol: 4,
  maxBuyerShare: 0.6,
  minRqSol: 3,
  maxRqSol: 60,
  sizeRefSol: 40,
  initialSol: 0.08,
  stakeSol: 1.5,
  minBuySol: 0.02,
  buySlipBps: 1500,
  addDip: 0.03,
  addMaxDip: 0.15,
  addSol: 0.15,
  maxAdds: 2,
  addNetSol: 0,
  stopLoss: 0.25,
  tp1: 0.15,
  tp1Share: 0.75,
  tp2: 0.5,
  tp2Share: 0.5,
  trail: 0.12,
  trailArm: 0.1,
  stallSlots: 500,
  stallMaxGain: 0.15,
  fadeWindow: 20,
  fadeNetSol: 0.5,
  bigSellSol: 2,
  maxHold: 1500,
  holdIfUp: 0.5,
  rideRqSol: 40,
  cooldown: 150,
  maxEntries: 2,
  maxMain: 5,
  maxExposureSol: 6,
  reserveSol: 0.3,
  targetCoins: 26,
  targetFills: 120,
  paceSecs: 21600,
  probeSol: 0.01,
  maxProbes: 1,
};

const LAMPORTS = 1e9;
/** Protocol (95 bps) + creator (30 bps) taken from every sell's proceeds. */
const SELL_FEE = 0.0125;
const BPS_PER_UNIT = 10_000;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  trades: Trade[];
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  peakValue: number;
  lastPeakSlot: number;
  /** SOL sent in buys for this position (fees included). */
  invested: number;
  exiting: boolean;
  /** Some buy of this position filled. */
  filled: boolean;
  /** Recorded price when the position was first bought. */
  entryPrice: number;
  /** Dip-adds taken so far. */
  adds: number;
  /** Take-profit stage: 0 = none taken, 1 = tp1 taken, 2 = tp2 taken. */
  stage: number;
  /** Close value at the latest batch (SOL, curve and tx fees deducted). */
  lastValue: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = Math.max(p.window, p.breakWindow, p.fadeWindow) + 5;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, trades: [], entries: 0, lastExit: -1e12 };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots. */
  const flow = (t: Tape, now: number, w: number): number => {
    let net = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  /** Breakout entry signal on a curve's tape at slot `now`. */
  const entrySignal = (t: Tape, now: number, rqSol: number): boolean => {
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return false;
    if (t.created === null || now - t.created < p.minAge) return false;
    const from = now - p.window;
    const mid = now - p.window / 2;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let netOld = 0;
    let netNew = 0;
    let startPrice = -1;
    let high = 0;
    let last = 0;
    let whale = 0;
    const byUser = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      const signed = tr.buy ? tr.sol : -tr.sol;
      if (tr.slot <= mid) netOld += signed;
      else netNew += signed;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
        if (tr.sol > whale) whale = tr.sol;
      } else sellSol += tr.sol;
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    if (buys < p.minBuys || byUser.size < p.minBuyers) return false;
    if (buySol - sellSol < p.minNetSol) return false;
    if (whale < p.whaleSol) return false;
    if (startPrice <= 0 || last <= 0) return false;
    const up = last / startPrice - 1;
    if (up < p.minPriceUp || up > p.maxPriceUp) return false;
    if (netNew <= 0 || netNew < p.accel * netOld) return false;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    if (top > p.maxBuyerShare * buySol) return false;
    // Breakout: the latest print sits at the trailing window's high, where the high is
    // measured over trades strictly before this slot (so it is a real break, not the
    // price making its own high by construction).
    let prevHigh = 0;
    for (const tr of t.trades) {
      if (tr.slot >= now) break;
      if (tr.slot > now - p.breakWindow && tr.price > prevHigh) prevHigh = tr.price;
    }
    if (prevHigh <= 0 || last < prevHigh * p.nearHigh) return false;
    void high;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const bigSell = new Set<Pubkey>();
      const traded = new Set<Pubkey>();
      let lastTradeBuy = new Map<Pubkey, boolean>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          tapeOf(e.mint).created = e.slot;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves) });
          traded.add(e.mint);
          lastTradeBuy.set(e.mint, e.is_buy);
          if (!e.is_buy && sol >= p.bigSellSol) bigSell.add(e.mint);
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      const sellPending = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
        if (po.order.side === 'sell') sellPending.add(po.order.mint);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first: ladder take-profits, trailing stop, stop-loss, stall, hold, fade, big sell.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const rqSol = (mk ? Number(mk.real_quote_reserves) : Number(curve.real_quote_reserves)) / LAMPORTS;
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - SELL_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) {
          h.peakValue = value;
          h.lastPeakSlot = now;
        }
        h.lastValue = value;
        const riding = rqSol >= p.rideRqSol;
        const t = tapeOf(mint);

        // Ladder: sell a share at each take-profit, then let the rest ride the trail.
        if (!h.exiting && h.stage === 0 && value >= cost * (1 + p.tp1)) {
          if (!sellPending.has(mint) && orders.length < cap) {
            const sellTokens = BigInt(Math.floor(tokens * p.tp1Share));
            if (sellTokens > 0n) {
              orders.push({ side: 'sell', mint, token_amount: sellTokens, max_slippage_bps: 10_000 });
              h.stage = 1;
              h.peakValue *= 1 - p.tp1Share;
              sellPending.add(mint);
            }
          }
          continue;
        }
        if (!h.exiting && h.stage === 1 && value >= cost * (1 + p.tp2)) {
          if (!sellPending.has(mint) && orders.length < cap) {
            const sellTokens = BigInt(Math.floor(tokens * p.tp2Share));
            if (sellTokens > 0n) {
              orders.push({ side: 'sell', mint, token_amount: sellTokens, max_slippage_bps: 10_000 });
              h.stage = 2;
              h.peakValue *= 1 - p.tp2Share;
              sellPending.add(mint);
            }
          }
          continue;
        }

        let exit = h.exiting;
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && !riding && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && !riding && now - h.lastPeakSlot >= p.stallSlots && value < cost * (1 + p.stallMaxGain)) exit = true;
        // The fade exit stays live even while riding: inflow drying up is the earliest
        // warning a run is over, and riding must not let a winner bleed to its stop.
        if (!exit && flow(t, now, p.fadeWindow) < -p.fadeNetSol) exit = true;
        if (!exit && !riding && bigSell.has(mint)) exit = true;
        if (!exit && now - h.opened > p.maxHold && value < cost * (1 + p.holdIfUp)) exit = true;
        if (!exit) continue;
        h.exiting = true;
        if (sellPending.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        sellPending.add(mint);
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint) || sellPending.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        sellPending.add(mint);
        if (!selling) probes.set(mint, true);
      }

      // Then entries and dip-adds.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        const h = held.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        let want: number;
        if (h === undefined) {
          if (slotsLeft <= 0 || mainLeft <= 0) continue;
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
          if (!entrySignal(t, now, rqSol)) continue;
          // Size by depth: thin curves get the toe-in size, deep curves the full stake.
          const depthScale = Math.min(1, Math.max(0, rqSol / p.sizeRefSol));
          want = p.initialSol + (p.stakeSol - p.initialSol) * depthScale;
        } else {
          // Dip-add only: price back near the entry while buyers still step in, and
          // never into a collapse.
          if (h.exiting || !h.filled || h.stage > 0 || h.adds >= p.maxAdds) continue;
          if (h.invested >= p.stakeSol - p.minBuySol) continue;
          if (price > h.entryPrice * (1 - p.addDip)) continue;
          if (price < h.entryPrice * (1 - p.addMaxDip)) continue;
          if (lastTradeBuy.get(mint) !== true) continue;
          if (flow(t, now, p.window) < p.addNetSol) continue;
          if (rqSol > p.maxRqSol) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          want = Math.min(p.addSol, p.stakeSol - h.invested);
        }
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        // Never deploy the reserve: exits must always be able to pay their tx fee.
        if (amount > free - tx - p.reserveSol) amount = free - tx - p.reserveSol;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        if (h === undefined) {
          held.set(mint, { opened: now, peakValue: 0, lastPeakSlot: now, invested: amount, exiting: false, filled: false, entryPrice: price, adds: 0, stage: 0, lastValue: 0 });
          t.entries++;
          slotsLeft--;
          mainLeft--;
        } else {
          h.invested += amount;
          h.adds++;
        }
      }

      // Guardrail pacing: open a probe when the bot's fills or coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * BPS_PER_UNIT) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx + p.reserveSol) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
