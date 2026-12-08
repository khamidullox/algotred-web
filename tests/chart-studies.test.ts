import { describe, expect, it } from "vitest";
import type { ChartBar } from "../src/app/_lib/api-types";
import {
  acrossBreak,
  addProblem,
  addStudy,
  buildStudy,
  cleanParams,
  DEFAULT_SETUP,
  ensureStudy,
  GROUP_TITLES,
  linePoints,
  MAX_PANES,
  MAX_STUDIES,
  nextColor,
  parseDrawings,
  parseSetup,
  restartIndex,
  STUDIES,
  STUDY_COLORS,
  studyDefinition,
  strategyStudies,
  studyTitle,
  updateStudy,
  withStrategyStudies,
  type StudyInstance,
} from "../src/app/_lib/chart-studies";

/** Sixty bars of a wave on a slope: every indicator has enough history at its default settings. */
const bars: ChartBar[] = Array.from({ length: 60 }, (_, index) => {
  const time = 1_700_000_000 + index * 3600;
  const middle = 100 + index * 0.3 + 4 * Math.sin(index / 3);
  return { time, serverTime: time + 7200, open: middle - 0.4, high: middle + 1, low: middle - 1.2, close: middle + 0.3, tickVolume: 100 + ((index * 37) % 90), spreadPoints: 5 };
});

const one = (kind: StudyInstance["kind"], params: Record<string, number> = {}): StudyInstance => addStudy([], kind, params)[0] as StudyInstance;

