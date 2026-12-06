# Strategy: trend-following with a trailing stop

## The game

The score is `final BTC x (1 - worst drawdown)`. The bot starts with 1 BTC of paper money,
trades ETH, SOL and RAY quoted in BTC on 15-minute candles, and pays a 0.3% fee per trade.
A buy or sell is 20–100% of total holdings and fills at the asset's next candle open.
The entry runs twice on the same candles and both runs must agree.

Two facts drive every choice here:

1. **Fees punish churn.** The house momentum baseline answers every candle flip with a
   trade: 440 trades on the practice window, 0.232 BTC of fees, final 0.788 BTC, score
   0.621. A bot that trades rarely keeps its edge.
2. **Drawdown is multiplicative.** A position that dips 5% costs 5% of the score even if
   it recovers. So the bot must exit a falling trend rather than ride it out, and it must
   never go all-in on one asset.

## The rules

Per asset, the bot keeps the closes it has seen and two moving averages, both exact
BigInt means (no floats anywhere):

- **Fast SMA** — mean of the last 8 closes (2 hours).
- **Slow SMA** — mean of the last 32 closes (8 hours).

**Enter** (only when flat): fast SMA more than 1.00% above slow SMA, and before step 272
(the last 16 steps, 4 hours, of the 288-step window). It buys 30% of total holdings.
The 1% gap is the whole point of the filter: a bare fast-above-slow cross fires on noise
and churns. Requiring a real 1% separation means the bot only takes a trend that has
already shown itself, and it trades a handful of times per window instead of hundreds.

**Exit** (when holding), whichever comes first:

- **Trend exit** — fast SMA crosses back below slow SMA: the uptrend is over, sell 100%.
- **Trailing stop** — the close falls more than 5.00% below the highest close since entry:
  sell 100%. This is a backstop for a fast crash; the trend exit does most of the work.

**Position tracking.** The bot never sees its balance, so it tracks fills the way the
replay does: an order decided on a line fills at that asset's next candle open only when
the next line closes exactly one step later; otherwise it was rejected (no candle) and
nothing changed. The entry price is that fill open, and the trailing peak starts there.

**Late entries.** No new buys after step 272: a buy that late fills with no time to earn
back its 0.3% fee before the closing sale.

## What it does not do

- No fitting to the final window: the final candles do not exist yet, and the parameters
  (8/32 averages, 1% entry gap, 30% size, 5% stop) were chosen for robustness across a
  sweep on the practice window, not for the single best practice score.
- No all-in: 30% per asset, at most three positions, so one asset's dip cannot sink the
  equity curve.
- No randomness, no time, no network: the same candles give the same decisions, so the
  two graded runs agree byte for byte.
- No leverage, no shorting, no reading anything outside the candle lines it is sent.

## Practice result

On the kit's practice window (Dec 1–4, 2026, 288 steps): score **1.0354 BTC** — final
1.0542 BTC, worst drawdown 1.78% — on 5 trades (ETH 1, SOL 1, RAY 3), 0 rejected
decisions, 0.0074 BTC of fees. For comparison the house momentum baseline scores 0.621
and holding scores exactly 1.000 with no trades (which takes no prize).
