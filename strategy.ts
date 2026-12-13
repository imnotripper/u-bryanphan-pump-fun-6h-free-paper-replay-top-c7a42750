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

const LAMPORTS = 1e9;
/** Protocol 95 bps + creator 30 bps, the fallback curve fee. */
const CURVE_FEE = 0.0125;

interface Print {
  slot: number;
  isBuy: boolean;
  sol: number;
  wallet: string;
  price: number;
}

interface CoinTape {
  seenCreate: boolean;
  prints: Print[];
  entriesUsed: number;
  cooldownUntil: number;
}

interface BookEntry {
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
  const p = params;
  const tapes = new Map<Pubkey, CoinTape>();
  const book = new Map<Pubkey, BookEntry>();
  // Keep a little history before the lookback so the anchor price (the
  // last print at or before the window start) survives pruning.
  const keepSlots = p.lookback + 5;

  const tapeFor = (mint: Pubkey): CoinTape => {
    let tape = tapes.get(mint);
    if (tape === undefined) {
      tape = { seenCreate: false, prints: [], entriesUsed: 0, cooldownUntil: -1 };
      tapes.set(mint, tape);
    }
    return tape;
  };

  /**
   * Score a coin's tape for a fresh entry. Returns null when any gate
   * fails; otherwise a strength used to rank competing signals.
   */
  const entrySignal = (tape: CoinTape, now: number, reserveSol: number): number | null => {
    if (!tape.seenCreate) return null;
    if (reserveSol < p.reserveFloorSol || reserveSol > p.reserveCeilSol) return null;
    const windowStart = now - p.lookback;
    const windowMid = now - p.lookback / 2;
    let anchorPrice = 0;
    let netInflow = 0;
    let freshInflow = 0; // newer half only: traction must be current
    let buyCount = 0;
    let highPrice = 0;
    let lastPrice = 0;
    const buyers = new Set<string>();
    for (const print of tape.prints) {
      if (print.slot <= windowStart) {
        anchorPrice = print.price;
        continue;
      }
      if (anchorPrice === 0) anchorPrice = print.price;
      const signed = print.isBuy ? print.sol : -print.sol;
      netInflow += signed;
      if (print.slot > windowMid) freshInflow += signed;
      if (print.isBuy) {
        buyCount += 1;
        buyers.add(print.wallet);
      }
      if (print.price > highPrice) highPrice = print.price;
      lastPrice = print.price;
    }
    if (buyCount < p.minBuys || buyers.size < p.minBuyers) return null;
    if (netInflow < p.minNetInflowSol || freshInflow <= 0) return null;
    if (anchorPrice <= 0 || lastPrice <= 0) return null;
    const rise = lastPrice / anchorPrice - 1;
    if (rise < p.minRise || rise > p.maxRise) return null;
    if (lastPrice < highPrice * p.nearHighShare) return null;
    return netInflow * Math.sqrt(buyers.size);
  };

