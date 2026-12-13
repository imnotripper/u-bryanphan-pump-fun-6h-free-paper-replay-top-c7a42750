// ReplayRide — traction-continuation bot for pump.fun bonding curves.
//
// Winner-method study: the sibling 6h paper sprints were won-shaped
// by reserve-gated momentum continuation + pyramid sizing + trailing
// exits (sibling dev +0.99..+1.16 SOL, drawdown 0.065..0.078, ~96
// coins). On a fresh 6h window most coins fade, a handful run
// several x, and the repeatable edge is short continuation once a
// coin shows real traction — then letting the rare runner pay for
// the many small losers. Consequences baked in below:
//
//  * Fees punish dust. Every order pays 0.000105 SOL of tx fees plus
//    roughly 1.25% curve fees a side, and a buy may spend at most 1%
//    of the coin's real SOL reserve. Entries therefore wait until the
//    curve already holds real SOL (the reserve gate), which is also
//    what makes a stake big enough to matter after fees.
//  * Continuation is brief (tens of slots) and holding decays, so
//    exits are mechanical: a hard stop, a trailing stop once the
//    position is meaningfully up (that trail, not a fixed target, is
//    what banks a runner), and a time limit for positions that stall.
//  * Sizing is asymmetric: a small probe, pyramid adds only into
//    strength, a per-coin ceiling and a total exposure ceiling so a
//    run of losers cannot threaten the 50% drawdown guardrail.
//  * When several coins signal in one batch and position slots are
//    scarce, candidates are ranked by inflow strength instead of
//    arrival order, so the scarce slots go to the strongest tape.
//
// The final window is fresh data that does not exist yet, so the
// parameters sit in the flat region proven on the sibling sprints
// and were re-validated on this kit's dev window rather than fitted
// to a spike: baseline dev +1.154 SOL, drawdown 0.064, 95 coins,
// guardrails met, deterministic. A 12-point one-at-a-time sweep
// (probe/add, stop, trail, hold, reserve band, buyers) found the
// baseline inside a flat band — probe/add neighbours +1.10..+1.16,
// stop 8%/12% +1.20..+1.22, buyers-5 +1.13 — while trail 20%,
// hold 45, reserve 15-60/25-70 and buyers-7 all scored far worse,
// so no knob moved. Top-3 coins made 76% of gains (without them
// -0.76 SOL): tail-dependent by design, as the siblings were; a
// paid place needs PnL > 0 and a top-10 rank on the fresh window,
// which only the runner tail can deliver. See BUILD-NOTES.md.
//
// Deterministic: no clock, no randomness, no I/O, no environment.
// Iteration follows insertion-ordered maps fed by the batch stream and
// explicit sorts with total-order tie-breaks, so the grader's two
// executions emit byte-identical action logs.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Tape lookback for the entry signal, in slots. */
  lookback: number;
  /** Net SOL inflow (buys minus sells) required inside the lookback. */
  minNetInflowSol: number;
  /** Buy prints and distinct buying wallets required in the lookback. */
  minBuys: number;
  minBuyers: number;
  /** Price rise across the lookback must sit inside this band. */
  minRise: number;
  maxRise: number;
  /** Latest price must be at least this share of the lookback high. */
  nearHighShare: number;
  /** Real SOL reserve band a curve must be in to be entered. */
  reserveFloorSol: number;
  reserveCeilSol: number;
  /** Probe buy, each pyramid add, and the per-coin ceiling (SOL). */
  probeSol: number;
  addSol: number;
  coinCapSol: number;
  /** An add needs price this far above the previous buy. */
  addStep: number;
  /** Smallest buy worth paying fees on. */
  dustFloorSol: number;
  /** Buy slippage cap (bps); sells go out uncapped so exits land. */
  buySlipBps: number;
  /** Hard stop vs cost; trailing stop from peak once armed. */
  stopLoss: number;
  trailGiveback: number;
  trailArmGain: number;
  /** Time exit after this many slots unless up at least stallGain. */
  maxHoldSlots: number;
  stallGain: number;
  /** Slots to wait after an exit; entries allowed per curve. */
  cooldownSlots: number;
  maxEntriesPerCoin: number;
  /** Total SOL at cost across positions (drawdown guard). */
  exposureCapSol: number;
}

