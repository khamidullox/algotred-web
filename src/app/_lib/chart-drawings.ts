// Lines and figures the person draws on the chart page (TZ 17.57, 17.59): what
// each tool is, how a drawing is kept in the browser, and the arithmetic the
// chart needs to place, draw and pick one. Points are kept as UTC seconds and
// prices, not as bar numbers, so a drawing stays where it was on every
// timeframe and after more history is loaded. Arrows, long and short
// positions and the names of lines since TZ 17.62.
import { lotHint } from "../../signals/lot-hint";
import { STUDY_COLORS, STUDY_COLOR_NAMES } from "./chart-studies";

export interface DrawPoint {
  /** UTC seconds; it may lie between bars or after the last one. */
  readonly time: number;
  readonly price: number;
}

export const DRAW_KINDS = ["segment", "ray", "line", "hray", "level", "vline", "channel", "rect", "fib", "measure", "text", "arrow", "long", "short"] as const;
export type DrawKind = (typeof DRAW_KINDS)[number];

export interface Drawing {
  readonly id: string;
  readonly kind: DrawKind;
  readonly points: readonly DrawPoint[];
  readonly color: string;
  /** The words of a text note; empty for every other kind. */
  readonly text: string;
  /** The name the person gave a line or figure, written next to it; empty when none (and for a note). */
  readonly label: string;
  /** Thickness of the lines: 1 thin, 2 middle, 3 thick (TZ 17.62). */
  readonly width: DrawWidth;
}

export const DRAW_WIDTHS = [1, 2, 3] as const;
export type DrawWidth = (typeof DRAW_WIDTHS)[number];
export const DRAW_WIDTH_NAMES: Readonly<Record<DrawWidth, string>> = { 1: "тонкая", 2: "средняя", 3: "толстая" };
/** Pixels of a line of each thickness; a selected drawing is half a pixel thicker. */
export const DRAW_WIDTH_PX: Readonly<Record<DrawWidth, number>> = { 1: 1.5, 2: 2.5, 3: 3.5 };

export type DrawGroup = "lines" | "shapes" | "positions" | "other";
export const DRAW_GROUP_TITLES: Readonly<Record<DrawGroup, string>> = {
  lines: "Линии",
  shapes: "Каналы и фигуры",
  positions: "Позиции",
  other: "Ещё",
};

export interface DrawTool {
  readonly kind: DrawKind;
  readonly title: string;
  readonly group: DrawGroup;
  /** What to click, one sentence per point still to be placed. */
  readonly steps: readonly string[];
}

export const DRAW_TOOLS: readonly DrawTool[] = [
  { kind: "segment", title: "Трендовая линия", group: "lines", steps: ["Кликните первую точку линии.", "Кликните вторую точку."] },
  { kind: "ray", title: "Луч", group: "lines", steps: ["Кликните начало луча.", "Кликните точку, через которую он пойдёт вправо."] },
  { kind: "line", title: "Продлённая линия", group: "lines", steps: ["Кликните первую точку.", "Кликните вторую: линия пройдёт через обе от края до края."] },
  { kind: "hray", title: "Горизонтальный луч", group: "lines", steps: ["Кликните точку: луч пойдёт от неё вправо."] },
  { kind: "level", title: "Горизонтальная линия", group: "lines", steps: ["Кликните по графику: линия встанет на эту цену."] },
  { kind: "vline", title: "Вертикальная линия", group: "lines", steps: ["Кликните по графику: линия встанет на эту свечу."] },
  {
    kind: "channel",
    title: "Параллельный канал",
    group: "shapes",
    steps: ["Кликните первую точку основной линии.", "Кликните вторую точку основной линии.", "Кликните, где пройдёт вторая граница канала."],
  },
  { kind: "rect", title: "Прямоугольник", group: "shapes", steps: ["Кликните первый угол.", "Кликните противоположный угол."] },
  { kind: "fib", title: "Коррекция Фибоначчи", group: "other", steps: ["Кликните начало движения.", "Кликните конец движения."] },
  { kind: "measure", title: "Линейка", group: "other", steps: ["Кликните, откуда мерить.", "Кликните, докуда мерить."] },
  { kind: "text", title: "Текст", group: "other", steps: ["Кликните, где будет надпись."] },
  { kind: "arrow", title: "Стрелка", group: "other", steps: ["Кликните, откуда стрелка.", "Кликните, куда она показывает."] },
  {
    kind: "long",
    title: "Длинная позиция",
    group: "positions",
    steps: ["Кликните вход: свеча и цена.", "Кликните стоп ниже входа: по нему же встанет правый край.", "Кликните тейк выше входа."],
  },
  {
    kind: "short",
    title: "Короткая позиция",
    group: "positions",
    steps: ["Кликните вход: свеча и цена.", "Кликните стоп выше входа: по нему же встанет правый край.", "Кликните тейк ниже входа."],
  },
];

