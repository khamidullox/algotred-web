import { describe, expect, it } from "vitest";
import type { ChartBar } from "../src/app/_lib/api-types";
import {
  adx,
  awesome,
  anchorPeriod,
  bollinger,
  cci,
  cmf,
  ema,
  envelope,
  heikinAshi,
  hma,
  keltner,
  macd,
  mfi,
  momentum,
  obv,
  parabolicSar,
  roc,
  stdev,
  stochastic,
  supertrend,
  vwap,
  williamsR,
  wma,
} from "../src/app/_lib/chart-indicators";

/** A bar from high, low and close; the open is given only where a test needs it. */
function bar(index: number, high: number, low: number, close: number, open = close, tickVolume = 100): ChartBar {
  const time = 1_700_000_000 + index * 3600;
  return { time, serverTime: time + 7200, open, high, low, close, tickVolume, spreadPoints: 5 };
}

/** Rounds away the last bits of floating point so that arrays compare by value. */
const round = (values: readonly number[], places = 6): number[] => values.map((value) => Number(value.toFixed(places)));

describe("ema", () => {
  it("starts from the simple average of the first window", () => {
    expect(ema([1, 2, 3, 4, 5], 3)).toEqual([Number.NaN, Number.NaN, 2, 3, 4]);
  });

  it("waits for the first finite value of a series that starts empty", () => {
    expect(ema([Number.NaN, 1, 2, 3, 4], 3)).toEqual([Number.NaN, Number.NaN, Number.NaN, 2, 3]);
  });

  it("gives nothing when the series is shorter than the period", () => {
    expect(ema([1, 2], 3)).toEqual([Number.NaN, Number.NaN]);
  });
});

describe("wma", () => {
  it("weighs the newest value most", () => {
    // (3×3 + 2×2 + 1×1) / 6 and (4×3 + 3×2 + 2×1) / 6
    expect(round(wma([1, 2, 3, 4], 3))).toEqual([Number.NaN, Number.NaN, 2.333333, 3.333333]);
  });
});

describe("stdev and bollinger", () => {
  const closes = [2, 4, 4, 4, 5, 5, 7, 9];

  it("is the population standard deviation", () => {
    expect(stdev(closes, 8)[7]).toBe(2);
    expect(stdev(closes, 8)[6]).toBeNaN();
  });

  it("puts the bands two deviations from the average", () => {
    const bands = bollinger(closes, 8, 2);
    expect([bands.lower[7], bands.middle[7], bands.upper[7]]).toEqual([1, 5, 9]);
    expect(bands.upper[6]).toBeNaN();
  });
});