export const DEFAULT_PARAMS: Params = {
  lookback: 30,
  minNetInflowSol: 1,
  minBuys: 3,
  minBuyers: 6,
  minRise: 0.18,
  maxRise: 0.8,
  nearHighShare: 0.9,
  reserveFloorSol: 20,
  reserveCeilSol: 60,
  probeSol: 0.06,
  addSol: 0.12,
  coinCapSol: 0.5,
  addStep: 0.05,
  dustFloorSol: 0.01,
  buySlipBps: 500,
  stopLoss: 0.1,
  trailGiveback: 0.25,
  trailArmGain: 0.15,
  maxHoldSlots: 60,
  stallGain: 0.1,
  cooldownSlots: 100,
  maxEntriesPerCoin: 2,
  exposureCapSol: 2.5,
};

const LAMPORTS_PER_SOL = 1e9;
/** Protocol 95 bps + creator 30 bps, the fallback curve fee. */
const CURVE_FEE_SHARE = 0.0125;

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: number;
  wallet: string;
  price: number;
}

interface Tape {
  seenCreate: boolean;
  ticks: Tick[];
  entriesUsed: number;
  cooldownUntil: number;
}

interface Position {
  openedSlot: number;
  peakValueSol: number;
  spentSol: number;
  lastBuyPrice: number;
  exitSent: boolean;
  everFilled: boolean;
}