/** The facts of a long or short position drawn on the chart: what the box says. */
export interface PositionFacts {
  readonly entry: number;
  readonly stop: number;
  readonly take: number;
  /** Distance from the entry to the stop and to the take, in price; positive when on the right side. */
  readonly risk: number;
  readonly reward: number;
  /** Reward over risk; null when the stop is not on the losing side of the entry. */
  readonly ratio: number | null;
  /** False when the stop or the take sits on the wrong side of the entry for this direction. */
  readonly sound: boolean;
}

export function positionFacts(kind: "long" | "short", points: readonly DrawPoint[]): PositionFacts {
  const entry = (points[0] as DrawPoint).price;
  const stop = (points[1] ?? points[0] as DrawPoint).price;
  const take = (points[2] ?? points[0] as DrawPoint).price;
  const sign = kind === "long" ? 1 : -1;
  const risk = sign * (entry - stop);
  const reward = sign * (take - entry);
  return { entry, stop, take, risk, reward, ratio: risk > 0 ? reward / risk : null, sound: risk > 0 && reward > 0 };
}

/**
 * What one lot of an instrument is and how lots may be chosen (TZ 17.63): the
 * broker's facts from the MT5 indicator where it passes them (as the "Signals"
 * page counts), else the project's config with the usual 0.01 lots.
 */
export interface Contract {
  /** Units of the quote currency one lot gains or loses per 1.0 of price. */
  readonly contractSize: number;
  /** "quote": the price is in USD; "base": USD is bought or sold and the result is in the other currency. */
  readonly usdSide: "quote" | "base";
  readonly lotStep: number;
  readonly lotMin: number;
  /** 0 when there is no upper limit. */
  readonly lotMax: number;
  /** Where the facts come from, in words: "терминал MetaQuotes-Demo" or "конфиг проекта". */
  readonly source: string;
}

/** The account the position's money is counted for: USD, as the project's account. */
export interface RiskAccount {
  readonly deposit: number;
  readonly riskPct: number;
}

/** Lots of an instrument the terminal does not describe, as the project and the "Signals" page round them. */
export const POSITION_LOT_STEP = 0.01;

const goodNumber = (value: unknown, positive: boolean): boolean =>
  typeof value === "number" && Number.isFinite(value) && (positive ? value > 0 : value >= 0);

/** True when a value read from a file is a whole contract. */
export function isContract(value: unknown): value is Contract {
  if (typeof value !== "object" || value === null) return false;
  const raw = value as Record<string, unknown>;
  return (
    goodNumber(raw.contractSize, true) &&
    (raw.usdSide === "quote" || raw.usdSide === "base") &&
    goodNumber(raw.lotStep, true) &&
    goodNumber(raw.lotMin, true) &&
    goodNumber(raw.lotMax, false) &&
    typeof raw.source === "string" &&
    raw.source.length <= 80
  );
}

/** The money of a long or short position drawn on the chart (TZ 17.62). */
export interface PositionMoney {
  /** deposit × risk% / 100: what may be lost at the stop. */
  readonly allowed: number;
  /** Lots that lose at most `allowed` at the stop, rounded down; 0 when even the smallest lot loses more. */
  readonly lots: number;
  readonly lotDigits: number;
  /** USD lost at the stop and made at the take with `lots`. */
  readonly lossAtStop: number;
  readonly profitAtTake: number;
  /** USD lost at the stop with the smallest lot. */
  readonly minLotLoss: number;
  readonly lotMin: number;
}

