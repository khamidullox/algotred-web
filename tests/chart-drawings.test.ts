import { describe, expect, it } from "vitest";
import {
  arrowHead,
  barStep,
  cleanLabel,
  DEFAULT_DRAW_COLOR,
  DRAW_COLORS,
  DRAW_KINDS,
  DRAW_TOOLS,
  distanceToSegment,
  fibPrices,
  hitShape,
  logicalToTime,
  makeDrawing,
  MAX_DRAWINGS,
  MAX_LABEL,
  measureFacts,
  parseDrawings,
  pointCount,
  positionFacts,
  positionMoney,
  rayEnd,
  shapeOf,
  timeToLogical,
  type Drawing,
} from "../src/app/_lib/chart-drawings";

describe("parseDrawings", () => {
  it("reads the old list of prices as horizontal lines", () => {
    expect(parseDrawings('{"EURUSD":[1.1,1.2],"XAUUSD":[]}')).toEqual({
      EURUSD: [
        { id: "d0", kind: "level", points: [{ time: 0, price: 1.1 }], color: DEFAULT_DRAW_COLOR, text: "", label: "", width: 1 },
        { id: "d1", kind: "level", points: [{ time: 0, price: 1.2 }], color: DEFAULT_DRAW_COLOR, text: "", label: "", width: 1 },
      ],
    });
  });

  it("reads the horizontal lines and segments of TZ 17.57", () => {
    const text = JSON.stringify({
      EURUSD: [
        { kind: "level", price: 1.15 },
        { kind: "segment", from: { time: 100, price: 1 }, to: { time: 200, price: 2 } },
        { kind: "segment", from: { time: 100, price: 1 }, to: { time: 100, price: 1 } },
        { kind: "level", price: "1" },
      ],
    });
    expect(parseDrawings(text)).toEqual({
      EURUSD: [
        { id: "d0", kind: "level", points: [{ time: 0, price: 1.15 }], color: DEFAULT_DRAW_COLOR, text: "", label: "", width: 1 },
        {
          id: "d1",
          kind: "segment",
          points: [
            { time: 100, price: 1 },
            { time: 200, price: 2 },
          ],
          color: DEFAULT_DRAW_COLOR,
          text: "",
          label: "",
          width: 1,
        },
      ],
    });
  });

  it("keeps a drawing of every kind as it was saved", () => {
    const list: Drawing[] = DRAW_KINDS.map((kind, index) => ({
      id: `k${index}`,
      kind,
      points: Array.from({ length: pointCount(kind) }, (_, k) => ({ time: 1000 + k * 60, price: 1.1 + k * 0.01 })),
      color: DRAW_COLORS[index % DRAW_COLORS.length] as string,
      text: kind === "text" ? "заметка" : "",
      label: kind === "text" ? "" : `имя ${index}`,
      width: ((index % 3) + 1) as 1 | 2 | 3,
    }));
    expect(parseDrawings(JSON.stringify({ EURUSD: list }))).toEqual({ EURUSD: list });
  });

  it("drops what cannot be drawn: wrong number of points, unknown kinds, empty notes, two equal points", () => {
    const point = { time: 100, price: 1 };
    const text = JSON.stringify({
      EURUSD: [
        { id: "a", kind: "ray", points: [point], color: DEFAULT_DRAW_COLOR },
        { id: "b", kind: "arc", points: [point, point] },
        { id: "c", kind: "text", points: [point], text: "   " },
        { id: "d", kind: "rect", points: [point, point] },
        { id: "e", kind: "channel", points: [point, { time: 200, price: 2 }, { time: "x", price: 2 }] },
        null,
      ],
    });
    expect(parseDrawings(text)).toEqual({});
  });

  it("takes an unknown colour as the default one and a repeated id as a new one", () => {
    const one = { id: "same", kind: "vline", points: [{ time: 5, price: 1 }], color: "red" };
    const result = parseDrawings(JSON.stringify({ EURUSD: [one, one] })).EURUSD ?? [];
    expect(result.map((item) => item.color)).toEqual([DEFAULT_DRAW_COLOR, DEFAULT_DRAW_COLOR]);
    expect(new Set(result.map((item) => item.id)).size).toBe(2);
  });

  it("reads no more than the last MAX_DRAWINGS of an instrument", () => {
    const list = Array.from({ length: MAX_DRAWINGS + 5 }, (_, index) => index + 1);
    const result = parseDrawings(JSON.stringify({ EURUSD: list })).EURUSD ?? [];
    expect(result).toHaveLength(MAX_DRAWINGS);
    expect(result[0]?.points[0]?.price).toBe(6);
  });

  it("gives nothing for text that is not a list per instrument", () => {
    for (const text of [null, "", "{", "[]", "5", "null"]) expect(parseDrawings(text), String(text)).toEqual({});
  });
});

