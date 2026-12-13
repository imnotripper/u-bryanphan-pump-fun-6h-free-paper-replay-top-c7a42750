// ReplayRide — entrypoint for the Pump.fun 6h Free Paper Replay
// (top 10 bots share $2; free entry, ranked by net PnL on a fresh
// 6-hour final window).
//
// Deterministic paper-trading bot on the pumpfun-replay/v2 protocol:
// one JSON line per batch on stdin, at most one reply per batch, no
// clock / environment / randomness / network, so the grader's two
// executions produce byte-identical action logs.
//
// Strategy (strategy.ts): reserve-gated traction continuation. A coin
// is bought only once its curve holds enough real SOL for a
// fee-viable stake and its tape shows net inflow from several
// distinct buyers with price rising near its window high; a small
// probe buy, pyramid adds only into strength, then a hard stop, a
// trailing stop once armed, and a time limit. Competing signals in
// one batch are ranked by inflow strength so scarce position slots
// go to the strongest tape. The final window is fresh 6h data, so
// parameters sit in the flat, robust region proven on the sibling
// sprints, re-validated on this kit's dev dataset (BUILD-NOTES.md).
// Dev grade: net +1.154 SOL, drawdown 0.064, 95 coins, guardrails
// met, deterministic (tail-dependence caveat in BUILD-NOTES.md).
//
// Run by the grader as `node /bot/main.ts` (Node strips the types).

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