describe("macd", () => {
  it("is the gap between the two averages, with its own average as the signal", () => {
    // On a straight line the 2-bar EMA lags by half a step and the 4-bar one by a step and a half.
    const result = macd([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 2, 4, 2);
    expect(result.macd[2]).toBeNaN();
    expect(round(result.macd.slice(3))).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(result.signal[3]).toBeNaN();
    expect(round(result.signal.slice(4))).toEqual([1, 1, 1, 1, 1, 1]);
    expect(round(result.histogram.slice(4))).toEqual([0, 0, 0, 0, 0, 0]);
  });
});

describe("stochastic and williamsR", () => {
  const bars = [bar(0, 10, 0, 5), bar(1, 12, 2, 6), bar(2, 14, 4, 13), bar(3, 16, 6, 7)];

  it("places the close inside the range of the window", () => {
    const { k, d } = stochastic(bars, 3, 1, 2);
    // 13 of the range 0..14, then 7 of the range 2..16
    expect(round(k)).toEqual([Number.NaN, Number.NaN, 92.857143, 35.714286]);
    expect(round(d)).toEqual([Number.NaN, Number.NaN, Number.NaN, 64.285714]);
  });

  it("smooths %K before %D is taken from it", () => {
    const { k, d } = stochastic(bars, 3, 2, 1);
    expect(round(k)).toEqual([Number.NaN, Number.NaN, Number.NaN, 64.285714]);
    expect(round(d)).toEqual(round(k));
  });

  it("gives the middle for a window without a range", () => {
    const flat = [bar(0, 5, 5, 5), bar(1, 5, 5, 5), bar(2, 5, 5, 5)];
    expect(stochastic(flat, 3, 1, 1).k[2]).toBe(50);
    expect(williamsR(flat, 3)[2]).toBe(-50);
  });

  it("counts %R down from the top of the range", () => {
    expect(round(williamsR(bars, 3))).toEqual([Number.NaN, Number.NaN, -7.142857, -64.285714]);
  });
});

describe("cci", () => {
  it("is 100 when the price is one and a half mean deviations above its average", () => {
    const bars = [1, 2, 3, 4].map((price, index) => bar(index, price, price, price));
    // Typical prices 1, 2, 3: mean 2, mean deviation 2/3, (3 − 2) / (0.015 × 2/3) = 100
    expect(round(cci(bars, 3))).toEqual([Number.NaN, Number.NaN, 100, 100]);
  });

  it("is zero on a flat window", () => {
    const bars = [4, 4, 4].map((price, index) => bar(index, price, price, price));
    expect(cci(bars, 3)[2]).toBe(0);
  });
});

describe("roc", () => {
  it("is the change against the close a period back, in percent", () => {
    expect(round(roc([100, 110, 121, 60.5], 2))).toEqual([Number.NaN, Number.NaN, 21, -45]);
  });
});

describe("adx", () => {
  it("reads a steady rise as all movement up and the strongest trend", () => {
    // Every bar is the one before moved up by 1: true range 2, upward move 1, downward 0.
    const bars = Array.from({ length: 8 }, (_, index) => bar(index, index + 2, index, index + 1));
    const result = adx(bars, 3);
    expect(result.plus.slice(0, 3)).toEqual([Number.NaN, Number.NaN, Number.NaN]);
    expect(round(result.plus.slice(3))).toEqual([50, 50, 50, 50, 50]);
    expect(round(result.minus.slice(3))).toEqual([0, 0, 0, 0, 0]);
    expect(result.adx[4]).toBeNaN();
    expect(round(result.adx.slice(5))).toEqual([100, 100, 100]);
  });

  it("gives nothing when there are too few bars", () => {
    const bars = [bar(0, 2, 0, 1), bar(1, 3, 1, 2)];
    expect(adx(bars, 3).plus).toEqual([Number.NaN, Number.NaN]);
  });
});

describe("parabolicSar", () => {
  it("trails a rise, speeds up with every new high and flips when the low crosses it", () => {
    const bars = [bar(0, 10, 9, 9.5), bar(1, 11, 10, 10.5), bar(2, 12, 11, 11.5), bar(3, 13, 12, 12.5), bar(4, 12.5, 9, 10)];
    const { value, rising } = parabolicSar(bars, 0.02, 0.2);
    // Bar 1: the stop is the low of the first two bars, 9, the extreme is 11.
    // Bar 2: 9 + 0.02 × (11 − 9) = 9.04, but not above the lows of the two bars before: 9.
    // Bar 3: 9 + 0.04 × (12 − 9) = 9.12.
    // Bar 4: 9.12 + 0.06 × (13 − 9.12) = 9.3528; the low 9 is under it, so the stop jumps to the extreme 13.
    expect(round(value)).toEqual([Number.NaN, 9, 9, 9.12, 13]);
    expect(rising).toEqual([true, true, true, true, false]);
  });

  it("stays under a bar that does not reach it", () => {
    const bars = [bar(0, 10, 9, 9.5), bar(1, 11, 10, 10.5), bar(2, 12, 11, 11.5), bar(3, 13, 12, 12.5), bar(4, 12.5, 9.5, 10)];
    const { value, rising } = parabolicSar(bars, 0.02, 0.2);
    expect(round(value)[4]).toBe(9.3528);
    expect(rising[4]).toBe(true);
  });
});

describe("supertrend and keltner", () => {
  // True ranges 2, 2, 2, 6, 2 give ATR(2) of 2, 2, 4, 3 from the third bar on.
  const bars = [bar(0, 10, 8, 9), bar(1, 11, 9, 10), bar(2, 12, 10, 11), bar(3, 13, 11, 12), bar(4, 12, 6, 7), bar(5, 8, 6, 7)];

  it("keeps the line under a rise, never lowers it, and flips on a close through it", () => {
    const { value, rising } = supertrend(bars, 2, 1);
    // Bar 2: middle 11 − 2 = 9. Bar 3: middle 12 − 2 = 10. Bar 4 closes at 7, under 10: the line goes above, to 13.
    // Bar 5: middle 7 + 3 = 10, lower than 13, so the upper line comes down to it.
    expect(value).toEqual([Number.NaN, Number.NaN, 9, 10, 13, 10]);
    expect(rising.slice(2)).toEqual([true, true, false, false]);
  });

  it("puts the Keltner lines a multiple of ATR from the EMA of the close", () => {
    const bands = keltner(bars, 2, 2, 1.5);
    // EMA(2) of 9, 10, 11, 12, 7, 7 is 9.5, 10.5, 11.5, 8.5, 7.5 from the second bar.
    expect(round(bands.middle)).toEqual([Number.NaN, 9.5, 10.5, 11.5, 8.5, 7.5]);
    expect(round(bands.upper)).toEqual([Number.NaN, Number.NaN, 13.5, 14.5, 14.5, 12]);
    expect(round(bands.lower)).toEqual([Number.NaN, Number.NaN, 7.5, 8.5, 2.5, 3]);
  });
});

describe("heikinAshi", () => {
  it("averages the bar for the close and the previous candle's body for the open", () => {
    const candles = heikinAshi([bar(0, 12, 9, 11, 10), bar(1, 13, 10.8, 12.6, 11)]);
    expect(candles[0]).toMatchObject({ open: 10.5, close: 10.5, high: 12, low: 9 });
    expect(candles[1]?.open).toBe(10.5);
    expect(candles[1]?.close).toBeCloseTo(11.85, 10);
    expect(candles[1]).toMatchObject({ high: 13, low: 10.5 });
  });

  it("keeps the time of every bar", () => {
    const bars = [bar(0, 2, 1, 1.5), bar(1, 3, 2, 2.5)];
    expect(heikinAshi(bars).map((candle) => candle.serverTime)).toEqual(bars.map((item) => item.serverTime));
  });
});

describe("hma", () => {
  it("does not lag on a straight line", () => {
    // WMA(4) lags a line by 1, WMA(2) by 1/3: 2 × WMA(2) − WMA(4) runs 1/3 ahead, and the last WMA(2) takes that back.
    expect(round(hma([0, 1, 2, 3, 4, 5, 6], 4))).toEqual([Number.NaN, Number.NaN, Number.NaN, Number.NaN, 4, 5, 6]);
  });
});

describe("envelope, momentum and awesome", () => {
  it("puts the envelope a percent above and below the average", () => {
    const bands = envelope([90, 100, 110], 3, 10);
    expect([bands.lower[2], bands.middle[2], bands.upper[2]].map((value) => Number((value as number).toFixed(6)))).toEqual([90, 100, 110]);
  });

  it("takes momentum as a difference in price", () => {
    expect(momentum([10, 12, 9, 15], 2)).toEqual([Number.NaN, Number.NaN, -1, 3]);
  });

  it("takes the awesome oscillator from the middles of the bars", () => {
    // Middles 1, 2, 3, 4: the average of the last two is 3.5, of all four 2.5.
    const bars = [1, 2, 3, 4].map((middle, index) => bar(index, middle + 1, middle - 1, middle));
    expect(round(awesome(bars, 2, 4))).toEqual([Number.NaN, Number.NaN, Number.NaN, 1]);
  });
});

describe("indicators by tick volume", () => {
  /** A flat bar at one price with its tick volume. */
  const flat = (index: number, price: number, volume: number): ChartBar => bar(index, price, price, price, price, volume);

  it("obv adds the volume of a bar that closed higher and takes away the volume of one that closed lower", () => {
    const bars = [10, 11, 11, 9, 12].map((close, index) => flat(index, close, (index + 1) * 100));
    expect(obv(bars)).toEqual([0, 200, 200, -200, 300]);
  });

  it("anchorPeriod starts a week on Monday and a month on its first day, by server time", () => {
    const at = (iso: string): number => Date.parse(`${iso}Z`) / 1000;
    expect(anchorPeriod(at("2026-12-06T23:00:00"), "week")).toBe(anchorPeriod(at("2026-12-01T00:00:00"), "week"));
    expect(anchorPeriod(at("2026-12-07T00:00:00"), "week")).toBe(anchorPeriod(at("2026-12-06T23:00:00"), "week") + 1);
    expect(anchorPeriod(at("2026-12-13T23:59:00"), "week")).toBe(anchorPeriod(at("2026-12-07T00:00:00"), "week"));
    expect(anchorPeriod(at("2026-12-01T00:00:00"), "month")).toBe(anchorPeriod(at("2026-11-30T23:00:00"), "month") + 1);
    expect(anchorPeriod(at("2027-01-01T00:00:00"), "month")).toBe(anchorPeriod(at("2026-12-31T23:00:00"), "month") + 1);
    expect(anchorPeriod(at("2026-12-08T00:00:00"), "day")).toBe(anchorPeriod(at("2026-12-07T23:59:00"), "day") + 1);
  });

  it("vwap weighs the typical price by volume from the first bar of each day", () => {
    const day = (iso: string, price: number, volume: number): ChartBar => {
      const serverTime = Date.parse(`${iso}Z`) / 1000;
      return { ...flat(0, price, volume), time: serverTime - 7200, serverTime };
    };
    const bars = [
      day("2026-12-07T10:00:00", 10, 1),
      day("2026-12-07T11:00:00", 12, 1),
      day("2026-12-07T12:00:00", 14, 2),
      day("2026-12-08T00:00:00", 20, 0),
      day("2026-12-08T01:00:00", 22, 5),
    ];
    const result = vwap(bars, "day");
    // (10 + 12 + 14 × 2) / 4 = 12.5; a new day with no volume yet has no average.
    expect(result.value).toEqual([10, 11, 12.5, Number.NaN, 22]);
    expect(result.period[3]).toBe((result.period[0] as number) + 1);
    expect(round(vwap(bars, "week").value)).toEqual([10, 11, 12.5, 12.5, round([(50 + 110) / 9])[0]]);
  });

  it("mfi is RSI of volume times the typical price", () => {
    // Typical prices 10, 11, 10.5, 12 with volumes 100…400: flows 1000, 2200, 3150, 4800.
    const bars = [10, 11, 10.5, 12].map((price, index) => flat(index, price, (index + 1) * 100));
    expect(round(mfi(bars, 2), 4)).toEqual([Number.NaN, Number.NaN, 41.1215, 60.3774]);
    // A window in which nothing fell reads 100; one with no change at all has no value.
    expect(mfi([10, 11, 12].map((price, index) => flat(index, price, 50)), 2)[2]).toBe(100);
    expect(mfi([10, 10, 10].map((price, index) => flat(index, price, 50)), 2)[2]).toBeNaN();
  });

  it("cmf averages where the closes stand inside their bars, weighted by volume", () => {
    const bars = [
      bar(0, 12, 10, 11.5, 11, 100), // +0.5 × 100
      bar(1, 12, 10, 10, 11, 300), // −1 × 300
      bar(2, 11, 11, 11, 11, 50), // no range: 0
    ];
    expect(round(cmf(bars, 2))).toEqual([Number.NaN, -0.625, round([-300 / 350])[0]]);
  });
});
