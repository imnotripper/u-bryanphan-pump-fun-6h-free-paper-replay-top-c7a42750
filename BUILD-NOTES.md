# Pump.fun 6h Free Paper Replay — BUILD NOTES

Competition: `u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750`
$2 pot, top 10 paid ($0.62..$0.03), ranked by net_pnl (SOL), free
entry verified (entryFeeUsd null), deadline 2026-12-16T14:20Z
(21:20 WIB). FINAL = fresh 6h window after entries close —
robustness over dev fitting is the whole game.

## Hard gates
- Capital 10 SOL, max 5 open positions, buy ≤ 1% of real SOL
  reserve, max 16 orders/batch, latency 2 slots, no shorts.
- Fees: protocol 95 bps + creator 30 bps, tx 0.000105 SOL/order.
- Guardrails: round trip ≥ 0.01 SOL on each of ≥ 20 coins;
  max drawdown ≤ 50%; net PnL > 0 SOL to qualify for a prize.
- Deterministic: two executions byte-identical.
- Entrypoint main.ts at repo root, Node type-stripping, zero deps.

## Winner method / winner bar
Sibling 6h sprints (SharpRide dev +1.164 SOL dd 0.065 96 coins;
earlier siblings +0.99): reserve-gated traction continuation +
pyramid sizing + trailing exits. Most coins fade, a few run
several x, continuation edge lives ~30 slots after traction,
holding decays, dust stakes are fee-dominated. Adopted fresh as
ReplayRide: reserve 20–60 SOL, ≥6 distinct buyers, price up
18–80% near window high, 0.06 probe + 0.12 pyramid adds into +5%
steps to 0.5/coin, 2.5 exposure cap, 10% stop / 25% trail armed
at +15% / 60-slot time exit, competing signals ranked by inflow
strength (net inflow × √buyers), adds before new probes.
BAR: dev net PnL ≥ +0.9 SOL, drawdown ≤ 0.10, guardrails met.

## Run log (2026-12-14 watcher)
- Kit downloaded to a separate kit dir; SDK vendored
  byte-identical (diff-verified vs sibling + kit sdk/ts).
- Baseline grade-local (--driver process --worktree): net PnL
  +1.154101848 SOL (return +11.54%, 90% interval −0.593..+3.374),
  381 fills / 95 coins / 143 round trips, win rate 21.7%, max
  drawdown 0.0643, guardrails MET, L1 regrade byte-identical.
  Fees 0.505 curve + 0.041 tx; at 2x fees net +0.600 SOL.
  Top-3 coins = 76% of gains (without them −0.76).
  Bar: dev +1.154 ≥ +0.9 ✓, dd 0.064 ≤ 0.10 ✓.
- Coordinate sweep, one knob at a time (12 grades, this kit's
  dev window; PnL SOL / drawdown):
  probe/add 0.05/0.10 +1.158/0.055; 0.07/0.14 +1.099/0.068;
  stop 8% +1.224/0.066; stop 12% +1.201/0.061;
  trail 20% −0.009/0.080; trail 30% +1.039/0.067;
  hold 45 +0.468/0.087; hold 90 +0.925/0.089;
  reserve 15–60 +0.548/0.124 (145 coins);
  reserve 25–70 +0.499/0.079 (76 coins);
  buyers 5 +1.134/0.066; buyers 7 +0.469/0.073.
  Verdict: baseline sits in a flat band (probe/add, stop and
  buyers-5 neighbours all +1.10..+1.22); the apparently better
  stop 8%/12% points bracket the baseline 10%, so moving would
  chase dev noise — NO knob moved. Trail/hold/reserve/buyers-7
  neighbours are far worse, confirming those values.
- Honest caveats: tail-dependent (top-3 = 76%); 90% interval
  crosses zero; fresh final window needs a runner to land and
  a top-10 rank among ~3k entries — paid place is possible,
  not probable. No stress-20 run this session (sibling stress
  median was −1.18 SOL; same profile expected).