describe("makeDrawing", () => {
  it("rounds prices to the digits and times to whole seconds, and keeps text only for notes", () => {
    const made = makeDrawing("segment", [{ time: 100.4, price: 1.123456 }, { time: 200, price: 1.2 }], 4, "#338ced", "x");
    expect(made.points).toEqual([
      { time: 100, price: 1.1235 },
      { time: 200, price: 1.2 },
    ]);
    expect(made.color).toBe("#338ced");
    expect(made.text).toBe("");
    expect(makeDrawing("text", [{ time: 1, price: 1 }], 2, "pink", "  уровень  ")).toMatchObject({ color: DEFAULT_DRAW_COLOR, text: "уровень" });
    expect(makeDrawing("level", [{ time: 1, price: 1 }], 2).id).not.toBe(makeDrawing("level", [{ time: 1, price: 1 }], 2).id);
  });

  it("has a tool with as many steps as points for every kind", () => {
    expect(DRAW_TOOLS.map((tool) => tool.kind).sort()).toEqual([...DRAW_KINDS].sort());
    expect(DRAW_KINDS.map(pointCount)).toEqual([2, 2, 2, 1, 1, 1, 3, 2, 2, 2, 1, 2, 3, 3]);
  });
});

describe("time axis", () => {
  // Hourly bars with a weekend gap after the third.
  const times = [0, 3600, 7200, 7200 + 49 * 3600, 7200 + 50 * 3600];

  it("finds the usual step between bars", () => {
    expect(barStep(times)).toBe(3600);
    expect(barStep([])).toBe(60);
  });

  it("puts a bar's own moment on its number and a moment between bars between them", () => {
    expect(timeToLogical(times, 3600, 3600)).toBe(1);
    expect(timeToLogical(times, 5400, 3600)).toBe(1.5);
    // Across the weekend the gap counts as one step.
    expect(timeToLogical(times, 7200 + 24.5 * 3600, 3600)).toBeCloseTo(2.5, 10);
  });

  it("counts on by the step before the first bar and after the last", () => {
    expect(timeToLogical(times, -7200, 3600)).toBe(-2);
    expect(timeToLogical(times, 7200 + 53 * 3600, 3600)).toBe(7);
  });

  it("turns a bar number back into the same moment", () => {
    for (const time of [-7200, 0, 1800, 3600, 7200 + 10 * 3600, 7200 + 50 * 3600, 7200 + 60 * 3600]) {
      expect(logicalToTime(times, timeToLogical(times, time, 3600), 3600)).toBe(time);
    }
    expect(Number.isNaN(timeToLogical([], 5, 60))).toBe(true);
  });
});

