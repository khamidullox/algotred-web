"use client";

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import type * as LW from "lightweight-charts";
import type { ChartBar, ChartOrder, ChartTrade, NewsItem } from "../_lib/api-types";
import { barAtOrBefore, exitBarIndex, lanes, withGaps, type Segment, type SwingLevel } from "../_lib/chart-math";
import {
  drawTool,
  makeDrawing,
  pointCount,
  type Contract,
  type DrawKind,
  type DrawPoint,
  type Drawing,
  type Px,
  type RiskAccount,
} from "../_lib/chart-drawings";
import { linePoints, type ChartType, type ScaleMode, type StudyOutput } from "../_lib/chart-studies";
import { DrawingLayer, type Pick } from "./drawing-layer";

export interface Focus {
  /** UTC seconds to centre the view on. */
  readonly time: number;
  /** Changes on every request, so the same trade can be focused twice. */
  readonly token: number;
}

/** What a click on the chart draws. */
export type Tool = "none" | DrawKind;

export interface ProChartHandle {
  /** The chart as a picture, as it is on screen now; null before the chart is built. */
  screenshot: () => HTMLCanvasElement | null;
}

type Time = LW.UTCTimestamp;
type Family = "candles" | "bars" | "line" | "area";
type MainSeries = LW.ISeriesApi<"Candlestick"> | LW.ISeriesApi<"Bar"> | LW.ISeriesApi<"Line"> | LW.ISeriesApi<"Area">;

const FAMILY: Readonly<Record<ChartType, Family>> = {
  candles: "candles",
  hollow: "candles",
  heikin: "candles",
  bars: "bars",
  line: "line",
  area: "area",
};

/** Height of an indicator's own pane under the price, px; the same number is in chart.css. */
const PANE_HEIGHT = 132;
/** Height of the time axis under the last pane, px: what the panes do not share. */
const TIME_AXIS_HEIGHT = 28;

export const NEWS_COLORS: Readonly<Record<NewsItem["importance"], string>> = {
  HIGH: "#e0544f",
  MODERATE: "#e8a33d",
  LOW: "#8a8f98",
  NONE: "#8a8f98",
};
const MOMENT_COLOR = "#8a8f98";

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** A colour the canvas understands: `var(--good)` becomes the value of the page's token. */
function resolveColor(color: string): string {
  const match = /^var\((--[\w-]+)\)$/.exec(color);
  return match === null ? color : cssVar(match[1] as string);
}

/** `#rrggbb` with an alpha of 0..1; any other notation is returned as it is. */
function withAlpha(color: string, alpha: number): string {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return color;
  return `${color}${Math.round(alpha * 255).toString(16).padStart(2, "0")}`;
}

function useColorScheme(): string {
  const [scheme, setScheme] = useState("light");
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = (): void => setScheme(media.matches ? "dark" : "light");
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return scheme;
}

/** Why an unfilled order went, in a few words: the engine's own sentence is too long for a chart label. */
function shortEnd(detail: string): string {
  if (/^цена дошла до \d/.test(detail)) return "уровень отмены";
  if (detail.includes("не работал")) return "ночь или новость";
  if (detail.startsWith("не исполнен")) return "срок вышел";
  if (detail.startsWith("заменён")) return "заменён новым";
  if (detail.startsWith("набор закончился")) return "конец данных";
  return detail;
}

const EXIT_LABELS: Record<ChartTrade["exitReason"], string> = {
  stop: "стоп",
  take: "тейк",
  strategy: "выход",
  "end-of-data": "конец данных",
  breakeven: "безубыток",
};


/**
 * TradingView-like chart on lightweight-charts: the price as candles, bars, a
 * line or an area, any number of indicators over it and in panes of their own,
 * lines the person draws, and a run's trades with their level and key moments.
 * The time axis shows broker server time, as MT5 does. Scrolling to an edge
 * asks the parent for more bars; the view stays where it was when they arrive.
 */