  /** Net SOL flow over the trailing `slots`, for pyramid-add gating. */
  const recentFlow = (tape: CoinTape, now: number, slots: number): number => {
    let net = 0;
    for (let i = tape.prints.length - 1; i >= 0; i -= 1) {
      const print = tape.prints[i]!;
      if (print.slot <= now - slots) break;
      net += print.isBuy ? print.sol : -print.sol;
    }
    return net;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;

      // Fold this batch's events into the tapes.
      const tradedNow: Pubkey[] = [];
      const tradedSet = new Set<Pubkey>();
      for (const event of batch.events) {
        if (event.event === 'CreateEvent') {
          tapeFor(event.mint).seenCreate = true;
        } else if (event.event === 'TradeEvent') {
          tapeFor(event.mint).prints.push({
            slot: event.slot,
            isBuy: event.is_buy,
            sol: Number(event.sol_amount) / LAMPORTS,
            wallet: event.user,
            price: Number(event.virtual_quote_reserves) / Number(event.virtual_token_reserves),
          });
          if (!tradedSet.has(event.mint)) {
            tradedSet.add(event.mint);
            tradedNow.push(event.mint);
          }
        }
      }
      for (const mint of tradedNow) {
        const prints = tapes.get(mint)!.prints;
        let drop = 0;
        while (drop < prints.length && prints[drop]!.slot <= now - keepSlots) drop += 1;
        if (drop > 0) prints.splice(0, drop);
      }

      const marks = new Map(batch.marks.map((mark) => [mark.mint, mark] as const));
      const pendingCount = new Map<Pubkey, number>();
      const sellPending = new Set<Pubkey>();
      for (const pending of state.pending.values()) {
        pendingCount.set(pending.order.mint, (pendingCount.get(pending.order.mint) ?? 0) + 1);
        if (pending.order.side === 'sell') sellPending.add(pending.order.mint);
      }

      const orders: OrderInput[] = [];
      const orderCap = state.hello.caps.max_orders_per_batch;
      const txFeeSol = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first, always: a held coin that trips a stop leaves
      // before any new money is committed in the same batch.
      for (const [mint, entry] of book) {
        const holding = state.positions.get(mint);
        if (holding === undefined) {
          if (!pendingCount.has(mint)) {
            book.delete(mint);
            const tape = tapeFor(mint);
            if (entry.everFilled) {
              tape.cooldownUntil = now + p.cooldownSlots;
            } else {
              // The probe never filled (rejected/failed): refund the
              // entry allowance so the coin is not burned for nothing.
              tape.entriesUsed = Math.max(0, tape.entriesUsed - 1);
            }
          }
          continue;
        }
        entry.everFilled = true;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const mark = marks.get(mint);
        const virtualQuote = mark ? Number(mark.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const virtualToken = mark ? Number(mark.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(holding.token_amount);
        // What a full sell would net right now, curve fee and tx fee in.
        const exitValueSol = ((tokens * virtualQuote) / (virtualToken + tokens) / LAMPORTS) * (1 - CURVE_FEE) - txFeeSol;
        const costSol = Number(holding.cost_lamports) / LAMPORTS;
        if (exitValueSol > entry.peakValueSol) entry.peakValueSol = exitValueSol;

        let shouldExit = entry.exitSent;
        if (!shouldExit && exitValueSol < costSol * (1 - p.stopLoss)) shouldExit = true;
        if (
          !shouldExit &&
          entry.peakValueSol >= costSol * (1 + p.trailArmGain) &&
          exitValueSol < entry.peakValueSol * (1 - p.trailGiveback)
        ) {
          shouldExit = true;
        }
        if (!shouldExit && now - entry.openedSlot > p.maxHoldSlots && exitValueSol < costSol * (1 + p.stallGain)) {
          shouldExit = true;
        }
        if (!shouldExit || sellPending.has(mint) || orders.length >= orderCap) continue;
        entry.exitSent = true;
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: 10_000,
        });
      }

      // Gather entry candidates and pyramid adds among coins that
      // traded this batch, then spend scarce slots on the strongest.
      let freeSol = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let exposureSol = 0;
      for (const [mint, entry] of book) {
        const chainCost = Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS;
        exposureSol += Math.max(entry.spentSol, chainCost);
      }

      const candidates: Signal[] = [];
      const adds: Pubkey[] = [];
      for (const mint of tradedNow) {
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete || pendingCount.has(mint)) continue;
        const tape = tapes.get(mint)!;
        const entry = book.get(mint);
        const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (entry === undefined) {
          if (tape.entriesUsed >= p.maxEntriesPerCoin || now < tape.cooldownUntil) continue;
          const strength = entrySignal(tape, now, reserveSol);
          if (strength !== null) candidates.push({ mint, strength });
        } else {
          if (entry.exitSent || !entry.everFilled) continue;
          if (entry.spentSol >= p.coinCapSol - p.dustFloorSol) continue;
          if (state.positions.get(mint) === undefined) continue;
          if (reserveSol > p.reserveCeilSol) continue;
          const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
          if (price < entry.lastBuyPrice * (1 + p.addStep)) continue;
          if (recentFlow(tape, now, p.lookback) < 0) continue;
          adds.push(mint);
        }
      }
      // Strongest tape first; mint as a total-order tie-break keeps
      // the two graded executions identical.
      candidates.sort((a, b) => b.strength - a.strength || (a.mint < b.mint ? -1 : 1));

      const placeBuy = (mint: Pubkey, wantSol: number): number => {
        // Stay a margin under the 1%-of-reserve cap: our own order
        // lands two slots later, after the reserve has moved.
        const reserveCapSol = (Number(state.maxBuyLamports(mint)) / LAMPORTS) * 0.97;
        let amount = Math.min(reserveCapSol, wantSol, p.exposureCapSol - exposureSol);
        if (amount > freeSol - txFeeSol) amount = freeSol - txFeeSol;
        if (amount < p.dustFloorSol || orders.length >= orderCap) return 0;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
          max_slippage_bps: p.buySlipBps,
        });
        freeSol -= amount + txFeeSol;
        exposureSol += amount;
        return amount;
      };

      // Pyramid adds into proven positions before opening new ones:
      // the add has already survived the entry gates once.
      for (const mint of adds) {
        if (orders.length >= orderCap) break;
        const entry = book.get(mint)!;
        const curve = state.curves.get(mint)!;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const filled = placeBuy(mint, Math.min(p.addSol, p.coinCapSol - entry.spentSol));
        if (filled > 0) {
          entry.spentSol += filled;
          entry.lastBuyPrice = price;
        }
      }
      for (const candidate of candidates) {
        if (orders.length >= orderCap || slotsLeft <= 0) break;
        const curve = state.curves.get(candidate.mint)!;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const filled = placeBuy(candidate.mint, Math.min(p.probeSol, p.coinCapSol));
        if (filled > 0) {
          book.set(candidate.mint, {
            openedSlot: now,
            peakValueSol: 0,
            spentSol: filled,
            lastBuyPrice: price,
            exitSent: false,
            everFilled: false,
          });
          tapes.get(candidate.mint)!.entriesUsed += 1;
          slotsLeft -= 1;
        }
      }
      return orders;
    },
  };
}
