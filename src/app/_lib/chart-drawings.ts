// Lines and figures the person draws on the chart page (TZ 17.57, 17.59): what
// each tool is, how a drawing is kept in the browser, and the arithmetic the
// chart needs to place, draw and pick one. Points are kept as UTC seconds and
// prices, not as bar numbers, so a drawing stays where it was on every
// timeframe and after more history is loaded.
import { STUDY_COLORS, STUDY_COLOR_NAMES } from "./chart-studies";

export interface DrawPoint {
  /** UTC seconds; it may lie between bars or after the last one. */
  readonly time: number;
  readonly price: number;
}

export const DRAW_KINDS = ["segment", "ray", "line", "hray", "level", "vline", "channel", "rect", "fib", "measure", "text"] as const;
export type DrawKind = (typeof DRAW_KINDS)[number];

export interface Drawing {
  readonly id: string;
  readonly kind: DrawKind;
  readonly points: readonly DrawPoint[];
  readonly color: string;
  /** The words of a text note; empty for every other kind. */
  readonly text: string;
}

export type DrawGroup = "lines" | "shapes" | "other";
export const DRAW_GROUP_TITLES: Readonly<Record<DrawGroup, string>> = {
  lines: "Линии",
  shapes: "Каналы и фигуры",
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
];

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
  };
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
    return Number.isFinite(item) ? { id: fallbackId, kind: "level", points: [{ time: 0, price: item }], color: DEFAULT_DRAW_COLOR, text: "" } : null;
  }
  if (typeof item !== "object" || item === null) return null;
  const raw = item as Record<string, unknown>;
  const id = typeof raw.id === "string" && /^[\w-]{1,40}$/.test(raw.id) ? raw.id : fallbackId;
  const color = typeof raw.color === "string" && DRAW_COLORS.includes(raw.color) ? raw.color : DEFAULT_DRAW_COLOR;
  // The two kinds of TZ 17.57 kept their points under other names.
  if (raw.points === undefined && raw.kind === "level") {
    return typeof raw.price === "number" && Number.isFinite(raw.price)
      ? { id, kind: "level", points: [{ time: 0, price: raw.price }], color, text: "" }
      : null;
  }
  if (raw.points === undefined && raw.kind === "segment") {
    const { from, to } = raw;
    return isPoint(from) && isPoint(to) && !samePoint(from, to)
      ? { id, kind: "segment", points: [{ time: from.time, price: from.price }, { time: to.time, price: to.price }], color, text: "" }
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
  return { id, kind: drawKind, points: clean, color, text };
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
