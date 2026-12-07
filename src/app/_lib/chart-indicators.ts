// Indicators the chart page can draw besides the ones the strategies use
// (TZ 17.57). Pure functions over the loaded bars, one value per bar, NaN while
// an indicator is warming up. They are for looking at the chart: no rule of
// the project trades by them unless the TZ says so.
//
// Definitions follow the common ones (the same defaults as TradingView):
// EMA starts from the simple average of its first window; RSI, ATR and ADX
// smooth by Wilder; Bollinger uses the population standard deviation.
import type { ChartBar } from "./api-types";
import { atr, sma } from "./chart-math";

const finite = (value: number | undefined): value is number => value !== undefined && Number.isFinite(value);
const blank = (length: number): number[] => new Array<number>(length).fill(Number.NaN);

/** Exponential average with factor 2 / (period + 1), seeded with the simple average of the first `period` finite values. */
export function ema(values: readonly number[], period: number): number[] {
  const out = blank(values.length);
  let start = 0;
  while (start < values.length && !finite(values[start])) start += 1;
  if (start + period > values.length) return out;
  let sum = 0;
  for (let index = start; index < start + period; index += 1) sum += values[index] as number;
  let current = sum / period;
  out[start + period - 1] = current;
  const factor = 2 / (period + 1);
  for (let index = start + period; index < values.length; index += 1) {
    const value = values[index];
    if (!finite(value)) return out;
    current += (value - current) * factor;
    out[index] = current;
  }
  return out;
}

/** Weighted average: the newest value weighs `period`, the oldest 1. */
export function wma(values: readonly number[], period: number): number[] {
  const out = blank(values.length);
  const weights = (period * (period + 1)) / 2;
  for (let end = period - 1; end < values.length; end += 1) {
    let sum = 0;
    for (let offset = 0; offset < period; offset += 1) sum += (values[end - offset] as number) * (period - offset);
    out[end] = sum / weights;
  }
  return out;
}

/** Population standard deviation of the last `period` values. */
export function stdev(values: readonly number[], period: number): number[] {
  const out = blank(values.length);
  for (let end = period - 1; end < values.length; end += 1) {
    let sum = 0;
    for (let index = end - period + 1; index <= end; index += 1) sum += values[index] as number;
    const mean = sum / period;
    let squares = 0;
    for (let index = end - period + 1; index <= end; index += 1) squares += ((values[index] as number) - mean) ** 2;
    out[end] = Math.sqrt(squares / period);
  }
  return out;
}

export interface Bands {
  readonly middle: number[];
  readonly upper: number[];
  readonly lower: number[];
}

/** Bollinger Bands: the simple average and `width` standard deviations to each side. */
export function bollinger(closes: readonly number[], period: number, width: number): Bands {
  const middle = sma(closes, period);
  const spread = stdev(closes, period);
  return {
    middle,
    upper: middle.map((value, index) => value + width * (spread[index] as number)),
    lower: middle.map((value, index) => value - width * (spread[index] as number)),
  };
}

/** Keltner channel: EMA of the close and `width` ATRs (Wilder) to each side. */
export function keltner(bars: readonly ChartBar[], period: number, atrPeriod: number, width: number): Bands {
  const middle = ema(bars.map((bar) => bar.close), period);
  const range = atr(bars, atrPeriod);
  return {
    middle,
    upper: middle.map((value, index) => value + width * (range[index] as number)),
    lower: middle.map((value, index) => value - width * (range[index] as number)),
  };
}

export interface Macd {
  readonly macd: number[];
  readonly signal: number[];
  readonly histogram: number[];
}

/** MACD: the fast EMA minus the slow one, its own EMA as the signal line, and their difference. */
export function macd(closes: readonly number[], fast: number, slow: number, signalPeriod: number): Macd {
  const quick = ema(closes, fast);
  const calm = ema(closes, slow);
  const line = quick.map((value, index) => value - (calm[index] as number));
  const signal = ema(line, signalPeriod);
  return { macd: line, signal, histogram: line.map((value, index) => value - (signal[index] as number)) };
}

const highest = (bars: readonly ChartBar[], end: number, period: number): number => {
  let value = -Infinity;
  for (let index = end - period + 1; index <= end; index += 1) value = Math.max(value, (bars[index] as ChartBar).high);
  return value;
};
const lowest = (bars: readonly ChartBar[], end: number, period: number): number => {
  let value = Infinity;
  for (let index = end - period + 1; index <= end; index += 1) value = Math.min(value, (bars[index] as ChartBar).low);
  return value;
};

/** Averages a series that starts with NaN: the average begins once `period` finite values are there. */
function smaOfTail(values: readonly number[], period: number): number[] {
  const out = blank(values.length);
  const start = values.findIndex((value) => Number.isFinite(value));
  if (start === -1) return out;
  sma(values.slice(start), period).forEach((value, index) => {
    out[start + index] = value;
  });
  return out;
}