export function ProChart(props: {
  ref?: Ref<ProChartHandle>;
  bars: readonly ChartBar[];
  /** The candles as drawn: the bars themselves, or their Heikin Ashi form. */
  drawn: readonly ChartBar[];
  /** The first bar after a break in the history (the hidden holdout set); 0 when there is none. */
  restart: number;
  /** Changes with the symbol, timeframe or a fresh load: the view is reset then. */
  dataKey: string;
  digits: number;
  intraday: boolean;
  type: ChartType;
  scale: ScaleMode;
  grid: boolean;
  magnet: boolean;
  /** Indicators on show, in the order of their panes. */
  plots: readonly StudyOutput[];
  trades: readonly ChartTrade[];
  /** Resting orders of the run that were never filled (TZ 17.15). */
  orders: readonly ChartOrder[];
  /** Economic calendar releases to flag above the candles. */
  news: readonly NewsItem[];
  drawings: readonly Drawing[];
  /** The drawing whose handles are shown; null when none. */
  selected: string | null;
  drawingsHidden: boolean;
  /** The lot of the instrument and the account, for the money of long and short positions; null when unknown. */
  money: { contract: Contract; account: RiskAccount } | null;
  tool: Tool;
  focus: Focus | null;
  /** What stands in the corner of each pane: the price pane first, then the indicators' panes. */
  legends: readonly ReactNode[];
  onDraw: (drawing: Drawing) => void;
  /** A drawing moved, reshaped or retyped. */
  onChange: (drawing: Drawing) => void;
  onSelect: (id: string | null) => void;
  /** Stands over the top of the chart: the bar of the selected drawing. */
  children?: ReactNode;
  onHover: (index: number | null) => void;
  onEdge: (side: "older" | "newer") => void;
}) {
  const { bars, drawn, restart, dataKey, digits, intraday, type, scale, grid, magnet, plots, trades, orders, news, drawings, selected, drawingsHidden, money, tool, focus, legends } =
    props;
  const container = useRef<HTMLDivElement>(null);
  const library = useRef<typeof LW | null>(null);
  const chartRef = useRef<LW.IChartApi | null>(null);
  const mainRef = useRef<MainSeries | null>(null);
  const mainFamily = useRef<Family | null>(null);
  const markersRef = useRef<LW.ISeriesMarkersPluginApi<LW.Time> | null>(null);
  const extras = useRef<LW.ISeriesApi<LW.SeriesType>[]>([]);
  const [layer] = useState(() => new DrawingLayer());
  /** The clicks of a drawing being placed. */
  const draft = useRef<DrawPoint[]>([]);
  /** A drawing taken by the mouse: what was taken, where, and what it was before. */
  const drag = useRef<{ pick: Pick; start: { logical: number; price: number }; original: Drawing; next: Drawing | null } | null>(null);
  const indexByTime = useRef(new Map<number, number>());
  const shown = useRef<{ key: string; firstServerTime: number } | null>(null);
  const appliedFocus = useRef<number | null>(null);
  const quiet = useRef(false);
  const latest = useRef(props);
  latest.current = props;
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Counts the main series made so far: the person's lines are put back on a new one. */
  const [mainVersion, setMainVersion] = useState(0);
  /** Clicks placed of the drawing being made: picks the hint. */
  const [placed, setPlaced] = useState(0);
  /** A text note being typed: where it stands and which note it is (null for a new one). */
  const [typing, setTyping] = useState<{ at: Px; point: DrawPoint; id: string | null; text: string } | null>(null);
  /** Where each pane starts, px from the top of the chart: the legends are put there. */
  const [tops, setTops] = useState<readonly number[]>([0]);
  const scheme = useColorScheme();
  const ownPanes = plots.filter((plot) => plot.pane === "own").length;

  const measure = useCallback(() => {
    const chart = chartRef.current;
    const element = container.current;
    if (chart === null || element === null) return;
    const base = element.getBoundingClientRect().top;
    const next = chart.panes().map((pane) => {
      const node = pane.getHTMLElement();
      return node === null ? 0 : Math.max(0, Math.round(node.getBoundingClientRect().top - base));
    });
    setTops((now) => (now.length === next.length && now.every((value, index) => value === next[index]) ? now : next));
  }, []);

  const dropDraft = useCallback(() => {
    draft.current = [];
    setPlaced(0);
    layer.setDraft(null);
  }, [layer]);

  useImperativeHandle(props.ref, () => ({ screenshot: () => chartRef.current?.takeScreenshot() ?? null }), []);

  // The chart lives as long as the component; data changes update it in place.
  useEffect(() => {
    const element = container.current;
    if (element === null) return;
    let disposed = false;
    let cleanup: (() => void) | undefined;
    void import("lightweight-charts").then((lw) => {
      if (disposed) return;
      library.current = lw;
      const chart = lw.createChart(element, {
        width: element.clientWidth,
        height: element.clientHeight,
        timeScale: { timeVisible: true, secondsVisible: false, rightOffset: 6 },
        localization: { locale: "ru-RU" },
      });
      const observer = new ResizeObserver(() => {
        const { clientWidth, clientHeight } = element;
        if (clientWidth > 0 && clientHeight > 0) chart.resize(clientWidth, clientHeight);
        measure();
      });
      observer.observe(element);
      // A pane's border can be dragged: the legends follow when the mouse is let go.
      const onRelease = (): void => {
        window.setTimeout(measure, 0);
      };
      element.addEventListener("pointerup", onRelease);
      /** A point of the price pane as a moment and a price: on a bar, and with the magnet on at its nearest price. */
      const snap = (point: Px): DrawPoint | null => {
        const found = layer.fromScreen(point);
        if (found === null) return null;
        const logical = Math.round(found.logical);
        const now = latest.current;
        let price = found.price;
        const bar = now.bars[logical];
        if (now.magnet && bar !== undefined) {
          price = [bar.open, bar.high, bar.low, bar.close].reduce((best, value) => (Math.abs(value - found.price) < Math.abs(best - found.price) ? value : best));
        }
        return { time: layer.timeOf(logical), price };
      };
      const local = (event: { clientX: number; clientY: number }): Px => {
        const box = element.getBoundingClientRect();
        return { x: event.clientX - box.left, y: event.clientY - box.top };
      };
      chart.subscribeCrosshairMove((param) => {
        const index = typeof param.time === "number" ? indexByTime.current.get(param.time) : undefined;
        latest.current.onHover(index ?? null);
        // The drawing being placed follows the pointer from its last click.
        const kind = latest.current.tool;
        if (kind === "none" || param.point === undefined || (param.paneIndex ?? 0) !== 0) return;
        layer.setDraft({ kind, points: draft.current, pointer: snap(param.point) });
      });
      // Clicks are told from drags here, not by the chart: it takes a second click within half a
      // second as a double click and drops it, and quick clicks are how points are placed.
      const onTap = (point: Px): void => {
        const now = latest.current;
        const pane = chart.panes()[0];
        if (pane === undefined || point.y < 0 || point.y > pane.getHeight() || point.x < 0 || point.x > chart.timeScale().width()) return;
        if (now.tool === "none") {
          now.onSelect(layer.pick(point)?.id ?? null);
          return;
        }
        const placed = snap(point);
        if (placed === null) return;
        const points = [...draft.current, placed];
        if (points.length < pointCount(now.tool)) {
          draft.current = points;
          setPlaced(points.length);
          return;
        }
        // Two clicks on one spot make no line: the second one is taken again.
        if (points.length >= 2 && points.every((item) => item.time === points[0]?.time && item.price === points[0]?.price)) return;
        draft.current = [];
        setPlaced(0);
        layer.setDraft(null);
        if (now.tool === "text") setTyping({ at: point, point: placed, id: null, text: "" });
        else now.onDraw(makeDrawing(now.tool, points, now.digits));
      };
      // A double click on a note opens its text.
      const onDouble = (event: MouseEvent): void => {
        const now = latest.current;
        if (now.tool !== "none") return;
        const point = local(event);
        const hit = layer.pick(point);
        const note = hit === null ? undefined : now.drawings.find((item) => item.id === hit.id && item.kind === "text");
        if (note !== undefined) setTyping({ at: point, point: note.points[0] as DrawPoint, id: note.id, text: note.text });
      };
      let press: { x: number; y: number; at: number } | null = null;

      // Taking a drawing with the mouse moves it, or one of its points: the chart does not scroll meanwhile.
      const onDown = (event: PointerEvent): void => {
        const now = latest.current;
        if (event.button !== 0) return;
        const point = local(event);
        press = { ...point, at: event.timeStamp };
        if (now.tool !== "none") return;
        const hit = layer.pick(point);
        const start = hit === null ? null : layer.fromScreen(point);
        const original = hit === null ? undefined : now.drawings.find((item) => item.id === hit.id);
        if (hit === null || start === null || original === undefined) return;
        drag.current = { pick: hit, start, original, next: null };
        if (now.selected !== hit.id) now.onSelect(hit.id);
      };
      const block = (event: Event): void => {
        if (drag.current !== null) event.stopPropagation();
      };
      const onMove = (event: PointerEvent): void => {
        const taken = drag.current;
        if (taken === null) return;
        const found = layer.fromScreen(local(event));
        if (found === null) return;
        const { original, pick, start } = taken;
        const round = (price: number): number => Number(price.toFixed(latest.current.digits));
        let points: DrawPoint[];
        if (pick.part === "body") {
          const shift = Math.round(found.logical - start.logical);
          const rise = found.price - start.price;
          points = original.points.map((item) => ({
            time: original.kind === "level" ? item.time : layer.timeOf(layer.logicalOf(item.time) + shift),
            price: original.kind === "vline" ? item.price : round(item.price + rise),
          }));
        } else {
          const index = pick.part;
          const moved = snap(local(event));
          if (moved === null) return;
          points = original.points.map((item, k) => (k === index ? { time: moved.time, price: round(moved.price) } : item));
          if (points.length >= 2 && points[0]?.time === points[1]?.time && points[0]?.price === points[1]?.price) return;
        }
        taken.next = { ...original, points };
        layer.setMoving(taken.next);
      };
      const onUp = (event: PointerEvent): void => {
        const pressed = press;
        press = null;
        const taken = drag.current;
        drag.current = null;
        if (taken !== null) {
          if (taken.next === null) layer.setMoving(null);
          else latest.current.onChange(taken.next);
        }
        if (pressed === null || event.type !== "pointerup" || taken?.next != null) return;
        const point = local(event);
        if (Math.hypot(point.x - pressed.x, point.y - pressed.y) <= 4 && event.timeStamp - pressed.at < 700) onTap(point);
      };
      element.addEventListener("pointerdown", onDown, true);
      element.addEventListener("dblclick", onDouble);
      element.addEventListener("mousedown", block, true);
      element.addEventListener("touchstart", block, { capture: true });
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
      chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
        if (range === null || quiet.current) return;
        const count = latest.current.bars.length;
        if (count === 0) return;
        if (range.from < 15) latest.current.onEdge("older");
        if (range.to > count - 15) latest.current.onEdge("newer");
      });
      chartRef.current = chart;
      setReady(true);
      cleanup = () => {
        observer.disconnect();
        element.removeEventListener("pointerup", onRelease);
        element.removeEventListener("pointerdown", onDown, true);
        element.removeEventListener("dblclick", onDouble);
        element.removeEventListener("mousedown", block, true);
        element.removeEventListener("touchstart", block, { capture: true });
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        chart.remove();
        chartRef.current = null;
        mainRef.current = null;
        mainFamily.current = null;
        markersRef.current = null;
        draft.current = [];
        drag.current = null;
        extras.current = [];
        // A chart built anew (the page's code was reloaded while it was open) is drawn from the start.
        shown.current = null;
        setReady(false);
      };
    });
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, [measure, layer]);

  // Colours follow the theme of the page; the grid, the scale and the crosshair follow the person's settings.
  useEffect(() => {
    const chart = chartRef.current;
    const lw = library.current;
    if (!ready || chart === null || lw === null) return;
    const border = cssVar("--border");
    chart.applyOptions({
      layout: {
        background: { type: lw.ColorType.Solid, color: cssVar("--surface") },
        textColor: cssVar("--muted"),
        panes: { separatorColor: border, separatorHoverColor: withAlpha(cssVar("--accent"), 0.25) },
      },
      grid: { vertLines: { color: border, visible: grid }, horzLines: { color: border, visible: grid } },
      crosshair: { mode: magnet ? lw.CrosshairMode.Magnet : lw.CrosshairMode.Normal },
      rightPriceScale: { borderColor: border },
      timeScale: { borderColor: border },
    });
    const mode = scale === "log" ? lw.PriceScaleMode.Logarithmic : scale === "percent" ? lw.PriceScaleMode.Percentage : lw.PriceScaleMode.Normal;
    chart.priceScale("right").applyOptions({ mode });
  }, [ready, scheme, grid, magnet, scale, mainVersion]);

  // Bars, indicators, levels and trades.
  useEffect(() => {
    const chart = chartRef.current;
    const lw = library.current;
    const element = container.current;
    if (!ready || chart === null || lw === null || element === null) return;
    quiet.current = true;
    const range = chart.timeScale().getVisibleLogicalRange();
    for (const series of extras.current) chart.removeSeries(series);
    extras.current = [];
    while (chart.panes().length > 1) chart.removePane(chart.panes().length - 1);
    // The chart takes the height its panes need before they are added, so each gets exactly its own.
    if (element.clientWidth > 0 && element.clientHeight > 0) chart.resize(element.clientWidth, element.clientHeight);
    setProblem(null);

    const good = cssVar("--good");
    const bad = cssVar("--danger");
    const accent = cssVar("--accent");
    const ink = cssVar("--text");
    const muted = cssVar("--muted");
    const priceFormat = { type: "price" as const, precision: digits, minMove: 10 ** -digits };

    // The price itself. Another kind of series is a new series: the old one goes with its marks and lines.
    const family = FAMILY[type];
    if (mainFamily.current !== family) {
      if (mainRef.current !== null) chart.removeSeries(mainRef.current);
      const made: MainSeries =
        family === "candles"
          ? chart.addSeries(lw.CandlestickSeries, {})
          : family === "bars"
            ? chart.addSeries(lw.BarSeries, {})
            : family === "line"
              ? chart.addSeries(lw.LineSeries, {})
              : chart.addSeries(lw.AreaSeries, {});
      mainRef.current = made;
      mainFamily.current = family;
      markersRef.current = lw.createSeriesMarkers(made, []);
      made.attachPrimitive(layer);
      setMainVersion((now) => now + 1);
    }
    const main = mainRef.current as MainSeries;
    if (family === "candles") {
      const hollow = type === "hollow";
      (main as LW.ISeriesApi<"Candlestick">).applyOptions({
        priceFormat,
        upColor: hollow ? cssVar("--surface") : good,
        downColor: bad,
        borderVisible: hollow,
        borderUpColor: good,
        borderDownColor: bad,
        wickUpColor: good,
        wickDownColor: bad,
      });
    } else if (family === "bars") {
      (main as LW.ISeriesApi<"Bar">).applyOptions({ priceFormat, upColor: good, downColor: bad, thinBars: false });
    } else if (family === "line") {
      (main as LW.ISeriesApi<"Line">).applyOptions({ priceFormat, color: ink, lineWidth: 2 });
    } else {
      (main as LW.ISeriesApi<"Area">).applyOptions({
        priceFormat,
        lineColor: ink,
        lineWidth: 2,
        topColor: withAlpha(ink, 0.14),
        bottomColor: withAlpha(ink, 0),
      });
    }

    chart.applyOptions({ timeScale: { timeVisible: intraday } });
    const at = (index: number): Time => (bars[index] as ChartBar).serverTime as Time;
    indexByTime.current = new Map(bars.map((bar, index) => [bar.serverTime, index]));
    layer.setTimes(bars.map((bar) => bar.time));
    try {
      if (family === "candles" || family === "bars") {
        (main as LW.ISeriesApi<"Candlestick">).setData(
          drawn.map((bar) => ({ time: bar.serverTime as Time, open: bar.open, high: bar.high, low: bar.low, close: bar.close })),
        );
      } else {
        // The price line is not joined across the hidden holdout set: the stretch into the first bar after it is invisible.
        const gap = family === "line" ? { color: "transparent" } : { lineColor: "transparent", topColor: "transparent", bottomColor: "transparent" };
        (main as LW.ISeriesApi<"Line">).setData(
          bars.map((bar, index) => ({ time: bar.serverTime as Time, value: bar.close, ...(restart > 0 && index === restart - 1 ? gap : {}) })),
        );
      }
    } catch {
      setProblem("График не построен: свечи идут не по порядку или повторяются.");
      quiet.current = false;
      return;
    }

    const quietLine = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false } as const;
    // A line is not joined across its holes (the warm-up after the hidden set, the other side of a
    // two-colour line); dots have no line to join, so their holes stay empty.
    const line = (values: readonly number[], options: LW.LineSeriesPartialOptions, pane = 0, breaks: readonly number[] = []): LW.ISeriesApi<"Line"> => {
      const series = chart.addSeries(lw.LineSeries, { lineWidth: 1, ...quietLine, ...options }, pane);
      if (options.lineVisible === false) {
        series.setData(values.map((value, index) => (Number.isFinite(value) ? { time: at(index), value } : { time: at(index) })));
      } else {
        series.setData(
          linePoints(values, breaks).map((point, index) =>
            point === null
              ? { time: at(index) }
              : point.hidden
                ? { time: at(index), value: point.value, color: "transparent" }
                : { time: at(index), value: point.value },
          ),
        );
      }
      extras.current.push(series);
      return series;
    };
    const segments = (list: Segment[], options: LW.LineSeriesPartialOptions): void => {
      for (const row of lanes(list, bars.length)) {
        const points = withGaps(row);
        if (points === null) continue;
        // The hidden joins between pieces carry a price too: the price scale fits only the pieces seen on screen.
        const autoscaleInfoProvider = (): LW.AutoscaleInfo | null => {
          const range = chart.timeScale().getVisibleLogicalRange();
          if (range === null) return null;
          let minValue = Number.POSITIVE_INFINITY;
          let maxValue = Number.NEGATIVE_INFINITY;
          for (let index = Math.max(0, Math.floor(range.from)); index <= Math.min(points.length - 1, Math.ceil(range.to)); index++) {
            const point = points[index] as (typeof points)[number];
            if (point.gap) continue;
            minValue = Math.min(minValue, point.value);
            maxValue = Math.max(maxValue, point.value);
          }
          return minValue <= maxValue ? { priceRange: { minValue, maxValue } } : null;
        };
        const series = chart.addSeries(lw.LineSeries, { lineWidth: 1, ...quietLine, ...options, autoscaleInfoProvider });
        series.setData(
          points.map((point, index) =>
            point.gap ? { time: at(index), value: point.value, color: "transparent" } : { time: at(index), value: point.value },
          ),
        );
        extras.current.push(series);
      }
    };

    if (bars.length > 0) {
      // Indicators: over the price, or each in a pane of its own.
      let pane = 0;
      /** Words the market structure study puts over and under the candles (TZ 17.62). */
      const studyMarks: LW.SeriesMarker<Time>[] = [];
      for (const plot of plots) {
        const own = plot.pane === "own";
        const index = own ? (pane += 1) : 0;
        const format =
          plot.decimals === null ? priceFormat : { type: "price" as const, precision: plot.decimals, minMove: 10 ** -plot.decimals };
        let first: LW.ISeriesApi<LW.SeriesType> | null = null;
        if (plot.histogram !== null) {
          const { values, rising } = plot.histogram;
          const columns = chart.addSeries(lw.HistogramSeries, { priceFormat: format, priceLineVisible: false, lastValueVisible: false }, index);
          columns.setData(
            values.map((value, k) =>
              Number.isFinite(value) ? { time: at(k), value, color: withAlpha(rising[k] === true ? good : bad, 0.7) } : { time: at(k) },
            ),
          );
          extras.current.push(columns);
          first = columns;
        }
        for (const item of plot.lines) {
          const series = line(
            item.values,
            {
              color: resolveColor(item.color),
              lineWidth: item.width,
              lineStyle: item.style === "dashed" ? lw.LineStyle.Dashed : lw.LineStyle.Solid,
              lineType: item.steps ? lw.LineType.WithSteps : lw.LineType.Simple,
              lineVisible: !item.dots,
              pointMarkersVisible: item.dots,
              pointMarkersRadius: 1.6,
              priceFormat: format,
              lastValueVisible: own,
            },
            index,
            item.breaks,
          );
          first ??= series;
        }
        if (first !== null) {
          for (const price of plot.guides) {
            first.createPriceLine({ price, color: muted, lineWidth: 1, lineStyle: lw.LineStyle.Dashed, axisLabelVisible: false, title: "" });
          }
        }
        if (plot.swings !== null) {
          const dashed = { lineStyle: lw.LineStyle.Dashed, lineWidth: 2 as const };
          const levels = plot.swings;
          const side = (kind: SwingLevel["kind"]): Segment[] =>
            levels.filter((level) => level.kind === kind).map((level) => ({ from: level.index, to: level.endIndex, value: level.price }));
          segments(side("high"), { ...dashed, color: bad });
          segments(side("low"), { ...dashed, color: good });
        }
        if (plot.structure !== null) {
          for (const swing of plot.structure.swings) {
            if (swing.label === null) continue;
            // By default the label stands where the swing became known, not before (TZ 17.62).
            studyMarks.push({
              time: at(plot.structure.labelAt === "event" ? swing.index : swing.knownIndex),
              position: swing.kind === "high" ? "aboveBar" : "belowBar",
              shape: "circle",
              size: 0.4,
              color: muted,
              text: swing.label,
            });
          }
          const broken = (direction: "up" | "down"): Segment[] =>
            (plot.structure?.breaks ?? [])
              .filter((item) => item.direction === direction)
              .map((item) => ({ from: item.fromIndex, to: item.index, value: item.price }));
          segments(broken("up"), { lineStyle: lw.LineStyle.Dashed, lineWidth: 1, color: good });
          segments(broken("down"), { lineStyle: lw.LineStyle.Dashed, lineWidth: 1, color: bad });
          for (const item of plot.structure.breaks) {
            studyMarks.push({
              time: at(item.index),
              position: item.direction === "up" ? "aboveBar" : "belowBar",
              shape: "circle",
              size: 0.4,
              color: item.direction === "up" ? good : bad,
              text: item.type,
            });
          }
        }
      }
      // Every indicator pane gets the same height and the price keeps the rest. The
      // shares are set as proportions: they hold whatever order the chart lays itself out in.
      const all = chart.panes();
      const rest = Math.max(PANE_HEIGHT, element.clientHeight - TIME_AXIS_HEIGHT - (all.length - 1) * (PANE_HEIGHT + 1));
      all.forEach((item, index) => item.setStretchFactor(index === 0 ? rest : PANE_HEIGHT));

      // Trades: entry arrow, exit dot, stop and take while open, the level and
      // the moments the strategy named, and the trend line of ThreeTouch.
      const first = bars[0] as ChartBar;
      const last = bars[bars.length - 1] as ChartBar;
      const markers: LW.SeriesMarker<Time>[] = [...studyMarks];
      const stops: Segment[] = [];
      const takes: Segment[] = [];
      const levels: Segment[] = [];
      const wins: Segment[] = [];
      const losses: Segment[] = [];
      const price = (value: number): string => value.toFixed(digits);
      const indexOf = (time: number): number => (time < first.time ? -1 : barAtOrBefore(bars, time));
      for (const trade of trades) {
        if (trade.exitTime < first.time || trade.entryTime > last.time) continue;
        const buy = trade.direction === "BUY";
        const entry = indexOf(trade.entryTime);
        const exit = trade.exitTime > last.time ? -1 : exitBarIndex(bars, indexOf(trade.exitTime), trade, digits);
        const from = entry === -1 ? 0 : entry;
        const to = exit === -1 ? bars.length - 1 : exit;
        // Entry and exit sit exactly at their prices, joined by a line in the
        // colour of the result, so the exit point is easy to find.
        const won = trade.netPnlUsd >= 0;
        if (entry !== -1) {
          markers.push({
            time: at(entry),
            position: buy ? "atPriceBottom" : "atPriceTop",
            price: trade.entryPrice,
            shape: buy ? "arrowUp" : "arrowDown",
            color: accent,
            text: `#${trade.n} ${buy ? "BUY" : "SELL"} ${price(trade.entryPrice)}`,
          });
        }
        if (exit !== -1) {
          markers.push({
            time: at(exit),
            position: "atPriceMiddle",
            price: trade.exitPrice,
            shape: "circle",
            color: won ? good : bad,
            text: `выход: ${EXIT_LABELS[trade.exitReason]} ${price(trade.exitPrice)} (${trade.rMultiple >= 0 ? "+" : ""}${trade.rMultiple.toFixed(2)}R)`,
          });
        }
        if (to > from) {
          // A trade cut by the edge of the loaded bars is drawn up to the edge,
          // at the price its line would have there.
          const total = trade.exitTime - trade.entryTime;
          const priceAt = (time: number): number =>
            total > 0 ? trade.entryPrice + ((trade.exitPrice - trade.entryPrice) * (time - trade.entryTime)) / total : trade.entryPrice;
          const startValue = entry === -1 ? priceAt((bars[from] as ChartBar).time) : trade.entryPrice;
          const endValue = exit === -1 ? priceAt((bars[to] as ChartBar).time) : trade.exitPrice;
          (won ? wins : losses).push({ from, to, value: startValue, valueTo: endValue });
        }
        stops.push({ from, to, value: trade.stopLoss });
        if (trade.takeProfit !== null) takes.push({ from, to, value: trade.takeProfit });
        // The part closed on the way to the take (TZ 17.10): a dot at its price.
        if (trade.partialTime !== null && trade.partialPrice !== null && trade.partialTime <= last.time) {
          const partial = indexOf(trade.partialTime);
          if (partial !== -1) {
            markers.push({
              time: at(partial),
              position: "atPriceMiddle",
              price: trade.partialPrice,
              shape: "circle",
              color: good,
              text: `часть закрыта ${price(trade.partialPrice)}`,
            });
          }
        }
        for (const moment of trade.marks.moments) {
          const index = indexOf(moment.time);
          if (index === -1 || moment.time > last.time) continue;
          markers.push({
            time: at(index),
            position: buy ? "aboveBar" : "belowBar",
            shape: "square",
            color: MOMENT_COLOR,
            text: moment.label,
          });
        }
        if (trade.marks.level !== null) {
          const starts = [trade.marks.levelFrom, ...trade.marks.moments.map((moment) => moment.time)]
            .filter((time): time is number => time !== null)
            .map(indexOf)
            .filter((index) => index !== -1);
          const start = Math.min(from, ...starts);
          levels.push({ from: Math.min(start, to - 1), to, value: trade.marks.level });
        }
        const points = (trade.marks.trendLine ?? [])
          .map((point) => ({ index: indexOf(point.time), price: point.price }))
          .filter((point) => point.index !== -1);
        if (points.length >= 2) {
          const trend = chart.addSeries(lw.LineSeries, { color: accent, lineWidth: 2, ...quietLine });
          const unique = points.filter((point, k) => k === 0 || point.index > (points[k - 1] as { index: number }).index);
          trend.setData(unique.map((point) => ({ time: at(point.index), value: point.price })));
          extras.current.push(trend);
        }
      }
      // Orders that were never filled (TZ 17.15): the order price from the bar
      // its level comes from to the bar where the order went, and a square there.
      const unfilled: Segment[] = [];
      for (const order of orders) {
        if (order.endTime < first.time || order.placedTime > last.time) continue;
        const placed = indexOf(order.placedTime);
        const end = order.endTime > last.time ? bars.length - 1 : indexOf(order.endTime);
        const origin = order.marks.levelFrom === null ? -1 : indexOf(order.marks.levelFrom);
        const from = Math.max(0, Math.min(...[placed, origin].filter((index) => index !== -1), end));
        if (end > from) unfilled.push({ from, to: end, value: order.price });
        if (order.endTime <= last.time && end !== -1) {
          markers.push({
            time: at(end),
            position: "atPriceMiddle",
            price: order.price,
            shape: "square",
            color: MOMENT_COLOR,
            text: `${order.direction === "BUY" ? "buy" : "sell"} ${order.kind} снят: ${shortEnd(order.detail)}`,
          });
        }
      }
      // Calendar releases: one flag per bar and currency, coloured by importance.
      const flagged = new Set<string>();
      for (const item of news) {
        if (item.time > last.time + (bars.length > 1 ? last.time - (bars[bars.length - 2] as ChartBar).time : 0)) continue;
        const index = indexOf(item.time);
        if (index === -1) continue;
        const key = `${index}|${item.currency}`;
        if (flagged.has(key)) continue;
        flagged.add(key);
        markers.push({
          time: at(index),
          position: "aboveBar",
          shape: "circle",
          color: NEWS_COLORS[item.importance],
          text: item.currency,
          size: 0.7,
        });
      }
      segments(stops, { color: bad, lineStyle: lw.LineStyle.Dashed });
      segments(takes, { color: good, lineStyle: lw.LineStyle.Dashed });
      segments(levels, { color: accent, lineStyle: lw.LineStyle.Dotted, lineWidth: 2 });
      segments(unfilled, { color: MOMENT_COLOR, lineStyle: lw.LineStyle.Dotted, lineWidth: 2 });
      segments(wins, { color: good, lineStyle: lw.LineStyle.SparseDotted, lineWidth: 2 });
      segments(losses, { color: bad, lineStyle: lw.LineStyle.SparseDotted, lineWidth: 2 });
      markers.sort((a, b) => (a.time as number) - (b.time as number));
      markersRef.current?.setMarkers(markers);

    } else {
      markersRef.current?.setMarkers([]);
    }

    // Keep the view: a fresh load shows the latest bars; bars added on the
    // left shift the view by their number so nothing jumps.
    const previous = shown.current;
    const timeScale = chart.timeScale();
    if (bars.length > 0) {
      if (previous === null || previous.key !== dataKey || range === null) {
        timeScale.setVisibleLogicalRange({ from: Math.max(0, bars.length - 160), to: bars.length + 4 });
      } else {
        const shift = bars.findIndex((bar) => bar.serverTime >= previous.firstServerTime);
        if (shift > 0) timeScale.setVisibleLogicalRange({ from: range.from + shift, to: range.to + shift });
        else timeScale.setVisibleLogicalRange(range);
      }
      shown.current = { key: dataKey, firstServerTime: (bars[0] as ChartBar).serverTime };
    }
    const frame = window.requestAnimationFrame(() => window.requestAnimationFrame(measure));
    const release = window.setTimeout(() => {
      quiet.current = false;
      measure();
    }, 150);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(release);
    };
  }, [ready, scheme, bars, drawn, restart, dataKey, digits, intraday, type, plots, trades, orders, news, measure, layer]);

  // Centre on a requested moment once its bar is loaded.
  useEffect(() => {
    const chart = chartRef.current;
    if (!ready || chart === null || focus === null || appliedFocus.current === focus.token || bars.length === 0) return;
    const first = bars[0] as ChartBar;
    const last = bars[bars.length - 1] as ChartBar;
    if (focus.time < first.time || focus.time > last.time) return;
    appliedFocus.current = focus.token;
    const index = barAtOrBefore(bars, focus.time);
    quiet.current = true;
    chart.timeScale().setVisibleLogicalRange({ from: index - 70, to: index + 50 });
    const release = window.setTimeout(() => {
      quiet.current = false;
    }, 150);
    return () => window.clearTimeout(release);
  }, [ready, focus, bars]);

  // The person's drawings: a moved one is shown from the saved list again once it is saved.
  useEffect(() => {
    layer.setMoving(null);
    layer.setState({ drawings, selected, hidden: drawingsHidden, digits, money });
  }, [layer, drawings, selected, drawingsHidden, digits, money, scheme, mainVersion]);

  // A drawing left half placed does not outlive its tool or its chart.
  useEffect(() => dropDraft, [tool, dataKey, dropDraft]);

  // Enter closes the field, and the field's blur on the way out must not save the note twice.
  const typingNow = useRef(typing);
  typingNow.current = typing;
  const commitNote = (text: string): void => {
    const note = typingNow.current;
    typingNow.current = null;
    setTyping(null);
    if (note === null) return;
    const clean = text.trim();
    if (note.id === null) {
      if (clean !== "") props.onDraw(makeDrawing("text", [note.point], digits, undefined, clean));
      return;
    }
    const old = drawings.find((item) => item.id === note.id);
    if (old !== undefined && clean !== "" && clean !== old.text) props.onChange({ ...old, text: makeDrawing("text", [note.point], digits, undefined, clean).text });
  };

  const hint = tool === "none" || typing !== null ? null : `${drawTool(tool).steps[placed] ?? ""} Esc — отмена.`;
  return (
    <div className={tool === "none" ? "pro-chart-wrap" : "pro-chart-wrap drawing"} style={{ "--own-panes": ownPanes } as CSSProperties}>
      {problem !== null && <p className="note bad">{problem}</p>}
      <div ref={container} className="pro-chart" />
      {legends.map((legend, index) => {
        const top = tops[index];
        if (legend === null || legend === undefined || top === undefined) return null;
        return (
          <div key={index} className={index === 0 ? "pane-legend" : "pane-legend own"} style={{ top: top + (index === 0 ? 8 : 5) }}>
            {legend}
          </div>
        );
      })}
      {hint !== null && (
        <p className="tool-hint" role="status">
          {hint}
        </p>
      )}
      {hint === null && props.children}
      {typing !== null && (
        <input
          className="note-input"
          style={{ left: typing.at.x, top: typing.at.y }}
          aria-label="Текст надписи"
          placeholder="Текст надписи, Enter"
          maxLength={120}
          defaultValue={typing.text}
          autoFocus
          onKeyDown={(event) => {
            if (event.key === "Enter") commitNote(event.currentTarget.value);
            if (event.key === "Escape") {
              event.stopPropagation();
              setTyping(null);
            }
          }}
          onBlur={(event) => commitNote(event.currentTarget.value)}
        />
      )}
    </div>
  );
}