/**
 * Lot and money of a position, as the engine counts a trade (TZ 7.4): one lot
 * moves `contractSize` units of the quote currency per 1.0 of price; for a
 * USD-based pair that amount becomes USD at the price where it is taken, the
 * stop for the loss and the take for the profit. Null when the position is not
 * sound or the account gives nothing to risk. Without spread, commission and swap.
 */
export function positionMoney(
  kind: "long" | "short",
  points: readonly DrawPoint[],
  contract: Contract,
  account: RiskAccount,
): PositionMoney | null {
  const facts = positionFacts(kind, points);
  if (!facts.sound) return null;
  const usdPerPoint = (price: number): number => (contract.usdSide === "quote" ? contract.contractSize : contract.contractSize / price);
  const allowed = (account.deposit * account.riskPct) / 100;
  const hint = lotHint(
    { moneyPerPointPerLot: usdPerPoint(facts.stop), lotStep: contract.lotStep, lotMin: contract.lotMin, lotMax: contract.lotMax },
    allowed,
    facts.risk,
  );
  if (hint === null) return null;
  return {
    allowed,
    lots: hint.lots,
    lotDigits: hint.lotDigits,
    lossAtStop: hint.riskMoney,
    profitAtTake: hint.lots * facts.reward * usdPerPoint(facts.take),
    minLotLoss: hint.minLotRiskMoney,
    lotMin: contract.lotMin,
  };
}

export function drawTool(kind: DrawKind): DrawTool {
  return DRAW_TOOLS.find((tool) => tool.kind === kind) as DrawTool;
}

/** How many clicks place a drawing of each kind. */
export function pointCount(kind: DrawKind): number {
  return drawTool(kind).steps.length;
}

/** Levels of the Fibonacci tool, as shares of the move from its end (0) back to its start (1). */
export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1] as const;

/** Price of each level: 0 at the second point, 1 at the first, as TradingView draws it. */
export function fibPrices(from: DrawPoint, to: DrawPoint): { level: number; price: number }[] {
  return FIB_LEVELS.map((level) => ({ level, price: to.price + (from.price - to.price) * level }));
}

export const DEFAULT_DRAW_COLOR = "var(--accent)";
export const DRAW_COLORS: readonly string[] = [DEFAULT_DRAW_COLOR, ...STUDY_COLORS, "var(--text)"];
export const DRAW_COLOR_NAMES: Readonly<Record<string, string>> = {
  [DEFAULT_DRAW_COLOR]: "основной",
  ...STUDY_COLOR_NAMES,
  "var(--text)": "цвет текста",
};

/** Per instrument; older drawings beyond it are not read back. */
export const MAX_DRAWINGS = 200;
export const MAX_TEXT = 120;
export const MAX_LABEL = 40;