describe("the catalogue", () => {
  it("names every indicator once and puts each in a titled group", () => {
    const kinds = STUDIES.map((definition) => definition.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
    for (const definition of STUDIES) {
      expect(GROUP_TITLES[definition.group], definition.kind).toBeTruthy();
      expect(definition.about.length, definition.kind).toBeGreaterThan(20);
    }
  });

  it("starts every setting inside its own limits and on its step", () => {
    for (const definition of STUDIES) {
      const start = Object.fromEntries(definition.params.map((spec) => [spec.key, spec.value]));
      expect(cleanParams(definition.kind, start), definition.kind).toEqual(start);
      for (const preset of definition.next ?? []) {
        expect(cleanParams(definition.kind, { ...start, ...preset }), definition.kind).toEqual({ ...start, ...preset });
      }
    }
  });

  it("draws every indicator over the bars it is given, one value per bar", () => {
    for (const definition of STUDIES) {
      const output = buildStudy(one(definition.kind), bars);
      expect(output.pane, definition.kind).toBe(definition.pane);
      for (const line of output.lines) expect(line.values, definition.kind).toHaveLength(bars.length);
      if (output.histogram !== null) {
        expect(output.histogram.values, definition.kind).toHaveLength(bars.length);
        expect(output.histogram.rising, definition.kind).toHaveLength(bars.length);
      }
      for (const item of output.legend) expect([0, bars.length], definition.kind).toContain(item.values.length);
      // Something is there to see on the last bar.
      const numbers = [...output.lines.map((line) => line.values), ...(output.histogram === null ? [] : [output.histogram.values])];
      const seen = numbers.some((values) => Number.isFinite(values.at(-1))) || (output.swings ?? []).length > 0;
      expect(seen, definition.kind).toBe(true);
    }
  });

  it("draws nothing and does not fail on an empty chart", () => {
    for (const definition of STUDIES) {
      const output = buildStudy(one(definition.kind), []);
      for (const line of output.lines) expect(line.values, definition.kind).toEqual([]);
    }
  });

  it("writes the settings into the name on the chart", () => {
    expect(studyTitle(one("sma"))).toBe("SMA 50");
    expect(studyTitle(one("bollinger"))).toBe("BB 20 2");
    expect(studyTitle(one("psar"))).toBe("SAR 0.02 0.2");
    expect(studyTitle(one("macd"))).toBe("MACD 12 26 9");
    expect(studyTitle(one("swings"))).toBe("Развороты ±10");
    expect(studyTitle(one("donchian"))).toBe("Экстремум 20");
  });

  it("marks RSI at 30 and 70, and at 5 and 95 for the two-bar one", () => {
    expect(buildStudy(one("rsi"), bars).guides).toEqual([30, 70]);
    expect(buildStudy(one("rsi", { period: 2 }), bars).guides).toEqual([5, 95]);
  });

  it("draws the supertrend on one side of the price at a time", () => {
    const [up, down] = buildStudy(one("supertrend", { period: 5, width: 1 }), bars).lines;
    const both = bars.filter((_, index) => Number.isFinite(up?.values[index]) && Number.isFinite(down?.values[index]));
    expect(both).toEqual([]);
    expect(up?.values.some((value) => Number.isFinite(value))).toBe(true);
    expect(down?.values.some((value) => Number.isFinite(value))).toBe(true);
  });

  it("takes the 20-bar extreme from the bars before, as the strategies do", () => {
    const output = buildStudy(one("donchian", { period: 3 }), bars);
    const highs = bars.slice(7, 10).map((bar) => bar.high);
    expect(output.lines[0]?.values[10]).toBe(Math.max(...highs));
    expect(output.lines[0]?.values[2]).toBeNaN();
  });
});

describe("settings", () => {
  it("brings a setting to its limits and its step", () => {
    expect(cleanParams("bollinger", { period: 1000, width: 2.04 })).toEqual({ period: 500, width: 2 });
    expect(cleanParams("bollinger", { period: 0, width: 0.26 })).toEqual({ period: 2, width: 0.5 });
    expect(cleanParams("sma", { period: 20.6 })).toEqual({ period: 21 });
  });

  it("falls back to the starting value for anything that is not a number", () => {
    expect(cleanParams("sma", { period: "20" })).toEqual({ period: 50 });
    expect(cleanParams("sma", { period: Number.NaN })).toEqual({ period: 50 });
    expect(cleanParams("sma", {})).toEqual({ period: 50 });
  });
});

describe("the list on the chart", () => {
  it("gives a second average another period and another colour", () => {
    const list = addStudy(addStudy(addStudy([], "sma"), "sma"), "sma");
    expect(list.map(studyTitle)).toEqual(["SMA 50", "SMA 200", "SMA 20"]);
    expect(list.map((item) => item.color)).toEqual(STUDY_COLORS.slice(0, 3));
    expect(new Set(list.map((item) => item.id)).size).toBe(3);
  });

  it("gives a freed colour and a free id to the next one", () => {
    const three = addStudy(addStudy(addStudy([], "sma"), "ema"), "wma");
    const without = three.filter((item) => item.kind !== "ema");
    const again = addStudy(without, "sma");
    expect(again.at(-1)?.color).toBe(STUDY_COLORS[1]);
    expect(again.at(-1)?.id).toBe("sma-2");
  });

  it("reuses the colour used least when all are taken", () => {
    let list: StudyInstance[] = [];
    for (let count = 0; count < STUDY_COLORS.length; count += 1) list = addStudy(list, "ema");
    expect(new Set(list.map((item) => item.color)).size).toBe(STUDY_COLORS.length);
    expect(nextColor(list)).toBe(STUDY_COLORS[0]);
  });

  it("holds no more than ten indicators and four panes", () => {
    let panes: StudyInstance[] = [];
    for (const kind of ["rsi", "macd", "atr", "adx"] as const) panes = addStudy(panes, kind);
    expect(panes).toHaveLength(MAX_PANES);
    expect(addProblem(panes, "cci")).toMatch(/панел/);
    expect(addStudy(panes, "cci")).toEqual(panes);
    expect(addProblem(panes, "sma")).toBeNull();

    let full = panes;
    while (full.length < MAX_STUDIES) full = addStudy(full, "ema");
    expect(addProblem(full, "sma")).toMatch(/уберите/);
    expect(addStudy(full, "sma")).toHaveLength(MAX_STUDIES);
  });

  it("shows an indicator that is already there instead of adding a copy", () => {
    const hidden = updateStudy(addStudy([], "rsi", { period: 2 }), "rsi-1", { hidden: true });
    const shown = ensureStudy(hidden, "rsi", { period: 2 });
    expect(shown).toHaveLength(1);
    expect(shown[0]?.hidden).toBe(false);
    expect(ensureStudy(shown, "rsi", { period: 14 }).map(studyTitle)).toEqual(["RSI 2", "RSI 14"]);
  });

  it("changes settings inside their limits and keeps a colour outside the palette out", () => {
    const list = addStudy([], "sma");
    const changed = updateStudy(list, "sma-1", { params: { period: 9999 }, color: "#ff0000" });
    expect(changed[0]).toMatchObject({ params: { period: 500 }, color: STUDY_COLORS[0] });
    expect(updateStudy(list, "sma-1", { color: STUDY_COLORS[4] })[0]?.color).toBe(STUDY_COLORS[4]);
    expect(updateStudy(list, "nobody", { hidden: true })).toEqual(list);
  });
});

describe("a line with holes", () => {
  const nan = Number.NaN;

  it("leaves the bars before the first value and after the last one empty", () => {
    expect(linePoints([nan, nan, 5, 6, nan])).toEqual([null, null, { value: 5, hidden: false }, { value: 6, hidden: false }, null]);
    expect(linePoints([nan, nan])).toEqual([null, null]);
    expect(linePoints([])).toEqual([]);
  });

  it("hides the last point before a hole and fills the hole with the next value", () => {
    expect(linePoints([1, 2, nan, nan, 7, 8])).toEqual([
      { value: 1, hidden: false },
      { value: 2, hidden: true },
      { value: 7, hidden: true },
      { value: 7, hidden: true },
      { value: 7, hidden: false },
      { value: 8, hidden: false },
    ]);
  });

  it("hides the point before a bar that starts a new stretch", () => {
    expect(linePoints([1, 2, 3, 4], [2])).toEqual([
      { value: 1, hidden: false },
      { value: 2, hidden: true },
      { value: 3, hidden: false },
      { value: 4, hidden: false },
    ]);
  });

  it("keeps a whole line as it is", () => {
    expect(linePoints([3, 4, 5])).toEqual([3, 4, 5].map((value) => ({ value, hidden: false })));
  });
});

describe("a break in the history", () => {
  it("finds the first bar after the hidden set, and none when the bars lie on one side", () => {
    const times = [10, 20, 30, 100, 110].map((time) => ({ time }));
    expect(restartIndex(times, 90)).toBe(3);
    expect(restartIndex(times, 100)).toBe(3);
    expect(restartIndex(times, null)).toBe(0);
    expect(restartIndex(times, 5)).toBe(0);
    expect(restartIndex(times, 500)).toBe(0);
  });

  it("computes each side on its own", () => {
    const sums = (part: readonly number[]): number[] => part.map((_, index) => part.slice(0, index + 1).reduce((total, value) => total + value, 0));
    expect(acrossBreak([1, 2, 3, 10, 20], 3, sums)).toEqual([1, 3, 6, 10, 30]);
    expect(acrossBreak([1, 2, 3], 0, sums)).toEqual([1, 3, 6]);
    expect(acrossBreak([1, 2, 3], 3, sums)).toEqual([1, 3, 6]);
  });

  it("starts every indicator again after the break and keeps one value per bar", () => {
    const restart = 40;
    for (const definition of STUDIES) {
      const instance = addStudy([], definition.kind)[0] as StudyInstance;
      const whole = buildStudy(instance, bars, restart);
      const before = buildStudy(instance, bars.slice(0, restart));
      const after = buildStudy(instance, bars.slice(restart));
      whole.lines.forEach((item, index) => {
        expect(item.values, definition.kind).toHaveLength(bars.length);
        expect(item.values.slice(0, restart), definition.kind).toEqual(before.lines[index]?.values);
        expect(item.values.slice(restart), definition.kind).toEqual(after.lines[index]?.values);
      });
      whole.legend.forEach((item, index) => {
        expect(item.values, definition.kind).toEqual([...(before.legend[index]?.values ?? []), ...(after.legend[index]?.values ?? [])]);
      });
      if (whole.histogram !== null) {
        expect(whole.histogram.values).toHaveLength(bars.length);
        expect(whole.histogram.rising).toHaveLength(bars.length);
      }
    }
  });

  it("does not carry an average across the break", () => {
    const instance = addStudy([], "sma", { period: 20 })[0] as StudyInstance;
    const values = buildStudy(instance, bars, 40).lines[0]?.values ?? [];
    // Bars 40…58 are the first nineteen after the break: an average of twenty has no value there yet.
    expect(values.slice(40, 59).every((value) => Number.isNaN(value))).toBe(true);
    const tail = bars.slice(40).reduce((total, bar) => total + bar.close, 0) / 20;
    expect(values[59]).toBeCloseTo(tail, 6);
    expect(Number.isFinite(values[39])).toBe(true);
  });

  it("does not join a line across the break, even one that has a value on every bar", () => {
    const output = buildStudy(one("obv"), bars, 40);
    expect(output.lines[0]?.breaks).toEqual([40]);
    expect(output.lines[0]?.values[40]).toBe(0);
    const vwapLine = buildStudy(one("vwap"), bars, 40).lines[0];
    const before = buildStudy(one("vwap"), bars.slice(0, 40)).lines[0]?.breaks ?? [];
    const after = buildStudy(one("vwap"), bars.slice(40)).lines[0]?.breaks ?? [];
    expect(vwapLine?.breaks).toEqual([...before, 40, ...after.map((at) => at + 40)]);
  });

  it("moves the reversal levels found after the break to their bars", () => {
    const instance = addStudy([], "swings", { wings: 2 })[0] as StudyInstance;
    const whole = buildStudy(instance, bars, 30);
    const before = buildStudy(instance, bars.slice(0, 30)).swings ?? [];
    const after = buildStudy(instance, bars.slice(30)).swings ?? [];
    expect(after.length).toBeGreaterThan(0);
    expect(whole.swings).toHaveLength(before.length + after.length);
    const moved = (whole.swings ?? []).slice(before.length);
    moved.forEach((level, index) => {
      expect(level.index).toBe((after[index]?.index ?? 0) + 30);
      expect(level.endIndex).toBe((after[index]?.endIndex ?? 0) + 30);
      expect(level.price).toBe(bars[level.index]?.[level.kind === "high" ? "high" : "low"]);
    });
    expect(before.every((level) => level.endIndex < 30)).toBe(true);
  });
});

describe("what a strategy reads", () => {
  it("shows the trend average, the exit average and RSI(2) for every variant of the RSI(2) pullback", () => {
    for (const name of ["Rsi2ReversionD1", "Rsi2ReversionIndexD1", "Rsi2ReversionIndexH1", "Rsi2ReversionIndexD1At9Tashkent"]) {
      expect(withStrategyStudies([], name).map(studyTitle)).toEqual(["SMA 200", "SMA 5", "RSI 2"]);
    }
    expect(strategyStudies("Rsi2IndexControl")).toEqual([]);
    expect(strategyStudies("TrendD1")).toEqual([]);
    expect(withStrategyStudies([], "BreakoutRetestV1-B").map(studyTitle)).toEqual(["SMA 200"]);
  });

  it("uses what is already on the chart and brings a hidden one back", () => {
    const own = updateStudy(addStudy(addStudy([], "sma", { period: 200 }), "rsi", { period: 14 }), "sma-1", { hidden: true });
    const shown = withStrategyStudies(own, "Rsi2ReversionIndexD1At9Tashkent");
    expect(shown.map(studyTitle)).toEqual(["SMA 200", "RSI 14", "SMA 5", "RSI 2"]);
    expect(shown.every((item) => !item.hidden)).toBe(true);
    expect(withStrategyStudies(shown, "Rsi2ReversionIndexD1At9Tashkent")).toEqual(shown);
  });

  it("leaves out what does not fit", () => {
    const full = Array.from({ length: MAX_STUDIES }, () => 0).reduce<StudyInstance[]>((list, _, index) => addStudy(list, "ema", { period: 10 + index }), []);
    expect(full).toHaveLength(MAX_STUDIES);
    expect(withStrategyStudies(full, "Rsi2ReversionD1")).toEqual(full);
  });
});

describe("tick volume on the chart", () => {
  it("draws the volume as columns coloured by the candle and its average as a line", () => {
    const output = buildStudy(one("volume", { period: 3 }), bars);
    expect(output.pane).toBe("own");
    expect(output.decimals).toBe(0);
    expect(output.histogram?.values).toEqual(bars.map((bar) => bar.tickVolume));
    expect(output.histogram?.rising).toEqual(bars.map((bar) => bar.close >= bar.open));
    const average = output.lines[0]?.values ?? [];
    expect(average[2]).toBeCloseTo(((bars[0]?.tickVolume ?? 0) + (bars[1]?.tickVolume ?? 0) + (bars[2]?.tickVolume ?? 0)) / 3, 8);
    expect(studyTitle(one("volume"))).toBe("Vol 20");
  });

  it("picks where VWAP starts again from a list and keeps only the values of the list", () => {
    expect(one("vwap").params).toEqual({ anchor: 1 });
    expect(studyTitle(one("vwap"))).toBe("VWAP день");
    expect(studyTitle(one("vwap", { anchor: 2 }))).toBe("VWAP неделя");
    expect(studyTitle(one("vwap", { anchor: 3 }))).toBe("VWAP месяц");
    expect(cleanParams("vwap", { anchor: 2.5 })).toEqual({ anchor: 1 });
    expect(cleanParams("vwap", { anchor: 7 })).toEqual({ anchor: 1 });
    expect(cleanParams("vwap", { anchor: "2" })).toEqual({ anchor: 1 });
    expect(cleanParams("vwap", { anchor: 3 })).toEqual({ anchor: 3 });
  });

  it("breaks VWAP at the first bar of every day, so that no day is joined to the next", () => {
    // The fixture's bars are an hour apart: a server day changes every 24 bars.
    const output = buildStudy(one("vwap"), bars);
    expect(output.lines).toHaveLength(1);
    const day = (index: number): number => Math.floor((bars[index] as ChartBar).serverTime / 86_400);
    const starts = bars.map((_, index) => index).filter((index) => index > 0 && day(index) !== day(index - 1));
    expect(starts.length).toBeGreaterThan(1);
    expect(output.lines[0]?.breaks).toEqual(starts);
    // At the first bar of each day VWAP is that bar's typical price.
    for (const index of [0, ...starts]) {
      const bar = bars[index] as ChartBar;
      expect(output.lines[0]?.values[index]).toBeCloseTo((bar.high + bar.low + bar.close) / 3, 8);
    }
    // The last bar of a day is an invisible point: nothing joins it to the next day.
    const points = linePoints(output.lines[0]?.values ?? [], output.lines[0]?.breaks);
    for (const index of starts) {
      expect(points[index - 1]?.hidden, `bar ${index - 1}`).toBe(true);
      expect(points[index]?.hidden, `bar ${index}`).toBe(false);
    }
  });
});

describe("parseSetup", () => {
  it("reads back what was saved", () => {
    const setup = { type: "heikin", scale: "log", grid: false, magnet: true, studies: addStudy(addStudy([], "ema"), "macd") } as const;
    expect(parseSetup(JSON.stringify(setup))).toEqual(setup);
  });

  it("falls back to the default for anything it cannot read", () => {
    for (const text of [null, "", "{", "null", "[]", "7", '"x"']) expect(parseSetup(text), String(text)).toEqual(DEFAULT_SETUP);
    expect(parseSetup('{"type":"pie","scale":7,"studies":"all"}')).toEqual(DEFAULT_SETUP);
  });

  it("drops what it does not know and repairs the rest", () => {
    const text = JSON.stringify({
      studies: [
        { id: "a", kind: "sma", params: { period: 100000 }, color: "red" },
        { id: "a", kind: "ema", params: {}, color: STUDY_COLORS[2] },
        { id: "b", kind: "ichimoku", params: {}, color: STUDY_COLORS[2] },
        { id: "c", kind: "rsi", params: null, color: STUDY_COLORS[2], hidden: true },
        "junk",
      ],
    });
    expect(parseSetup(text).studies).toEqual([
      { id: "a", kind: "sma", params: { period: 500 }, color: STUDY_COLORS[0], hidden: false },
      { id: "c", kind: "rsi", params: { period: 14 }, color: STUDY_COLORS[2], hidden: true },
    ]);
  });

  it("keeps no more panes than the chart holds", () => {
    const studies = ["rsi", "macd", "atr", "adx", "cci", "roc"].map((kind, index) => ({ id: `s${index}`, kind, params: {}, color: STUDY_COLORS[0] }));
    expect(parseSetup(JSON.stringify({ studies })).studies.map((item) => item.kind)).toEqual(["rsi", "macd", "atr", "adx"]);
  });

  it("knows every indicator of the catalogue by its kind", () => {
    for (const definition of STUDIES) expect(studyDefinition(definition.kind)).toBe(definition);
  });
});

describe("parseDrawings", () => {
  it("reads the old list of prices as horizontal lines", () => {
    expect(parseDrawings('{"EURUSD":[1.1,1.2],"XAUUSD":[]}')).toEqual({
      EURUSD: [
        { kind: "level", price: 1.1 },
        { kind: "level", price: 1.2 },
      ],
    });
  });

  it("keeps segments with two different moments and drops the rest", () => {
    const segment = { kind: "segment", from: { time: 100, price: 1 }, to: { time: 200, price: 2 } };
    const text = JSON.stringify({
      EURUSD: [segment, { kind: "segment", from: { time: 100, price: 1 }, to: { time: 100, price: 2 } }, { kind: "level", price: "1" }, { kind: "arc" }, null],
    });
    expect(parseDrawings(text)).toEqual({ EURUSD: [segment] });
  });

  it("gives nothing for text that is not a list per instrument", () => {
    for (const text of [null, "", "{", "[]", "5", "null"]) expect(parseDrawings(text), String(text)).toEqual({});
  });
});