describe("Fibonacci and ruler", () => {
  it("puts level 0 at the end of the move and 1 at its start", () => {
    const levels = fibPrices({ time: 0, price: 1.2 }, { time: 10, price: 1.0 });
    expect(levels.map((item) => item.level)).toEqual([0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]);
    expect(levels[0]?.price).toBe(1.0);
    expect(levels[3]?.price).toBeCloseTo(1.1, 12);
    expect(levels[4]?.price).toBeCloseTo(1.1236, 12);
    expect(levels[6]?.price).toBe(1.2);
  });

  it("measures the change, its percent and the bars", () => {
    const facts = measureFacts({ time: 0, price: 100 }, { time: 10, price: 95 }, 12.4);
    expect(facts.change).toBe(-5);
    expect(facts.percent).toBe(-5);
    expect(facts.bars).toBe(12);
  });
});

describe("screen geometry", () => {
  it("runs a ray on to the edge of the pane past its second point", () => {
    expect(rayEnd({ x: 10, y: 50 }, { x: 20, y: 50 }, 100, 80)).toEqual({ x: 100, y: 50 });
    expect(rayEnd({ x: 10, y: 10 }, { x: 20, y: 20 }, 100, 50)).toEqual({ x: 50, y: 50 });
    expect(rayEnd({ x: 50, y: 50 }, { x: 40, y: 50 }, 100, 80)).toEqual({ x: 0, y: 50 });
    expect(rayEnd({ x: 5, y: 5 }, { x: 5, y: 5 }, 100, 80)).toEqual({ x: 5, y: 5 });
  });

  it("measures the distance to a segment, its ends included", () => {
    expect(distanceToSegment({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(3);
    expect(distanceToSegment({ x: 13, y: 4 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(5);
  });

  it("draws an extended line across the whole pane both ways", () => {
    const shape = shapeOf("line", [{ x: 40, y: 40 }, { x: 60, y: 40 }], 100, 80);
    expect(shape.lines).toEqual([[{ x: 0, y: 40 }, { x: 100, y: 40 }]]);
  });

  it("builds a channel parallel to its first line through the third point", () => {
    const shape = shapeOf("channel", [{ x: 0, y: 50 }, { x: 100, y: 30 }, { x: 50, y: 60 }], 200, 100);
    // The line at x = 50 is at 40: the second border is 20 px lower all along.
    expect(shape.lines[1]).toEqual([{ x: 0, y: 70 }, { x: 100, y: 50 }]);
    expect(shape.dashed[0]).toEqual([{ x: 0, y: 60 }, { x: 100, y: 40 }]);
    expect(shape.handles[2]).toEqual({ x: 50, y: 60 });
  });

  it("draws the Fibonacci levels between the two points only", () => {
    const shape = shapeOf("fib", [{ x: 30, y: 100 }, { x: 10, y: 0 }], 200, 200);
    expect(shape.lines).toHaveLength(7);
    expect(shape.lines[0]).toEqual([{ x: 10, y: 0 }, { x: 30, y: 0 }]);
    expect(shape.lines[6]).toEqual([{ x: 10, y: 100 }, { x: 30, y: 100 }]);
    expect(shape.lines[3]?.[0].y).toBe(50);
  });

  it("gives horizontal and vertical lines no handle and the full pane", () => {
    expect(shapeOf("level", [{ x: 999, y: 20 }], 100, 80)).toMatchObject({ lines: [[{ x: 0, y: 20 }, { x: 100, y: 20 }]], handles: [null] });
    expect(shapeOf("vline", [{ x: 30, y: 999 }], 100, 80)).toMatchObject({ lines: [[{ x: 30, y: 0 }, { x: 30, y: 80 }]], handles: [null] });
  });

  it("takes hold of a handle first, then a line, then a filled area", () => {
    const segment = shapeOf("segment", [{ x: 0, y: 0 }, { x: 100, y: 0 }], 200, 200);
    expect(hitShape(segment, { x: 98, y: 3 })).toBe(1);
    expect(hitShape(segment, { x: 50, y: 4 })).toBe("body");
    expect(hitShape(segment, { x: 50, y: 7 })).toBeNull();
    const rect = shapeOf("rect", [{ x: 10, y: 10 }, { x: 60, y: 40 }], 200, 200);
    expect(hitShape(rect, { x: 30, y: 25 })).toBe("body");
    expect(hitShape(rect, { x: 80, y: 25 })).toBeNull();
    const note = shapeOf("text", [{ x: 10, y: 10 }], 200, 200);
    expect(hitShape(note, { x: 40, y: 15 }, { x: 10, y: 5, width: 50, height: 16 })).toBe("body");
  });
});

describe("arrows, positions and names (TZ 17.62)", () => {
  it("works out a long position: risk, reward and their ratio", () => {
    const facts = positionFacts("long", [
      { time: 0, price: 1.1 },
      { time: 60, price: 1.09 },
      { time: 60, price: 1.13 },
    ]);
    expect(facts.risk).toBeCloseTo(0.01, 10);
    expect(facts.reward).toBeCloseTo(0.03, 10);
    expect(facts.ratio).toBeCloseTo(3, 10);
    expect(facts.sound).toBe(true);
  });

  it("mirrors a short position and flags a stop on the wrong side", () => {
    const short = positionFacts("short", [
      { time: 0, price: 1.1 },
      { time: 60, price: 1.12 },
      { time: 60, price: 1.06 },
    ]);
    expect(short.ratio).toBeCloseTo(2, 10);
    expect(short.sound).toBe(true);
    const wrong = positionFacts("short", [
      { time: 0, price: 1.1 },
      { time: 60, price: 1.08 },
      { time: 60, price: 1.06 },
    ]);
    expect(wrong.ratio).toBeNull();
    expect(wrong.sound).toBe(false);
  });

  it("draws an arrow's head at its tip, both wings behind it", () => {
    const head = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 10);
    expect(head).toHaveLength(2);
    for (const [tip, wing] of head) {
      expect(tip).toEqual({ x: 100, y: 0 });
      expect(wing.x).toBeLessThan(100);
      expect(Math.hypot(wing.x - 100, wing.y)).toBeCloseTo(10, 10);
    }
    expect(shapeOf("arrow", [{ x: 0, y: 0 }, { x: 100, y: 0 }], 500, 300).lines).toHaveLength(3);
  });

  it("gives a position three lines from the entry to the stop's moment and a handle on each", () => {
    const shape = shapeOf("long", [{ x: 50, y: 100 }, { x: 150, y: 140 }, { x: 90, y: 20 }], 500, 300);
    expect(shape.lines.map(([a, b]) => [a.x, b.x, a.y])).toEqual([
      [50, 150, 100],
      [50, 150, 140],
      [50, 150, 20],
    ]);
    expect(shape.handles).toEqual([{ x: 50, y: 100 }, { x: 150, y: 140 }, { x: 150, y: 20 }]);
    expect(hitShape(shape, { x: 100, y: 60 })).toBe("body");
    expect(hitShape(shape, { x: 200, y: 60 })).toBeNull();
  });

  it("keeps a name to one line of at most MAX_LABEL characters, and none on a note", () => {
    expect(cleanLabel("  уровень \n  недели  ")).toBe("уровень недели");
    expect(cleanLabel("x".repeat(100))).toHaveLength(MAX_LABEL);
    const saved = JSON.stringify({
      EURUSD: [
        { id: "a", kind: "level", points: [{ time: 0, price: 1.1 }], color: DEFAULT_DRAW_COLOR, text: "", label: "  max   недели " },
        { id: "b", kind: "text", points: [{ time: 0, price: 1.1 }], color: DEFAULT_DRAW_COLOR, text: "заметка", label: "лишнее" },
        { id: "c", kind: "level", points: [{ time: 0, price: 1.2 }], color: DEFAULT_DRAW_COLOR, text: "", label: 5 },
      ],
    });
    expect(parseDrawings(saved).EURUSD?.map((item) => item.label)).toEqual(["max недели", "", ""]);
    expect(makeDrawing("long", [{ time: 0, price: 1 }, { time: 60, price: 0.9 }, { time: 60, price: 1.2 }], 5).label).toBe("");
  });
});

describe("the money of a position (TZ 17.62)", () => {
  const account = { deposit: 10000, riskPct: 0.5 };
  const fx = (usdSide: "quote" | "base") => ({ contractSize: 100000, usdSide, lotStep: 0.01, lotMin: 0.01, lotMax: 0, source: "конфиг проекта" });
  const at = (prices: number[]) => prices.map((price, index) => ({ time: index * 60, price }));

  it("sizes a USD-quoted pair: 20 pips of stop for 50 USD is 0.25 lots", () => {
    const money = positionMoney("long", at([1.1, 1.098, 1.104]), fx("quote"), account);
    expect(money?.allowed).toBe(50);
    expect(money?.lots).toBe(0.25);
    expect(money?.lossAtStop).toBeCloseTo(50, 6);
    expect(money?.profitAtTake).toBeCloseTo(100, 6);
  });

  it("converts a USD-based pair at the stop and at the take, not with one formula for all", () => {
    // USDJPY short: stop 150.50, take 149.00; 0.5 yen of stop per lot is 50 000 yen = 332.23 USD at 150.50.
    const money = positionMoney("short", at([150, 150.5, 149]), fx("base"), { deposit: 10000, riskPct: 2 });
    expect(money?.lots).toBe(0.6);
    expect(money?.lossAtStop).toBeCloseTo((0.6 * 0.5 * 100000) / 150.5, 6);
    expect(money?.profitAtTake).toBeCloseTo((0.6 * 1 * 100000) / 149, 6);
  });

  it("sizes an index by its contract and says when even the smallest lot risks too much", () => {
    const index = { ...fx("quote"), contractSize: 10 };
    expect(positionMoney("long", at([7000, 6950, 7100]), index, account)?.lots).toBe(0.1);
    const tight = positionMoney("long", at([7000, 6000, 7100]), index, { deposit: 1000, riskPct: 1 });
    expect(tight?.lots).toBe(0);
    expect(tight?.minLotLoss).toBeCloseTo(100, 6);
  });

  it("rounds to the broker's lot step and minimum, as the terminal gives them", () => {
    // MetaQuotes-Demo: 1 USD a point per lot; US500 in 0.1 lots, US2000 in whole lots.
    const us500 = { contractSize: 1, usdSide: "quote" as const, lotStep: 0.1, lotMin: 0.1, lotMax: 250, source: "терминал" };
    expect(positionMoney("long", at([7000, 6965, 7100]), us500, account)?.lots).toBe(1.4);
    const us2000 = { ...us500, lotStep: 1, lotMin: 1 };
    const money = positionMoney("long", at([2700, 2680, 2760]), us2000, account);
    expect(money?.lots).toBe(2);
    expect(money?.lossAtStop).toBeCloseTo(40, 6);
    expect(positionMoney("long", at([2700, 2600, 2760]), us2000, account)?.lots).toBe(0);
    expect(positionMoney("long", at([7000, 6999, 7100]), us500, { deposit: 1e7, riskPct: 5 })?.lots).toBe(250);
  });

  it("gives no money for a position with the stop on the wrong side", () => {
    expect(positionMoney("long", at([1.1, 1.102, 1.104]), fx("quote"), account)).toBeNull();
  });

  it("keeps the thickness, and reads an unknown one as thin", () => {
    const saved = JSON.stringify({
      EURUSD: [
        { id: "a", kind: "level", points: [{ time: 0, price: 1.1 }], color: DEFAULT_DRAW_COLOR, text: "", label: "", width: 3 },
        { id: "b", kind: "level", points: [{ time: 0, price: 1.2 }], color: DEFAULT_DRAW_COLOR, text: "", label: "", width: 7 },
      ],
    });
    expect(parseDrawings(saved).EURUSD?.map((item) => item.width)).toEqual([3, 1]);
  });
});
