"use client";

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import type * as LW from "lightweight-charts";
import type { ChartBar, ChartOrder, ChartTrade, NewsItem } from "../_lib/api-types";
import { barAtOrBefore, exitBarIndex, lanes, withGaps, type Segment, type SwingLevel } from "../_lib/chart-math";
import { linePoints, type ChartType, type Drawing, type ScaleMode, type StudyOutput } from "../_lib/chart-studies";

export interface Focus {
  /** UTC seconds to centre the view on. */
  readonly time: number;
  /** Changes on every request, so the same trade can be focused twice. */
  readonly token: number;
}

/** What a click on the chart draws. */
export type Tool = "none" | "level" | "segment";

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

const TOOL_HINTS: Readonly<Record<Exclude<Tool, "none">, readonly [string, string]>> = {
  level: ["Кликните по графику: линия встанет на эту цену. Esc — отмена.", ""],
  segment: ["Кликните первую точку отрезка. Esc — отмена.", "Теперь кликните вторую точку."],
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
  tool: Tool;
  focus: Focus | null;
  /** What stands in the corner of each pane: the price pane first, then the indicators' panes. */
  legends: readonly ReactNode[];
  onDraw: (drawing: Drawing) => void;
  onHover: (index: number | null) => void;
  onEdge: (side: "older" | "newer") => void;
}) {
  const { bars, drawn, restart, dataKey, digits, intraday, type, scale, grid, magnet, plots, trades, orders, news, drawings, tool, focus, legends } = props;
  const container = useRef<HTMLDivElement>(null);
  const library = useRef<typeof LW | null>(null);
  const chartRef = useRef<LW.IChartApi | null>(null);
  const mainRef = useRef<MainSeries | null>(null);
  const mainFamily = useRef<Family | null>(null);
  const markersRef = useRef<LW.ISeriesMarkersPluginApi<LW.Time> | null>(null);
  const extras = useRef<LW.ISeriesApi<LW.SeriesType>[]>([]);
  const priceLines = useRef<LW.IPriceLine[]>([]);
  const preview = useRef<LW.ISeriesApi<"Line"> | null>(null);
  /** True while the preview of a segment is being redrawn. */
  const drawingPreview = useRef(false);
  /** The first point of a segment that waits for its second one. */
  const pending = useRef<{ time: number; serverTime: number; price: number } | null>(null);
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
  const [waiting, setWaiting] = useState(false);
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

  const dropPreview = useCallback(() => {
    pending.current = null;
    setWaiting(false);
    if (preview.current !== null) chartRef.current?.removeSeries(preview.current);
    preview.current = null;
  }, []);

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
      chart.subscribeCrosshairMove((param) => {
        const index = typeof param.time === "number" ? indexByTime.current.get(param.time) : undefined;
        latest.current.onHover(index ?? null);
        // The segment being drawn follows the pointer from its first point.
        // Giving a series its data moves the crosshair again and calls this
        // very function: the guard stops the second call, or the chart loops.
        const start = pending.current;
        const main = mainRef.current;
        if (drawingPreview.current || start === null || main === null || param.point === undefined || typeof param.time !== "number") return;
        if ((param.paneIndex ?? 0) !== 0 || param.time === start.serverTime) return;
        const price = main.coordinateToPrice(param.point.y);
        if (price === null) return;
        const points = [
          { time: start.serverTime as Time, value: start.price },
          { time: param.time as Time, value: price },
        ].sort((a, b) => a.time - b.time);
        drawingPreview.current = true;
        try {
          preview.current ??= chart.addSeries(lw.LineSeries, {
            color: cssVar("--accent"),
            lineWidth: 1,
            lineStyle: lw.LineStyle.Dashed,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
            autoscaleInfoProvider: () => null,
          });
          preview.current.setData(points);
        } finally {
          drawingPreview.current = false;
        }
      });
      chart.subscribeClick((param) => {
        const now = latest.current;
        const main = mainRef.current;
        if (now.tool === "none" || main === null || param.point === undefined || (param.paneIndex ?? 0) !== 0) return;
        const raw = main.coordinateToPrice(param.point.y);
        if (raw === null) return;
        const price = Number(raw.toFixed(now.digits));
        if (now.tool === "level") {
          now.onDraw({ kind: "level", price });
          return;
        }
        const index = typeof param.time === "number" ? indexByTime.current.get(param.time) : undefined;
        const bar = index === undefined ? undefined : now.bars[index];
        if (bar === undefined) return;
        const start = pending.current;
        if (start === null) {
          pending.current = { time: bar.time, serverTime: bar.serverTime, price };
          setWaiting(true);
        } else if (start.time !== bar.time) {
          const [from, to] = [{ time: start.time, price: start.price }, { time: bar.time, price }].sort((a, b) => a.time - b.time) as [
            { time: number; price: number },
            { time: number; price: number },
          ];
          now.onDraw({ kind: "segment", from, to });
        }
      });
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
        chart.remove();
        chartRef.current = null;
        mainRef.current = null;
        mainFamily.current = null;
        markersRef.current = null;
        preview.current = null;
        pending.current = null;
        extras.current = [];
        priceLines.current = [];
        // A chart built anew (the page's code was reloaded while it was open) is drawn from the start.
        shown.current = null;
        setReady(false);
      };
    });
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, [measure]);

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
      priceLines.current = [];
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
        const series = chart.addSeries(lw.LineSeries, { lineWidth: 1, ...quietLine, ...options });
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
      const markers: LW.SeriesMarker<Time>[] = [];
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

      // Segments the person drew. One that starts or ends outside the loaded
      // bars is drawn up to the edge, at the price its line has there.
      for (const drawing of drawings) {
        if (drawing.kind !== "segment") continue;
        const { from: start, to: end } = drawing;
        if (end.time < first.time || start.time > last.time) continue;
        const priceAt = (time: number): number => start.price + ((end.price - start.price) * (time - start.time)) / (end.time - start.time);
        const from = start.time < first.time ? 0 : indexOf(start.time);
        const to = end.time > last.time ? bars.length - 1 : indexOf(end.time);
        if (to <= from) continue;
        const series = chart.addSeries(lw.LineSeries, { color: accent, lineWidth: 2, ...quietLine, autoscaleInfoProvider: () => null });
        series.setData([
          { time: at(from), value: start.time < first.time ? priceAt(first.time) : start.price },
          { time: at(to), value: end.time > last.time ? priceAt(last.time) : end.price },
        ]);
        extras.current.push(series);
      }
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
  }, [ready, scheme, bars, drawn, restart, dataKey, digits, intraday, type, plots, trades, orders, news, drawings, measure]);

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

  // Horizontal lines drawn by the person.
  useEffect(() => {
    const main = mainRef.current;
    const lw = library.current;
    if (!ready || main === null || lw === null) return;
    for (const priceLine of priceLines.current) main.removePriceLine(priceLine);
    const color = cssVar("--accent");
    priceLines.current = drawings
      .filter((drawing) => drawing.kind === "level")
      .map((drawing) =>
        main.createPriceLine({ price: drawing.price, color, lineWidth: 1, lineStyle: lw.LineStyle.Solid, axisLabelVisible: true, title: "" }),
      );
  }, [ready, drawings, scheme, mainVersion]);

  // A segment left half drawn does not outlive its tool or its chart.
  useEffect(() => dropPreview, [tool, dataKey, drawings, dropPreview]);

  const hint = tool === "none" ? null : TOOL_HINTS[tool][waiting ? 1 : 0] || TOOL_HINTS[tool][0];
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
    </div>
  );
}