let made = 0;
export function newDrawingId(): string {
  made += 1;
  return `${Date.now().toString(36)}${made.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

/** A drawing put together from its clicks: the price is rounded to the instrument's digits. */
export function makeDrawing(kind: DrawKind, points: readonly DrawPoint[], digits: number, color = DEFAULT_DRAW_COLOR, text = ""): Drawing {
  return {
    id: newDrawingId(),
    kind,
    points: points.map((point) => ({ time: Math.round(point.time), price: Number(point.price.toFixed(digits)) })),
    color: DRAW_COLORS.includes(color) ? color : DEFAULT_DRAW_COLOR,
    text: kind === "text" ? text.trim().slice(0, MAX_TEXT) : "",
    label: "",
    width: 1,
  };
}

/** A name as it is kept: one line, trimmed, not longer than MAX_LABEL. */
export function cleanLabel(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, MAX_LABEL);
}

const isPoint = (value: unknown): value is DrawPoint =>
  typeof value === "object" &&
  value !== null &&
  Number.isFinite((value as { time?: unknown }).time) &&
  Number.isFinite((value as { price?: unknown }).price);

const samePoint = (a: DrawPoint, b: DrawPoint): boolean => a.time === b.time && a.price === b.price;

/** One drawing of the browser's copy, or null when it is not one. */
function readDrawing(item: unknown, fallbackId: string): Drawing | null {
  if (typeof item === "number") {
    // The page before TZ 17.57 kept a list of prices: horizontal lines.
    return Number.isFinite(item) ? { id: fallbackId, kind: "level", points: [{ time: 0, price: item }], color: DEFAULT_DRAW_COLOR, text: "", label: "", width: 1 } : null;
  }
  if (typeof item !== "object" || item === null) return null;
  const raw = item as Record<string, unknown>;
  const id = typeof raw.id === "string" && /^[\w-]{1,40}$/.test(raw.id) ? raw.id : fallbackId;
  const color = typeof raw.color === "string" && DRAW_COLORS.includes(raw.color) ? raw.color : DEFAULT_DRAW_COLOR;
  // The two kinds of TZ 17.57 kept their points under other names.
  if (raw.points === undefined && raw.kind === "level") {
    return typeof raw.price === "number" && Number.isFinite(raw.price)
      ? { id, kind: "level", points: [{ time: 0, price: raw.price }], color, text: "", label: "", width: 1 }
      : null;
  }
  if (raw.points === undefined && raw.kind === "segment") {
    const { from, to } = raw;
    return isPoint(from) && isPoint(to) && !samePoint(from, to)
      ? { id, kind: "segment", points: [{ time: from.time, price: from.price }, { time: to.time, price: to.price }], color, text: "", label: "", width: 1 }
      : null;
  }
  const kind = raw.kind;
  if (typeof kind !== "string" || !(DRAW_KINDS as readonly string[]).includes(kind)) return null;
  const drawKind = kind as DrawKind;
  const points = raw.points;
  if (!Array.isArray(points) || points.length !== pointCount(drawKind) || !points.every(isPoint)) return null;
  const clean = (points as DrawPoint[]).map((point) => ({ time: point.time, price: point.price }));
  if (clean.length >= 2 && samePoint(clean[0] as DrawPoint, clean[1] as DrawPoint)) return null;
  let text = "";
  if (drawKind === "text") {
    text = typeof raw.text === "string" ? raw.text.trim().slice(0, MAX_TEXT) : "";
    if (text === "") return null;
  }
  const label = drawKind === "text" || typeof raw.label !== "string" ? "" : cleanLabel(raw.label);
  const width = (DRAW_WIDTHS as readonly unknown[]).includes(raw.width) ? (raw.width as DrawWidth) : 1;
  return { id, kind: drawKind, points: clean, color, text, label, width };
}

/**
 * The drawings of every instrument from the text kept in the browser. Older
 * forms are read too: a list of prices per instrument (before TZ 17.57) and the
 * horizontal lines and segments of TZ 17.57.
 */
export function parseDrawings(text: string | null): Record<string, Drawing[]> {
  if (text === null) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, Drawing[]> = {};
  for (const [symbol, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    const drawings: Drawing[] = [];
    const ids = new Set<string>();
    (list as unknown[]).slice(-MAX_DRAWINGS).forEach((item, index) => {
      const drawing = readDrawing(item, `d${index}`);
      if (drawing === null) return;
      const id = ids.has(drawing.id) ? `d${index}x` : drawing.id;
      ids.add(id);
      drawings.push({ ...drawing, id });
    });
    if (drawings.length > 0) out[symbol] = drawings;
  }
  return out;
}

// --- Time axis: the chart counts bars, a drawing keeps moments ---------------

/** The usual distance between bars, seconds: the smallest gap among the last ones. */
export function barStep(times: readonly number[]): number {
  let step = Number.POSITIVE_INFINITY;
  for (let index = Math.max(1, times.length - 100); index < times.length; index++) {
    const gap = (times[index] as number) - (times[index - 1] as number);
    if (gap > 0 && gap < step) step = gap;
  }
  return Number.isFinite(step) ? step : 60;
}

/**
 * Bar number of a moment, fractional between two bars. Before the first bar and
 * after the last the bars are counted on at `step` seconds each, so a point
 * drawn in the empty space right of the last candle keeps its place.
 */
export function timeToLogical(times: readonly number[], time: number, step: number): number {
  const count = times.length;
  if (count === 0) return Number.NaN;
  const first = times[0] as number;
  const last = times[count - 1] as number;
  if (time <= first) return (time - first) / step;
  if (time >= last) return count - 1 + (time - last) / step;
  let low = 0;
  let high = count - 1;
  while (high - low > 1) {
    const middle = (low + high) >>> 1;
    if ((times[middle] as number) <= time) low = middle;
    else high = middle;
  }
  const from = times[low] as number;
  return low + (time - from) / ((times[high] as number) - from);
}

/** The moment of a bar number: the inverse of `timeToLogical`, in whole seconds. */
export function logicalToTime(times: readonly number[], logical: number, step: number): number {
  const count = times.length;
  if (count === 0) return Number.NaN;
  if (logical <= 0) return Math.round((times[0] as number) + logical * step);
  if (logical >= count - 1) return Math.round((times[count - 1] as number) + (logical - (count - 1)) * step);
  const index = Math.floor(logical);
  const from = times[index] as number;
  return Math.round(from + (logical - index) * ((times[index + 1] as number) - from));
}

// --- Screen geometry ---------------------------------------------------------

export interface Px {
  readonly x: number;
  readonly y: number;
}

/**
 * Where the line from `a` through `b` leaves the box [0, width] × [0, height]
 * going on past `b`. When `a` and `b` are one point, `b` itself.
 */
export function rayEnd(a: Px, b: Px, width: number, height: number): Px {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx === 0 && dy === 0) return b;
  let t = Number.POSITIVE_INFINITY;
  if (dx > 0) t = Math.min(t, (width - a.x) / dx);
  if (dx < 0) t = Math.min(t, (0 - a.x) / dx);
  if (dy > 0) t = Math.min(t, (height - a.y) / dy);
  if (dy < 0) t = Math.min(t, (0 - a.y) / dy);
  // Far outside the box the line still goes at least to b.
  t = Math.max(1, t);
  return { x: a.x + dx * t, y: a.y + dy * t };
}

export function distanceToSegment(p: Px, a: Px, b: Px): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

/** The two strokes of an arrow's head at `tip`, coming from `from`. */
export function arrowHead(from: Px, tip: Px, size = 10): readonly (readonly [Px, Px])[] {
  const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
  const wing = (turn: number): Px => ({ x: tip.x - size * Math.cos(angle + turn), y: tip.y - size * Math.sin(angle + turn) });
  return [
    [tip, wing(Math.PI / 7)],
    [tip, wing(-Math.PI / 7)],
  ];
}

/** What a drawing looks like on screen: lines, a filled area, and the handles its points are dragged by. */
export interface Shape {
  readonly lines: readonly (readonly [Px, Px])[];
  /** Lines drawn dashed: the middle of a channel, the trend of a Fibonacci tool. */
  readonly dashed: readonly (readonly [Px, Px])[];
  /** A closed outline filled faintly; empty when none. */
  readonly area: readonly Px[];
  /** One per stored point, in the same order; null where a point has no handle. */
  readonly handles: readonly (Px | null)[];
}

/**
 * The screen form of a drawing. `points` are the drawing's points on screen
 * (for a horizontal line only y counts, for a vertical one only x); the box is
 * the price pane, `width` × `height`.
 */
export function shapeOf(kind: DrawKind, points: readonly Px[], width: number, height: number): Shape {
  const a = points[0] as Px;
  const b = (points[1] ?? a) as Px;
  const none: Shape = { lines: [], dashed: [], area: [], handles: points.map((point) => point) };
  switch (kind) {
    case "segment":
      return { ...none, lines: [[a, b]] };
    case "ray":
      return { ...none, lines: [[a, rayEnd(a, b, width, height)]] };
    case "line":
      return { ...none, lines: [[rayEnd(b, a, width, height), rayEnd(a, b, width, height)]] };
    case "hray":
      return { ...none, lines: [[a, { x: Math.max(width, a.x), y: a.y }]] };
    case "level":
      return { ...none, lines: [[{ x: 0, y: a.y }, { x: width, y: a.y }]], handles: [null] };
    case "vline":
      return { ...none, lines: [[{ x: a.x, y: 0 }, { x: a.x, y: height }]], handles: [null] };
    case "channel": {
      const c = (points[2] ?? b) as Px;
      const dx = b.x - a.x;
      const offset = dx === 0 ? 0 : c.y - (a.y + ((b.y - a.y) * (c.x - a.x)) / dx);
      const a2 = { x: a.x, y: a.y + offset };
      const b2 = { x: b.x, y: b.y + offset };
      const middle: readonly [Px, Px] = [
        { x: a.x, y: a.y + offset / 2 },
        { x: b.x, y: b.y + offset / 2 },
      ];
      return {
        lines: [
          [a, b],
          [a2, b2],
        ],
        dashed: [middle],
        area: [a, b, b2, a2],
        handles: [a, b, { x: (a2.x + b2.x) / 2, y: (a2.y + b2.y) / 2 }],
      };
    }
    case "rect":
    case "measure": {
      const corners = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
      return {
        ...none,
        lines: kind === "rect" ? corners.map((corner, index) => [corner, corners[(index + 1) % 4] as Px] as const) : [],
        dashed: kind === "measure" ? [[{ x: (a.x + b.x) / 2, y: a.y }, { x: (a.x + b.x) / 2, y: b.y }]] : [],
        area: corners,
      };
    }
    case "fib": {
      const left = Math.min(a.x, b.x);
      const right = Math.max(a.x, b.x);
      return {
        ...none,
        lines: FIB_LEVELS.map((level) => {
          const y = b.y + (a.y - b.y) * level;
          return [{ x: left, y }, { x: right, y }] as const;
        }),
        dashed: [[a, b]],
      };
    }
    case "text":
      return none;
    case "arrow":
      return { ...none, lines: [[a, b], ...(a.x === b.x && a.y === b.y ? [] : arrowHead(a, b))] };
    case "long":
    case "short": {
      // From the entry to the stop's moment; the take and the stop are horizontal lines across it.
      const c = (points[2] ?? a) as Px;
      const left = Math.min(a.x, b.x);
      const right = Math.max(a.x, b.x) === left ? left + 40 : Math.max(a.x, b.x);
      const across = (y: number): readonly [Px, Px] => [
        { x: left, y },
        { x: right, y },
      ];
      const top = Math.min(b.y, c.y, a.y);
      const bottom = Math.max(b.y, c.y, a.y);
      return {
        lines: [across(a.y), across(b.y), across(c.y)],
        dashed: [],
        area: [
          { x: left, y: top },
          { x: right, y: top },
          { x: right, y: bottom },
          { x: left, y: bottom },
        ],
        handles: [a, { x: right, y: b.y }, { x: right, y: c.y }],
      };
    }
  }
}

function inside(p: Px, polygon: readonly Px[]): boolean {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const pi = polygon[i] as Px;
    const pj = polygon[j] as Px;
    if (pi.y > p.y !== pj.y > p.y && p.x < ((pj.x - pi.x) * (p.y - pi.y)) / (pj.y - pi.y) + pi.x) hit = !hit;
  }
  return hit;
}

export const HANDLE_RADIUS = 6;
export const LINE_REACH = 5;

/**
 * What the pointer at `p` would take hold of: a handle (its point's number),
 * the drawing as a whole ("body"), or nothing. `box` is the text note's frame.
 */
export function hitShape(shape: Shape, p: Px, box: { x: number; y: number; width: number; height: number } | null = null): number | "body" | null {
  let best = -1;
  let bestDistance = HANDLE_RADIUS + 1;
  shape.handles.forEach((handle, index) => {
    if (handle === null) return;
    const distance = Math.hypot(handle.x - p.x, handle.y - p.y);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  if (best !== -1) return best;
  if ([...shape.lines, ...shape.dashed].some(([a, b]) => distanceToSegment(p, a, b) <= LINE_REACH)) return "body";
  if (shape.area.length >= 3 && inside(p, shape.area)) return "body";
  if (box !== null && p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height) return "body";
  return null;
}

/** What the ruler says between its two points. */
export function measureFacts(from: DrawPoint, to: DrawPoint, bars: number): { change: number; percent: number; bars: number } {
  const change = to.price - from.price;
  return { change, percent: from.price === 0 ? 0 : (change / from.price) * 100, bars: Math.round(bars) };
}
