// The person's drawings on the price pane (TZ 17.59): one primitive of
// lightweight-charts attached to the price series draws them all on the chart's
// own canvas, so they move with the chart, are in its saved picture, and are
// drawn again on every scroll without a series per line.
import type * as LW from "lightweight-charts";
import {
  barStep,
  fibPrices,
  hitShape,
  logicalToTime,
  measureFacts,
  pointCount,
  positionFacts,
  positionMoney,
  DRAW_WIDTH_PX,
  type Contract,
  type RiskAccount,
  shapeOf,
  timeToLogical,
  type DrawKind,
  type DrawPoint,
  type Drawing,
  type Px,
  type Shape,
} from "../_lib/chart-drawings";

type Target = Parameters<LW.IPrimitivePaneRenderer["draw"]>[0];
type Context = CanvasRenderingContext2D;

/** A drawing on its way: the clicks so far, and where the pointer is now. */
export interface Draft {
  readonly kind: DrawKind;
  readonly points: readonly DrawPoint[];
  readonly pointer: DrawPoint | null;
}

export interface Pick {
  readonly id: string;
  /** The number of the point whose handle was hit, or the drawing as a whole. */
  readonly part: number | "body";
}

const FONT = "12px system-ui, -apple-system, 'Segoe UI', sans-serif";
const NOTE_FONT = "600 13px system-ui, -apple-system, 'Segoe UI', sans-serif";

function cssValue(color: string): string {
  const match = /^var\((--[\w-]+)\)$/.exec(color);
  if (match === null) return color;
  return getComputedStyle(document.documentElement).getPropertyValue(match[1] as string).trim() || "#888888";
}

function alpha(color: string, share: number): string {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return color;
  return `${color}${Math.round(share * 255).toString(16).padStart(2, "0")}`;
}

export class DrawingLayer implements LW.ISeriesPrimitive<LW.Time> {
  private chart: LW.IChartApiBase<LW.Time> | null = null;
  private series: LW.ISeriesApi<LW.SeriesType, LW.Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private times: readonly number[] = [];
  private step = 60;
  private drawings: readonly Drawing[] = [];
  /** A drawing being dragged, shown in place of its saved form. */
  private moving: Drawing | null = null;
  private selected: string | null = null;
  private draft: Draft | null = null;
  private hidden = false;
  private digits = 5;
  /** What one lot of the shown instrument is and the account the positions count money for; null when unknown. */
  private money: { contract: Contract; account: RiskAccount } | null = null;
  private size = { width: 0, height: 0 };
  /** Frames of the text notes as last drawn, for picking them. */
  private boxes = new Map<string, { x: number; y: number; width: number; height: number }>();
  private axisViews: LW.ISeriesPrimitiveAxisView[] = [];
  private readonly views: readonly LW.IPrimitivePaneView[] = [
    { zOrder: () => "top", renderer: () => ({ draw: (target: Target) => this.draw(target) }) },
  ];