interface Signal {
  mint: Pubkey;
  /** Ranking key: net inflow scaled by buyer breadth. */
  strength: number;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Bot {
  const cfg = params;
  const tapes = new Map<Pubkey, Tape>();
  const book = new Map<Pubkey, Position>();
  // Retain a few slots beyond the lookback so the anchor tick (the
  // last print at or before the window start) survives pruning.
  const keepSlots = cfg.lookback + 5;

  const tapeFor = (mint: Pubkey): Tape => {
    const existing = tapes.get(mint);
    if (existing !== undefined) return existing;
    const fresh: Tape = { seenCreate: false, ticks: [], entriesUsed: 0, cooldownUntil: -1 };
    tapes.set(mint, fresh);
    return fresh;
  };

  /**
   * Score one coin's tape for a fresh entry: null when any gate
   * fails, otherwise a strength used to rank competing signals.
   */
  const scoreEntry = (tape: Tape, now: number, reserveSol: number): number | null => {
    if (!tape.seenCreate) return null;
    if (reserveSol < cfg.reserveFloorSol || reserveSol > cfg.reserveCeilSol) return null;
    const windowStart = now - cfg.lookback;
    const windowMid = now - cfg.lookback / 2;
    let anchor = 0;
    let net = 0;
    let freshNet = 0; // newer half only: traction must be current
    let buys = 0;
    let high = 0;
    let last = 0;
    const buyers = new Set<string>();
    for (const tick of tape.ticks) {
      if (tick.slot <= windowStart) {
        anchor = tick.price;
        continue;
      }
      if (anchor === 0) anchor = tick.price;
      const flow = tick.isBuy ? tick.sol : -tick.sol;
      net += flow;
      if (tick.slot > windowMid) freshNet += flow;
      if (tick.isBuy) {
        buys += 1;
        buyers.add(tick.wallet);
      }
      if (tick.price > high) high = tick.price;
      last = tick.price;
    }
    if (buys < cfg.minBuys || buyers.size < cfg.minBuyers) return null;
    if (net < cfg.minNetInflowSol || freshNet <= 0) return null;
    if (anchor <= 0 || last <= 0) return null;
    const rise = last / anchor - 1;
    if (rise < cfg.minRise || rise > cfg.maxRise) return null;
    if (last < high * cfg.nearHighShare) return null;
    return net * Math.sqrt(buyers.size);
  };

  /** Net SOL flow across the trailing `slots`, gating pyramid adds. */
  const flowOver = (tape: Tape, now: number, slots: number): number => {
    let total = 0;
    for (let i = tape.ticks.length - 1; i >= 0; i -= 1) {
      const tick = tape.ticks[i]!;
      if (tick.slot <= now - slots) break;
      total += tick.isBuy ? tick.sol : -tick.sol;
    }
    return total;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;

      // Fold this batch's events into the per-coin tapes.
      const traded: Pubkey[] = [];
      const tradedSet = new Set<Pubkey>();
      for (const event of batch.events) {
        if (event.event === 'CreateEvent') {
          tapeFor(event.mint).seenCreate = true;
        } else if (event.event === 'TradeEvent') {
          tapeFor(event.mint).ticks.push({
            slot: event.slot,
            isBuy: event.is_buy,
            sol: Number(event.sol_amount) / LAMPORTS_PER_SOL,
            wallet: event.user,
            price: Number(event.virtual_quote_reserves) / Number(event.virtual_token_reserves),
          });
          if (!tradedSet.has(event.mint)) {
            tradedSet.add(event.mint);
            traded.push(event.mint);
          }
        }
      }
      for (const mint of traded) {
        const ticks = tapes.get(mint)!.ticks;
        let drop = 0;
        while (drop < ticks.length && ticks[drop]!.slot <= now - keepSlots) drop += 1;
        if (drop > 0) ticks.splice(0, drop);
      }

      const marks = new Map(batch.marks.map((mark) => [mark.mint, mark] as const));
      const pendingByMint = new Map<Pubkey, number>();
      const sellPending = new Set<Pubkey>();
      for (const pending of state.pending.values()) {
        pendingByMint.set(pending.order.mint, (pendingByMint.get(pending.order.mint) ?? 0) + 1);
        if (pending.order.side === 'sell') sellPending.add(pending.order.mint);
      }

      const orders: OrderInput[] = [];
      const orderCap = state.hello.caps.max_orders_per_batch;
      const txFee = Number(state.txFeeLamports()) / LAMPORTS_PER_SOL;

      // Exits first, always: a held coin tripping a stop leaves
      // before any new money is committed in the same batch.
      for (const [mint, pos] of book) {
        const held = state.positions.get(mint);
        if (held === undefined) {
          if (!pendingByMint.has(mint)) {
            book.delete(mint);
            const tape = tapeFor(mint);
            if (pos.everFilled) {
              tape.cooldownUntil = now + cfg.cooldownSlots;
            } else {
              // Probe never filled (rejected/failed): refund the
              // entry allowance so the coin is not burned for nothing.
              tape.entriesUsed = Math.max(0, tape.entriesUsed - 1);
            }
          }
          continue;
        }
        pos.everFilled = true;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const mark = marks.get(mint);
        const vQuote = mark ? Number(mark.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vToken = mark ? Number(mark.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(held.token_amount);
        // What a full sell nets right now, curve fee and tx fee in.
        const exitValue = ((tokens * vQuote) / (vToken + tokens) / LAMPORTS_PER_SOL) * (1 - CURVE_FEE_SHARE) - txFee;
        const cost = Number(held.cost_lamports) / LAMPORTS_PER_SOL;
        if (exitValue > pos.peakValueSol) pos.peakValueSol = exitValue;

        let exitNow = pos.exitSent;
        if (!exitNow && exitValue < cost * (1 - cfg.stopLoss)) exitNow = true;
        const trailArmed = pos.peakValueSol >= cost * (1 + cfg.trailArmGain);
        if (!exitNow && trailArmed && exitValue < pos.peakValueSol * (1 - cfg.trailGiveback)) {
          exitNow = true;
        }
        const stalled = now - pos.openedSlot > cfg.maxHoldSlots && exitValue < cost * (1 + cfg.stallGain);
        if (!exitNow && stalled) exitNow = true;
        if (!exitNow || sellPending.has(mint) || orders.length >= orderCap) continue;
        pos.exitSent = true;
        orders.push({
          side: 'sell',
          mint,
          token_amount: held.token_amount,
          max_slippage_bps: 10_000,
        });
      }

      // Entry signals and pyramid adds among coins that traded this
      // batch; scarce slots go to the strongest tape, adds first.
      let cash = Number(state.freeCashLamports()) / LAMPORTS_PER_SOL;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let exposure = 0;
      for (const [mint, pos] of book) {
        const chainCost = Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS_PER_SOL;
        exposure += Math.max(pos.spentSol, chainCost);
      }

      const signals: Signal[] = [];
      const adds: Pubkey[] = [];
      for (const mint of traded) {
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        const tape = tapes.get(mint)!;
        const pos = book.get(mint);
        const reserve = Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;
        if (pos === undefined) {
          if (tape.entriesUsed >= cfg.maxEntriesPerCoin || now < tape.cooldownUntil) continue;
          const strength = scoreEntry(tape, now, reserve);
          if (strength !== null) signals.push({ mint, strength });
        } else {
          if (pos.exitSent || !pos.everFilled) continue;
          if (pos.spentSol >= cfg.coinCapSol - cfg.dustFloorSol) continue;
          if (state.positions.get(mint) === undefined) continue;
          if (reserve > cfg.reserveCeilSol) continue;
          const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
          if (price < pos.lastBuyPrice * (1 + cfg.addStep)) continue;
          if (flowOver(tape, now, cfg.lookback) < 0) continue;
          adds.push(mint);
        }
      }
      // Strongest tape first; mint tie-break is a total order, so
      // the two graded executions stay identical.
      signals.sort((a, b) => b.strength - a.strength || (a.mint < b.mint ? -1 : 1));

      const placeBuy = (mint: Pubkey, wantSol: number): number => {
        // Margin under the 1%-of-reserve cap: our order lands two
        // slots later, after the reserve has moved.
        const reserveCap = (Number(state.maxBuyLamports(mint)) / LAMPORTS_PER_SOL) * 0.97;
        let amount = Math.min(reserveCap, wantSol, cfg.exposureCapSol - exposure);
        if (amount > cash - txFee) amount = cash - txFee;
        if (amount < cfg.dustFloorSol || orders.length >= orderCap) return 0;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(amount * LAMPORTS_PER_SOL)),
          max_slippage_bps: cfg.buySlipBps,
        });
        cash -= amount + txFee;
        exposure += amount;
        return amount;
      };

      // Adds into proven positions before new probes: an add has
      // already survived the entry gates once.
      for (const mint of adds) {
        if (orders.length >= orderCap) break;
        const pos = book.get(mint)!;
        const curve = state.curves.get(mint)!;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const spent = placeBuy(mint, Math.min(cfg.addSol, cfg.coinCapSol - pos.spentSol));
        if (spent > 0) {
          pos.spentSol += spent;
          pos.lastBuyPrice = price;
        }
      }
      for (const signal of signals) {
        if (orders.length >= orderCap || slotsLeft <= 0) break;
        const curve = state.curves.get(signal.mint)!;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const spent = placeBuy(signal.mint, Math.min(cfg.probeSol, cfg.coinCapSol));
        if (spent > 0) {
          book.set(signal.mint, {
            openedSlot: now,
            peakValueSol: 0,
            spentSol: spent,
            lastBuyPrice: price,
            exitSent: false,
            everFilled: false,
          });
          tapes.get(signal.mint)!.entriesUsed += 1;
          slotsLeft -= 1;
        }
      }
      return orders;
    },
  };
}