/**
 * Stochastic: where the close stands between the lowest low and the highest
 * high of `period` bars, 0 to 100; %K is that smoothed over `smooth` bars and
 * %D is %K smoothed over `signal` bars. A flat window gives 50.
 */
export function stochastic(bars: readonly ChartBar[], period: number, smooth: number, signal: number): { k: number[]; d: number[] } {
  const raw = blank(bars.length);
  for (let end = period - 1; end < bars.length; end += 1) {
    const top = highest(bars, end, period);
    const bottom = lowest(bars, end, period);
    raw[end] = top === bottom ? 50 : (100 * ((bars[end] as ChartBar).close - bottom)) / (top - bottom);
  }
  const k = smaOfTail(raw, smooth);
  return { k, d: smaOfTail(k, signal) };
}

/** Williams %R: the close's distance from the highest high of `period` bars, 0 at the top and −100 at the bottom. */
export function williamsR(bars: readonly ChartBar[], period: number): number[] {
  const out = blank(bars.length);
  for (let end = period - 1; end < bars.length; end += 1) {
    const top = highest(bars, end, period);
    const bottom = lowest(bars, end, period);
    out[end] = top === bottom ? -50 : (-100 * (top - (bars[end] as ChartBar).close)) / (top - bottom);
  }
  return out;
}

/** Commodity Channel Index on the typical price (H + L + C) / 3. */
export function cci(bars: readonly ChartBar[], period: number): number[] {
  const typical = bars.map((bar) => (bar.high + bar.low + bar.close) / 3);
  const out = blank(bars.length);
  for (let end = period - 1; end < bars.length; end += 1) {
    let sum = 0;
    for (let index = end - period + 1; index <= end; index += 1) sum += typical[index] as number;
    const mean = sum / period;
    let deviation = 0;
    for (let index = end - period + 1; index <= end; index += 1) deviation += Math.abs((typical[index] as number) - mean);
    deviation /= period;
    out[end] = deviation === 0 ? 0 : ((typical[end] as number) - mean) / (0.015 * deviation);
  }
  return out;
}

/** Rate of change: the close against the close `period` bars back, in percent. */
export function roc(closes: readonly number[], period: number): number[] {
  return closes.map((close, index) => {
    const before = closes[index - period];
    return before === undefined || before === 0 ? Number.NaN : (100 * (close - before)) / before;
  });
}

export interface Adx {
  readonly adx: number[];
  readonly plus: number[];
  readonly minus: number[];
}

/** ADX with +DI and −DI by Wilder: the DIs from index `period`, the ADX from index `2 × period − 1`. */
export function adx(bars: readonly ChartBar[], period: number): Adx {
  const length = bars.length;
  const out: Adx = { adx: blank(length), plus: blank(length), minus: blank(length) };
  if (length <= period) return out;
  let range = 0;
  let up = 0;
  let down = 0;
  let dxSum = 0;
  let dxCount = 0;
  let average = Number.NaN;
  for (let index = 1; index < length; index += 1) {
    const bar = bars[index] as ChartBar;
    const before = bars[index - 1] as ChartBar;
    const rise = bar.high - before.high;
    const fall = before.low - bar.low;
    const plusMove = rise > fall && rise > 0 ? rise : 0;
    const minusMove = fall > rise && fall > 0 ? fall : 0;
    const trueRange = Math.max(bar.high - bar.low, Math.abs(bar.high - before.close), Math.abs(bar.low - before.close));
    if (index <= period) {
      range += trueRange;
      up += plusMove;
      down += minusMove;
      if (index < period) continue;
    } else {
      range += trueRange - range / period;
      up += plusMove - up / period;
      down += minusMove - down / period;
    }
    const plus = range === 0 ? 0 : (100 * up) / range;
    const minus = range === 0 ? 0 : (100 * down) / range;
    out.plus[index] = plus;
    out.minus[index] = minus;
    const dx = plus + minus === 0 ? 0 : (100 * Math.abs(plus - minus)) / (plus + minus);
    if (dxCount < period) {
      dxSum += dx;
      dxCount += 1;
      if (dxCount === period) average = dxSum / period;
    } else {
      average = (average * (period - 1) + dx) / period;
    }
    if (dxCount === period) out.adx[index] = average;
  }
  return out;
}

/**
 * Parabolic SAR by Wilder: a stop that trails the price and speeds up with
 * every new extreme (`step` at a time, up to `max`); when the price crosses
 * it, it jumps to the other side. One value per bar from the second bar on.
 */