  attached(param: LW.SeriesAttachedParameter<LW.Time>): void {
    this.chart = param.chart;
    this.series = param.series;
    this.requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  paneViews(): readonly LW.IPrimitivePaneView[] {
    return this.views;
  }

  priceAxisViews(): readonly LW.ISeriesPrimitiveAxisView[] {
    return this.axisViews;
  }

  updateAllViews(): void {
    // Horizontal lines and rays show their price on the scale, as in TradingView.
    const series = this.series;
    const list = this.hidden || series === null ? [] : this.shown().filter((item) => item.kind === "level" || item.kind === "hray");
    this.axisViews = list.map((item) => {
      const price = (item.points[0] as DrawPoint).price;
      const color = cssValue(item.color);
      return {
        coordinate: () => series?.priceToCoordinate(price) ?? -100,
        text: () => price.toFixed(this.digits),
        textColor: () => "#0b0f14",
        backColor: () => color,
        visible: () => true,
        tickVisible: () => true,
      };
    });
  }

  hitTest(x: number, y: number): LW.PrimitiveHoveredItem | null {
    const hit = this.pick({ x, y });
    if (hit === null) return null;
    return { externalId: hit.id, zOrder: "top", cursorStyle: hit.part === "body" ? "move" : "grab" };
  }

  // --- what the chart page tells the layer -----------------------------------

  setTimes(times: readonly number[]): void {
    this.times = times;
    this.step = barStep(times);
    this.redraw();
  }

  setState(state: {
    drawings: readonly Drawing[];
    selected: string | null;
    hidden: boolean;
    digits: number;
    money: { contract: Contract; account: RiskAccount } | null;
  }): void {
    this.money = state.money;
    this.drawings = state.drawings;
    this.selected = state.selected;
    this.hidden = state.hidden;
    this.digits = state.digits;
    this.redraw();
  }

  setDraft(draft: Draft | null): void {
    this.draft = draft;
    this.redraw();
  }

  setMoving(drawing: Drawing | null): void {
    this.moving = drawing;
    this.redraw();
  }

  private redraw(): void {
    this.updateAllViews();
    this.requestUpdate?.();
  }

  private shown(): Drawing[] {
    const moving = this.moving;
    return this.drawings.map((item) => (moving !== null && item.id === moving.id ? moving : item));
  }

  // --- between moments and prices and the screen ---------------------------

  /** Bar number of a moment, counted on past the loaded bars. */
  logicalOf(time: number): number {
    return timeToLogical(this.times, time, this.step);
  }

  timeOf(logical: number): number {
    return logicalToTime(this.times, logical, this.step);
  }

  toScreen(point: DrawPoint): Px | null {
    const chart = this.chart;
    const series = this.series;
    if (chart === null || series === null || this.times.length === 0) return null;
    const x = chart.timeScale().logicalToCoordinate(this.logicalOf(point.time) as LW.Logical);
    const y = series.priceToCoordinate(point.price);
    return x === null || y === null ? null : { x, y };
  }

  /** The bar number and price under a point of the price pane; null off the chart. */
  fromScreen(p: Px): { logical: number; price: number } | null {
    const chart = this.chart;
    const series = this.series;
    if (chart === null || series === null || this.times.length === 0) return null;
    const logical = chart.timeScale().coordinateToLogical(p.x);
    const price = series.coordinateToPrice(p.y);
    return logical === null || price === null ? null : { logical, price };
  }

  private shapeFor(drawing: Drawing): { shape: Shape; points: Px[] } | null {
    const points: Px[] = [];
    for (const point of drawing.points) {
      if (drawing.kind === "level") {
        const y = this.series?.priceToCoordinate(point.price) ?? null;
        if (y === null) return null;
        points.push({ x: 0, y });
        continue;
      }
      const screen = this.toScreen(point);
      if (screen === null) return null;
      points.push(screen);
    }
    return { shape: shapeOf(drawing.kind, points, this.size.width, this.size.height), points };
  }

  /** The drawing under the pointer, the one drawn last first; null when none or hidden. */
  pick(p: Px): Pick | null {
    if (this.hidden) return null;
    const list = this.shown();
    // The selected drawing's handles win over anything drawn over them.
    const order = [...list].reverse().sort((a, b) => Number(b.id === this.selected) - Number(a.id === this.selected));
    for (const drawing of order) {
      const formed = this.shapeFor(drawing);
      if (formed === null) continue;
      const shape = drawing.id === this.selected ? formed.shape : { ...formed.shape, handles: formed.shape.handles.map(() => null) };
      const part = hitShape(shape, p, this.boxes.get(drawing.id) ?? null);
      if (part !== null) return { id: drawing.id, part: drawing.id === this.selected ? part : "body" };
    }
    return null;
  }

  // --- drawing -----------------------------------------------------------------

  private draw(target: Target): void {
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      this.size = { width: mediaSize.width, height: mediaSize.height };
      if (this.hidden) return;
      this.boxes.clear();
      for (const drawing of this.shown()) this.paint(context, drawing, drawing.id === this.selected, false);
      const draft = this.draft;
      if (draft !== null && draft.pointer !== null) {
        const points = [...draft.points, draft.pointer];
        // Before the last click the figure is drawn with the pointer in place of the points still to come.
        while (points.length < pointCount(draft.kind)) points.push(draft.pointer);
        this.paint(context, { id: "draft", kind: draft.kind, points, color: "var(--accent)", text: draft.kind === "text" ? "…" : "", label: "", width: 1 }, true, true);
      }
    });
  }

  private paint(context: Context, drawing: Drawing, selected: boolean, draft: boolean): void {
    const formed = this.shapeFor(drawing);
    if (formed === null) return;
    const { shape, points } = formed;
    const color = cssValue(drawing.color);
    context.save();
    context.lineCap = "round";
    context.strokeStyle = color;
    context.fillStyle = color;
    context.lineWidth = DRAW_WIDTH_PX[drawing.width] + (selected ? 0.5 : 0);

    const position = drawing.kind === "long" || drawing.kind === "short";
    if (position) this.paintZones(context, drawing, points);
    else if (shape.area.length >= 3) {
      context.beginPath();
      shape.area.forEach((point, index) => (index === 0 ? context.moveTo(point.x, point.y) : context.lineTo(point.x, point.y)));
      context.closePath();
      context.fillStyle = alpha(color, drawing.kind === "measure" ? 0.16 : 0.1);
      context.fill();
      context.fillStyle = color;
    }
    context.setLineDash(draft ? [5, 4] : []);
    for (const [a, b] of shape.lines) {
      context.beginPath();
      context.moveTo(a.x, a.y);
      context.lineTo(b.x, b.y);
      context.stroke();
    }
    context.setLineDash([4, 4]);
    context.lineWidth = 1;
    for (const [a, b] of shape.dashed) {
      context.beginPath();
      context.moveTo(a.x, a.y);
      context.lineTo(b.x, b.y);
      context.stroke();
    }
    context.setLineDash([]);

    if (drawing.kind === "fib") this.paintFibLabels(context, drawing, shape);
    if (drawing.kind === "measure") this.paintMeasure(context, drawing, points, color);
    if (drawing.kind === "text") this.paintNote(context, drawing, points[0] as Px, color, selected);
    if (position) this.paintPosition(context, drawing, shape);
    if (drawing.label !== "") this.paintLabel(context, drawing.label, shape, points, color, position ? 22 : 4);

    if (selected && !draft) {
      context.lineWidth = 1.5;
      for (const handle of shape.handles) {
        if (handle === null) continue;
        context.beginPath();
        context.arc(handle.x, handle.y, 4.5, 0, Math.PI * 2);
        context.fillStyle = cssValue("var(--surface)");
        context.fill();
        context.strokeStyle = color;
        context.stroke();
      }
    }
    context.restore();
  }

  private paintFibLabels(context: Context, drawing: Drawing, shape: Shape): void {
    const levels = fibPrices(drawing.points[0] as DrawPoint, drawing.points[1] as DrawPoint);
    context.font = FONT;
    context.textBaseline = "bottom";
    context.textAlign = "left";
    levels.forEach((item, index) => {
      const line = shape.lines[index];
      if (line === undefined) return;
      const [left] = line;
      context.fillText(`${item.level} (${item.price.toFixed(this.digits)})`, left.x + 3, left.y - 2);
    });
  }

  private paintMeasure(context: Context, drawing: Drawing, points: readonly Px[], color: string): void {
    const [from, to] = drawing.points as [DrawPoint, DrawPoint];
    const facts = measureFacts(from, to, this.logicalOf(to.time) - this.logicalOf(from.time));
    const sign = facts.change > 0 ? "+" : facts.change < 0 ? "−" : "";
    const lines = [
      `${sign}${Math.abs(facts.change).toFixed(this.digits)} (${sign}${Math.abs(facts.percent).toFixed(2)}%)`,
      `${Math.abs(facts.bars)} ${plural(Math.abs(facts.bars), "свеча", "свечи", "свечей")}`,
    ];
    const a = points[0] as Px;
    const b = points[1] as Px;
    context.font = FONT;
    const width = Math.max(...lines.map((line) => context.measureText(line).width)) + 14;
    const height = 36;
    const x = (a.x + b.x) / 2 - width / 2;
    // Under the box when it goes down, over it when it goes up.
    const y = b.y >= a.y ? Math.max(a.y, b.y) + 6 : Math.min(a.y, b.y) - height - 6;
    context.fillStyle = color;
    roundRect(context, x, y, width, height, 4);
    context.fill();
    context.fillStyle = "#0b0f14";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(lines[0] as string, x + width / 2, y + 11);
    context.fillText(lines[1] as string, x + width / 2, y + 25);
  }

  /** A long or short position: red between the entry and the stop, green between the entry and the take. */
  private paintZones(context: Context, drawing: Drawing, points: readonly Px[]): void {
    const a = points[0] as Px;
    const b = (points[1] ?? a) as Px;
    const c = (points[2] ?? a) as Px;
    const left = Math.min(a.x, b.x);
    const right = Math.max(a.x, b.x) === left ? left + 40 : Math.max(a.x, b.x);
    const zone = (y: number, color: string): void => {
      context.fillStyle = alpha(cssValue(color), 0.18);
      context.fillRect(left, Math.min(a.y, y), right - left, Math.abs(y - a.y));
    };
    zone(b.y, "var(--danger)");
    zone(c.y, "var(--good)");
    context.fillStyle = cssValue(drawing.color);
  }

  private paintPosition(context: Context, drawing: Drawing, shape: Shape): void {
    const facts = positionFacts(drawing.kind === "short" ? "short" : "long", drawing.points);
    const [entryLine, stopLine, takeLine] = shape.lines as [readonly [Px, Px], readonly [Px, Px], readonly [Px, Px]];
    const percent = (to: number): string => (facts.entry === 0 ? "" : ` (${((Math.abs(to - facts.entry) / facts.entry) * 100).toFixed(2)}%)`);
    const tag = (line: readonly [Px, Px], text: string, color: string, above: boolean): void => {
      context.font = FONT;
      const width = context.measureText(text).width + 10;
      const y = above ? line[0].y - 19 : line[0].y + 3;
      // The chart's TradingView mark sits in the bottom left corner: a tag there moves right of it.
      const clear = y + 16 > this.size.height - 40 ? 48 : 2;
      const x = Math.max(clear, Math.min(this.size.width - width - 2, line[0].x + 2));
      context.fillStyle = cssValue(color);
      roundRect(context, x, y, width, 16, 3);
      context.fill();
      context.fillStyle = "#0b0f14";
      context.textAlign = "left";
      context.textBaseline = "middle";
      context.fillText(text, x + 5, y + 8);
    };
    // The take's tag sits outside the box, away from the entry; the stop's too.
    const takeAbove = takeLine[0].y <= entryLine[0].y;
    const stopAbove = stopLine[0].y < entryLine[0].y;
    const kind = drawing.kind === "short" ? "short" : "long";
    const money = this.money === null ? null : positionMoney(kind, drawing.points, this.money.contract, this.money.account);
    const usd = (value: number): string => `${value.toLocaleString("ru-RU", { maximumFractionDigits: value < 100 ? 2 : 0 })} USD`;
    const sized = money !== null && money.lots > 0;
    tag(takeLine, `Тейк ${facts.take.toFixed(this.digits)}${percent(facts.take)}${sized ? ` · +${usd(money.profitAtTake)}` : ""}`, "var(--good)", takeAbove);
    tag(stopLine, `Стоп ${facts.stop.toFixed(this.digits)}${percent(facts.stop)}${sized ? ` · −${usd(money.lossAtStop)}` : ""}`, "var(--danger)", stopAbove);
    const parts = [`${kind === "short" ? "Продажа" : "Покупка"} ${facts.entry.toFixed(this.digits)}`];
    if (!facts.sound || facts.ratio === null) parts.push("стоп или тейк не с той стороны");
    else {
      if (money !== null && money.lots > 0) parts.push(`лот ${money.lots.toFixed(money.lotDigits)} (риск ${this.money?.account.riskPct}% = ${usd(money.allowed)})`);
      if (money !== null && money.lots === 0) parts.push(`даже ${money.lotMin.toFixed(money.lotDigits)} лота теряет ${usd(money.minLotLoss)}, больше ${usd(money.allowed)}`);
      parts.push(`риск : прибыль = 1 : ${facts.ratio.toFixed(2)}`);
    }
    const warn = !facts.sound || (money !== null && money.lots === 0);
    tag(entryLine, parts.join(" · "), warn ? "var(--danger)" : drawing.color, !takeAbove);
  }

  /** The name of a line or figure, over its first line, in its colour. */
  private paintLabel(context: Context, label: string, shape: Shape, points: readonly Px[], color: string, lift: number): void {
    context.font = FONT;
    const width = context.measureText(label).width;
    const first = shape.lines[0];
    let at: Px = first === undefined ? (points[0] as Px) : first[0].x <= first[1].x ? first[0] : first[1];
    if (shape.area.length >= 3) at = { x: Math.min(...shape.area.map((p) => p.x)), y: Math.min(...shape.area.map((p) => p.y)) };
    if (first !== undefined && first[0].x === first[1].x) at = { x: first[0].x, y: 16 };
    const x = Math.max(4, Math.min(this.size.width - width - 4, at.x + 4));
    const y = Math.max(12, Math.min(this.size.height - 4, at.y - lift));
    context.fillStyle = color;
    context.textAlign = "left";
    context.textBaseline = "bottom";
    context.fillText(label, x, y);
  }

  private paintNote(context: Context, drawing: Drawing, at: Px, color: string, selected: boolean): void {
    context.font = NOTE_FONT;
    context.textAlign = "left";
    context.textBaseline = "middle";
    const width = context.measureText(drawing.text).width;
    // The text starts a little right of its point: the point's handle stays clear of the first letter.
    const box = { x: at.x - 6, y: at.y - 11, width: width + 18, height: 22 };
    this.boxes.set(drawing.id, box);
    if (selected) {
      context.strokeStyle = alpha(color, 0.6);
      context.lineWidth = 1;
      context.setLineDash([3, 3]);
      context.strokeRect(box.x, box.y, box.width, box.height);
      context.setLineDash([]);
    }
    context.fillStyle = color;
    context.fillText(drawing.text, at.x + 8, at.y);
  }
}

function roundRect(context: Context, x: number, y: number, width: number, height: number, radius: number): void {
  context.beginPath();
  context.moveTo(x + radius, y);
  context.arcTo(x + width, y, x + width, y + height, radius);
  context.arcTo(x + width, y + height, x, y + height, radius);
  context.arcTo(x, y + height, x, y, radius);
  context.arcTo(x, y, x + width, y, radius);
  context.closePath();
}

/** Russian plural: 1 свеча, 2 свечи, 5 свечей. */
export function plural(count: number, one: string, few: string, many: string): string {
  const tens = count % 100;
  const units = count % 10;
  if (tens >= 11 && tens <= 14) return many;
  if (units === 1) return one;
  if (units >= 2 && units <= 4) return few;
  return many;
}

