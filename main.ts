// BTC Ledger bot: multi-asset trend-following with a trailing stop and a late-entry cutoff.
//
// Idea: the score is final BTC x (1 - worst drawdown), so the bot must capture upside while
// keeping drawdowns shallow. The house momentum baseline churns (440 trades on the practice
// window, 0.232 BTC of fees, score 0.621): every 15-minute candle flip is a trade. This bot
// trades only on a real trend change, so it pays the 0.3% fee a few times instead of hundreds.
//
// Rules, per asset (ETH, SOL, RAY, all quoted in BTC):
//   - Trend: fast SMA (8 closes, 2h) vs slow SMA (32 closes, 8h), both exact BigInt means.
//     Uptrend = fast more than ENTRY_BPS above slow; downtrend = fast below slow.
//   - Enter: not held + uptrend + before the late-entry cutoff -> buy BUY_PCT of total holdings.
//   - Exit: held + (downtrend OR close more than TRAIL_BPS below the peak since entry) -> sell 100%.
//   - No new buys after step NO_BUY_AFTER_STEP (a buy that late has no time to earn back its fee).
//   - Position tracking mirrors the replay: an order decided on a line fills at that asset's next
//     candle open only when the next line closes exactly one step later; otherwise it was rejected.
//   - Deterministic: no randomness, no time, no network; same candles give the same decisions.
//   - Prices are compared as BigInt (exact); every line is answered, unparseable ones with a hold.
//
// The protocol (agent-fun/btc-ledger/v1): one JSON candle per line on stdin, one JSON decision
// per line on stdout, in lockstep. Grader runs `node /bot/main.ts` with this directory at /bot.

const STEP_MS = 15 * 60_000;
const FAST_N = 8;
const SLOW_N = 32;
const ENTRY_BPS = 100; // fast must beat slow by 1.00% to enter (filters weak/noisy signals)
const BUY_PCT = 30; // percent of total holdings per buy
const TRAIL_BPS = 500; // 5.00% trailing stop from the peak since entry (backstop; trend exit does the work)
const NO_BUY_AFTER_STEP = 272; // last 16 steps (4h): no new entries

const HOLD = '{"action":"hold"}\n';

/** One asset's view: closes, whether it holds some, its pending order, entry and peak. */
interface AssetView {
  closes: bigint[];
  held: boolean;
  pending: { side: 'buy' | 'sell'; t: number } | null;
  entry: bigint; // fill price (the next candle's open) of the current position, 0 when flat
  peak: bigint; // highest close since entry, 0 when flat
  firstT: number; // t of this asset's first line (step counting)
}

const views = new Map<string, AssetView>();

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

/** Mean of the last n closes (or all of them when fewer), exact BigInt division. */
function sma(closes: bigint[], n: number): bigint {
  const k = Math.min(n, closes.length);
  let s = 0n;
  for (let i = closes.length - k; i < closes.length; i++) s += closes[i]!;
  return s / BigInt(k);
}

function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const a = asset as string;
  const tt = t as number;
  const o = BigInt(open as string);
  const k = BigInt(close as string);
  let v = views.get(a);
  if (v === undefined) {
    views.set(a, (v = { closes: [], held: false, pending: null, entry: 0n, peak: 0n, firstT: tt }));
  }
  // The order decided on this asset's previous line filled at this candle's open only when
  // this is the very next step; otherwise it was rejected (no_candle) and nothing changed.
  if (v.pending !== null) {
    if (tt === v.pending.t + STEP_MS) {
      if (v.pending.side === 'buy') {
        v.held = true;
        v.entry = o; // filled at this candle's open
        v.peak = o;
      } else {
        v.held = false;
        v.entry = 0n;
        v.peak = 0n;
      }
    }
    v.pending = null;
  }
  v.closes.push(k);
  if (v.held && k > v.peak) v.peak = k;
  const step = Math.round((tt - v.firstT) / STEP_MS);

  if (v.closes.length < FAST_N) return HOLD; // not enough history for a trend read

  const fast = sma(v.closes, FAST_N);
  const slow = sma(v.closes, SLOW_N);

  if (v.held) {
    // Trailing stop: close more than TRAIL_BPS below the peak since entry.
    if (v.peak > 0n && k * 10000n < v.peak * BigInt(10000 - TRAIL_BPS)) {
      v.pending = { side: 'sell', t: tt };
      return '{"action":"sell","pct":100}\n';
    }
    // Trend exit: fast crossed back below slow.
    if (fast < slow) {
      v.pending = { side: 'sell', t: tt };
      return '{"action":"sell","pct":100}\n';
    }
    return HOLD;
  }

  // Flat: enter only on a clear uptrend, and not in the last stretch of the window.
  if (step <= NO_BUY_AFTER_STEP && fast * 10000n > slow * BigInt(10000 + ENTRY_BPS)) {
    v.pending = { side: 'buy', t: tt };
    return `{"action":"buy","pct":${BUY_PCT}}\n`;
  }
  return HOLD;
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(decide(line))) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