export function parabolicSar(bars: readonly ChartBar[], step: number, max: number): { value: number[]; rising: boolean[] } {
  const value = blank(bars.length);
  const rising = new Array<boolean>(bars.length).fill(true);
  const first = bars[0];
  const second = bars[1];
  if (first === undefined || second === undefined) return { value, rising };
  let up = second.close >= first.close;
  let extreme = up ? Math.max(first.high, second.high) : Math.min(first.low, second.low);
  let sar = up ? Math.min(first.low, second.low) : Math.max(first.high, second.high);
  let speed = step;
  value[1] = sar;
  rising[0] = up;
  rising[1] = up;
  for (let index = 2; index < bars.length; index += 1) {
    const bar = bars[index] as ChartBar;
    const one = bars[index - 1] as ChartBar;
    const two = bars[index - 2] as ChartBar;
    let next = sar + speed * (extreme - sar);
    if (up) {
      next = Math.min(next, one.low, two.low);
      if (bar.low < next) {
        up = false;
        next = extreme;
        extreme = bar.low;
        speed = step;
      } else if (bar.high > extreme) {
        extreme = bar.high;
        speed = Math.min(max, speed + step);
      }
    } else {
      next = Math.max(next, one.high, two.high);
      if (bar.high > next) {
        up = true;
        next = extreme;
        extreme = bar.high;
        speed = step;
      } else if (bar.low < extreme) {
        extreme = bar.low;
        speed = Math.min(max, speed + step);
      }
    }
    sar = next;
    value[index] = sar;
    rising[index] = up;
  }
  return { value, rising };
}

/**
 * Supertrend: a line `width` ATRs from the middle of the bar that only moves
 * toward the price; a close through it flips it to the other side.
 */
export function supertrend(bars: readonly ChartBar[], period: number, width: number): { value: number[]; rising: boolean[] } {
  const value = blank(bars.length);
  const rising = new Array<boolean>(bars.length).fill(true);
  const range = atr(bars, period);
  let upper = Number.NaN;
  let lower = Number.NaN;
  let up = true;
  let started = false;
  for (let index = 0; index < bars.length; index += 1) {
    const bar = bars[index] as ChartBar;
    const size = range[index];
    if (!finite(size)) continue;
    const middle = (bar.high + bar.low) / 2;
    const basicUpper = middle + width * size;
    const basicLower = middle - width * size;
    const before = (bars[index - 1] as ChartBar).close;
    if (!started) {
      upper = basicUpper;
      lower = basicLower;
      up = bar.close >= middle;
      started = true;
    } else {
      upper = basicUpper < upper || before > upper ? basicUpper : upper;
      lower = basicLower > lower || before < lower ? basicLower : lower;
      if (up && bar.close < lower) up = false;
      else if (!up && bar.close > upper) up = true;
    }
    value[index] = up ? lower : upper;
    rising[index] = up;
  }
  return { value, rising };
}

/**
 * Heikin Ashi candles: the close is the mean of the bar's four prices, the
 * open is the middle of the previous Heikin Ashi candle's body. They smooth
 * the picture and are not prices anyone traded at.
 */
export function heikinAshi(bars: readonly ChartBar[]): ChartBar[] {
  const out: ChartBar[] = [];
  for (const bar of bars) {
    const previous = out.at(-1);
    const close = (bar.open + bar.high + bar.low + bar.close) / 4;
    const open = previous === undefined ? (bar.open + bar.close) / 2 : (previous.open + previous.close) / 2;
    out.push({ ...bar, open, close, high: Math.max(bar.high, open, close), low: Math.min(bar.low, open, close) });
  }
  return out;
}

/**
 * Hull average: a weighted average over √period of (2 × WMA(period / 2) −
 * WMA(period)). On a straight line it does not lag at all.
 */
export function hma(values: readonly number[], period: number): number[] {
  const half = wma(values, Math.max(1, Math.floor(period / 2)));
  const full = wma(values, period);
  const raw = half.map((value, index) => 2 * value - (full[index] as number));
  return wma(raw, Math.max(1, Math.floor(Math.sqrt(period))));
}

/** Envelope: the simple average and lines `percent` percent above and below it. */
export function envelope(closes: readonly number[], period: number, percent: number): Bands {
  const middle = sma(closes, period);
  return {
    middle,
    upper: middle.map((value) => value * (1 + percent / 100)),
    lower: middle.map((value) => value * (1 - percent / 100)),
  };
}

/** Momentum: the close minus the close `period` bars back, in price. */
export function momentum(closes: readonly number[], period: number): number[] {
  return closes.map((close, index) => {
    const before = closes[index - period];
    return before === undefined ? Number.NaN : close - before;
  });
}

/** Awesome Oscillator: the average of the bar's middle over `fast` bars minus the one over `slow` bars. */
export function awesome(bars: readonly ChartBar[], fast: number, slow: number): number[] {
  const middle = bars.map((bar) => (bar.high + bar.low) / 2);
  const quick = sma(middle, fast);
  const calm = sma(middle, slow);
  return quick.map((value, index) => value - (calm[index] as number));
}
