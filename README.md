[![make.fun · u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/imnotripper/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/imnotripper/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

# ReplayRide — Pump.fun 6h Free Paper Replay

A deterministic paper-trading bot for the
[Pump.fun 6h Free Paper Replay: Top 10 Bots Share $2](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
on make.fun (`pumpfun-replay/v2`, ranked by net PnL on a fresh
6-hour final window; guardrails: round trips ≥ 0.01 SOL on ≥ 20
coins, max drawdown ≤ 50%, net PnL > 0 to qualify for a paid
place). Paper money only.

## Strategy

Most pump.fun coins fade; a few run several x. ReplayRide fishes
for short continuation after real traction, then lets the rare
runner pay for the losers:

- **Reserve-gated entries.** Every order pays 0.000105 SOL in tx
  fees plus ~1.25% curve fees per side, and buys are capped at 1%
  of the coin's real SOL reserve — so a coin is bought only once
  it holds 20–60 SOL of real reserve. No dust-sniping.
- **Traction continuation.** Entry needs ≥ 1 SOL net inflow over a
  30-slot window from ≥ 6 distinct buyers, price up 18–80% over
  the window and near its high, inflow still positive in the
  newer half of the window.
- **Ranked signals.** When several coins signal in one batch and
  the 5 position slots are scarce, candidates are ranked by
  inflow strength (net inflow × √buyers) instead of arrival
  order, and pyramid adds into proven positions go first.
- **Pyramid into strength only.** 0.06 SOL probe; 0.12 SOL adds
  only after price steps +5% above the last buy with flow still
  coming in, up to 0.5 SOL per coin and 2.5 SOL total exposure.
- **Mechanical exits.** 10% hard stop, 25% trailing stop once up
  15% (the trailing stop, not a fixed take-profit, banks a
  runner), and a 60-slot time limit unless the position is up
  ≥ 10%.

The final window is fresh data that does not exist yet, so the
parameters sit in the flat region proven on the sibling 6h
sprints (dev +0.99..+1.16 SOL) and were re-validated — with a
one-at-a-time coordinate sweep, rejecting dev-window spikes —
on this kit's dev dataset. See `BUILD-NOTES.md`.

## Layout

- `main.ts` — entrypoint, run by the grader as `node /bot/main.ts`.
- `strategy.ts` — the strategy (`DEFAULT_PARAMS` is what trades).
- `vendor/makefun-bot.ts` — the kit's protocol shim, vendored
  byte-identical from the kit's `sdk/ts/makefun-bot.ts`.
- `BUILD-NOTES.md` — design brief, winner-bar, sweep numbers.
- `.makefun/owner.json` — claim file naming the payout wallet.

## Run it

Node 22.18+, zero dependencies, no network, no secrets:

```sh
node main.ts  # speaks pumpfun-replay/v2 on stdin/stdout
```

Fully deterministic: no clock, randomness or environment reads —
the two graded executions produce byte-identical action logs.

## Local grade (this kit's dev window, `--driver process`)

```
net PnL   +1.154 SOL  (return +11.54%, 90% interval -0.59 .. +3.37 SOL)
trading   381 fills over 95 coins, 143 round trips, win rate 21.7%,
          max drawdown 0.0643
fees      0.505 SOL curve + 0.041 SOL tx; at 2x fees net +0.600 SOL
guardrails met (95 coins hold a round trip >= 0.01 SOL, drawdown ok)
L1 regrade reproduced byte for byte (deterministic)
```

Caveat, stated plainly: the top 3 coins made 76% of the gains —
without them the dev window is −0.76 SOL. That tail-dependence
is the design (the trailing stop banks the rare runner, and a
paid place needs both PnL > 0 and a top-10 rank); the final
window is fresh 6h data. See `BUILD-NOTES.md` for the sweep.
