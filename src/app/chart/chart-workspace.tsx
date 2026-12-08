"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AnyTimeframe, SymbolName } from "../../config";
import type { ApiError, BarsResponse, ChartBar, ChartOrder, ChartTrade, NewsItem, NewsResponse, RunResponse, RunSummary } from "../_lib/api-types";
import { heikinAshi } from "../_lib/chart-indicators";
import { aggregateH4, atr, barAtOrBefore } from "../_lib/chart-math";
import {
  acrossBreak,
  addProblem,
  addStudy,
  buildStudy,
  CHART_TYPE_TITLES,
  CHART_TYPES,
  DEFAULT_SETUP,
  ensureStudy,
  GROUP_TITLES,
  parseSetup,
  restartIndex,
  SCALE_MODES,
  SCALE_TITLES,
  SPLIT_COLOR,
  STUDIES,
  STUDY_COLOR_NAMES,
  STUDY_COLORS,
  studyDefinition,
  studyTitle,
  updateStudy,
  withStrategyStudies,
  type ChartSetup,
  type StudyGroup,
  type StudyInstance,
  type StudyKind,
  type StudyOutput,
  type StudyParam,
} from "../_lib/chart-studies";
import {
  DRAW_COLOR_NAMES,
  DRAW_COLORS,
  DRAW_GROUP_TITLES,
  DRAW_TOOLS,
  drawTool,
  cleanLabel,
  DRAW_WIDTH_NAMES,
  DRAW_WIDTH_PX,
  DRAW_WIDTHS,
  MAX_DRAWINGS,
  MAX_LABEL,
  parseDrawings,
  type DrawGroup,
  type DrawKind,
  type Contract,
  type Drawing,
  type RiskAccount,
} from "../_lib/chart-drawings";
import { saveRisk, useRisk } from "../_lib/risk-store";
import { Icon, type IconName } from "./icons";
import { Popover } from "./popover";
import { NEWS_COLORS, ProChart, type Focus, type ProChartHandle, type Tool } from "./pro-chart";
import { LevelsGuide, RunPanel } from "./run-panel";
import { guideFor, type StrategyGuide, type ViewTimeframe } from "./strategy-guide";

const VIEW_TIMEFRAMES: readonly ViewTimeframe[] = ["M1", "M5", "M15", "H1", "H4", "D1"];
/** Bars of the file timeframe per request; H4 needs four hours per candle. */
const CHUNK: Record<ViewTimeframe, number> = { M1: 3000, M5: 3000, M15: 3000, H1: 3000, H4: 5000, D1: 3000 };
/** Beyond this many loaded bars the chart stops loading more history. */
const MAX_BARS = 60000;
/** Where the browser keeps the person's chart: the setup, the drawings, and the horizontal lines of the page before TZ 17.57. */
const SETUP_KEY = "algotred-chart-setup";
const DRAWINGS_KEY = "algotred-chart-drawings";
const OLD_LINES_KEY = "algotred-chart-lines";
const HIDDEN_KEY = "algotred-chart-drawings-hidden";
/** How many changes of one instrument's drawings can be undone. */
const HISTORY_LIMIT = 100;

/** The picture of each drawing tool in the bar. */
const DRAW_ICONS: Readonly<Record<DrawKind, IconName>> = {
  segment: "segment",
  ray: "ray",
  line: "xline",
  hray: "hray",
  level: "level",
  vline: "vline",
  channel: "channel",
  rect: "rect",
  fib: "fib",
  measure: "ruler",
  text: "text",
  arrow: "arrow",
  long: "long",
  short: "short",
};
const DRAW_GROUPS: readonly DrawGroup[] = ["lines", "shapes", "positions", "other"];

interface Loaded {
  readonly key: string;
  readonly symbol: SymbolName;
  readonly timeframe: ViewTimeframe;
  readonly bars: readonly ChartBar[];
  readonly offset: number;
  readonly total: number;
  readonly digits: number;
  readonly hiddenFrom: number | null;
  readonly hiddenTo: number | null;
  readonly liveTo: number | null;
}

/** A date or a moment on the broker's server clock, from UTC seconds. */
function serverClock(seconds: number, zone: string, withTime: boolean): string {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: zone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : {}),
  }).format(new Date(seconds * 1000));
}

interface Quote {
  readonly last: number;
  /** Percent change from the day before; null when the two closes lie on either side of the hidden holdout. */
  readonly change: number | null;
  readonly digits: number;
}

const fileTimeframe = (view: ViewTimeframe): AnyTimeframe => (view === "H4" ? "H1" : view);

function group(symbol: string): string {
  if (/^XA[UG]/.test(symbol)) return "Металлы";
  if (/^US(?!D)/.test(symbol)) return "Индексы";
  return "Валюты";
}

function formatServer(seconds: number, intraday: boolean): string {
  const iso = new Date(seconds * 1000).toISOString();
  const day = `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
  return intraday ? `${day} ${iso.slice(11, 16)}` : day;
}

/** A calendar figure with MetaQuotes' multiplier (K, M, B, T) and the percent sign. */
function newsValue(item: NewsItem, value: number | null): string {
  if (value === null) return "—";
  const suffix = ["", "K", "M", "B", "T"][item.multiplier] ?? "";
  return `${Number(value.toFixed(3))}${suffix}${item.unit === 1 ? "%" : ""}`;
}

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private window or blocked storage: the chart keeps its setup until the page is reloaded.
  }
}

async function fetchBars(query: URLSearchParams): Promise<BarsResponse> {
  const response = await fetch(`/api/data/bars?${query}`, { cache: "no-store" });
  const body = (await response.json()) as BarsResponse | ApiError;
  if ("error" in body) throw new Error(body.error);
  return body;
}

const number = (value: number | undefined, places: number): string => (value === undefined || !Number.isFinite(value) ? "—" : value.toFixed(places));

export function ChartWorkspace({
  symbols,
  timeframes,
  brokerTimeZone,
  online = null,
  contracts,
  riskDefaults,
}: {
  symbols: readonly SymbolName[];
  /** File timeframes present per symbol, M1 and M5 included when exported. */
  timeframes: Readonly<Record<string, readonly AnyTimeframe[]>>;
  brokerTimeZone: string;
  /**
   * On the online site (TZ 17.60): when the computer last sent the candles.
   * There are no saved runs there: the trades stay home. News since TZ 17.61.
   */
  online?: { readonly pushedAt: number; readonly maxBars: number } | null;
  /** What one lot of each instrument is, for the money of long and short positions (TZ 17.62); absent ones get no money. */
  contracts: Readonly<Record<string, Contract>>;
  /** The deposit and risk used until the person types their own (shared with the "Signals" page). */
  riskDefaults: RiskAccount;
}) {
  const [symbol, setSymbol] = useState<SymbolName>(symbols.includes("EURUSD") ? "EURUSD" : (symbols[0] as SymbolName));
  const [view, setView] = useState<ViewTimeframe>("H1");
  const [anchor, setAnchor] = useState<{ around: number | null; date: string | null; token: number }>({
    around: null,
    date: null,
    token: 0,
  });
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const busy = useRef(false);

  const [setup, setSetup] = useState<ChartSetup>(DEFAULT_SETUP);
  const [allDrawings, setAllDrawings] = useState<Record<string, Drawing[]>>({});
  /** The drawings as last set, read by the edits below without waiting for a render. */
  const drawingsNow = useRef<Record<string, Drawing[]>>({});
  /** Undo and redo, per instrument (TZ 17.62): the lists before each edit and the ones undone. */
  const history = useRef<Record<string, { past: Drawing[][]; future: Drawing[][] }>>({});
  const [, setHistoryTick] = useState(0);
  const putDrawings = useCallback((target: string, list: Drawing[]) => {
    const next = { ...drawingsNow.current, [target]: list };
    drawingsNow.current = next;
    setAllDrawings(next);
  }, []);
  /** Every change of the drawings goes through here, so it can be undone. */
  const editDrawings = useCallback(
    (target: string, change: (list: readonly Drawing[]) => readonly Drawing[]) => {
      const before = drawingsNow.current[target] ?? [];
      const after = [...change(before)];
      if (after.length === before.length && after.every((item, index) => item === before[index])) return;
      const record = history.current[target] ?? { past: [], future: [] };
      history.current[target] = { past: [...record.past, before].slice(-HISTORY_LIMIT), future: [] };
      putDrawings(target, after);
      setHistoryTick((tick) => tick + 1);
    },
    [putDrawings],
  );
  /** True once the browser's copy has been read: nothing is saved over it before that. */
  const [restored, setRestored] = useState(false);
  const [tool, setTool] = useState<Tool>("none");
  /** The tool the bar's drawing button takes up: the last one chosen from its list. */
  const [lastTool, setLastTool] = useState<DrawKind>("segment");
  const [selected, setSelected] = useState<string | null>(null);
  const [drawingsHidden, setDrawingsHidden] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const [focus, setFocus] = useState<Focus | null>(null);
  const focusToken = useRef(0);
  const chartApi = useRef<ProChartHandle>(null);

  const [newsMode, setNewsMode] = useState<"none" | "HIGH" | "MODERATE">("HIGH");
  const [news, setNews] = useState<readonly NewsItem[]>([]);
  const [newsProblem, setNewsProblem] = useState<string | null>(null);

  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [runId, setRunId] = useState("");
  const [run, setRun] = useState<RunResponse | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const pendingFirstTrade = useRef(false);

  useEffect(() => {
    setSetup(parseSetup(readStored(SETUP_KEY)));
    const saved = parseDrawings(readStored(DRAWINGS_KEY) ?? readStored(OLD_LINES_KEY));
    drawingsNow.current = saved;
    setAllDrawings(saved);
    setDrawingsHidden(readStored(HIDDEN_KEY) === "true");
    setRestored(true);
  }, []);
  useEffect(() => {
    if (restored) store(SETUP_KEY, setup);
  }, [restored, setup]);
  useEffect(() => {
    if (restored) store(DRAWINGS_KEY, allDrawings);
  }, [restored, allDrawings]);
  useEffect(() => {
    if (restored) store(HIDDEN_KEY, drawingsHidden);
  }, [restored, drawingsHidden]);

  // Esc puts the drawing tool down, then lets go of the selected drawing, then brings the
  // chart back from the whole window. Delete removes the selected drawing.
  useEffect(() => {
    if (tool === "none" && !expanded && selected === null) return;
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target !== null && (target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA")) return;
      if ((event.key === "Delete" || event.key === "Backspace") && selected !== null && tool === "none") {
        event.preventDefault();
        editDrawings(symbol, (list) => list.filter((item) => item.id !== selected));
        setSelected(null);
        return;
      }
      if (event.key !== "Escape" || document.querySelector(".tv-pop") !== null) return;
      if (tool !== "none") setTool("none");
      else if (selected !== null) setSelected(null);
      else setExpanded(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [tool, expanded, selected, symbol, editDrawings]);

  // The page under a chart that fills the window does not scroll.
  useEffect(() => {
    if (!expanded) return;
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = before;
    };
  }, [expanded]);

  // A fresh window: the latest bars, or around a moment, or from a date.
  // A symbol without M1 or M5 exports falls back to H1.
  useEffect(() => {
    if (!(timeframes[symbol] ?? []).includes(fileTimeframe(view))) setView("H1");
  }, [symbol, view, timeframes]);

  useEffect(() => {
    let cancelled = false;
    const tf = fileTimeframe(view);
    if (!(timeframes[symbol] ?? []).includes(tf)) return;
    const query = new URLSearchParams({ symbol, timeframe: tf, limit: String(CHUNK[view]) });
    if (anchor.around !== null) query.set("around", String(anchor.around));
    else if (anchor.date !== null) query.set("date", anchor.date);
    setLoading(true);
    busy.current = true;
    fetchBars(query)
      .then((body) => {
        if (cancelled) return;
        setError(null);
        setLoaded({
          key: `${symbol}|${view}|${anchor.token}`,
          symbol,
          timeframe: view,
          bars: body.bars,
          offset: body.offset,
          total: body.total,
          digits: body.digits,
          hiddenFrom: body.hiddenFrom,
          hiddenTo: body.hiddenTo,
          liveTo: body.liveTo,
        });
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(reason instanceof Error ? reason.message : "Не удалось загрузить свечи.");
        setLoaded(null);
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
        busy.current = false;
      });
    return () => {
      cancelled = true;
    };
  }, [symbol, view, anchor, timeframes]);

  // More history when the chart is scrolled to an edge.
  const onEdge = useCallback(
    (side: "older" | "newer") => {
      const current = loaded;
      if (current === null || busy.current || current.bars.length >= MAX_BARS) return;
      const firstBar = current.bars[0];
      const lastBar = current.bars[current.bars.length - 1];
      if (firstBar === undefined || lastBar === undefined) return;
      if (side === "older" && current.offset === 0) return;
      if (side === "newer" && current.offset + current.bars.length >= current.total) return;
      const chunk = CHUNK[current.timeframe];
      const offset = side === "older" ? Math.max(0, current.offset - chunk) : current.offset + current.bars.length;
      const limit = side === "older" ? current.offset - offset : chunk;
      busy.current = true;
      setLoading(true);
      fetchBars(
        new URLSearchParams({
          symbol: current.symbol,
          timeframe: fileTimeframe(current.timeframe),
          offset: String(offset),
          limit: String(limit),
        }),
      )
        .then((body) => {
          setLoaded((now) => {
            if (now === null || now.key !== current.key) return now;
            const first = now.bars[0] as ChartBar;
            const last = now.bars[now.bars.length - 1] as ChartBar;
            if (side === "older") {
              const added = body.bars.filter((bar) => bar.time < first.time);
              return { ...now, bars: [...added, ...now.bars], offset: now.offset - added.length };
            }
            const added = body.bars.filter((bar) => bar.time > last.time);
            return { ...now, bars: [...now.bars, ...added] };
          });
        })
        .catch(() => {
          // The edge stays where it is; scrolling again retries.
        })
        .finally(() => {
          busy.current = false;
          setLoading(false);
        });
    },
    [loaded],
  );

  // Watchlist: last daily close and its change, at the end of the data we show.
  useEffect(() => {
    let cancelled = false;
    for (const name of symbols) {
      if (!(timeframes[name] ?? []).includes("D1")) continue;
      fetchBars(new URLSearchParams({ symbol: name, timeframe: "D1", limit: "2" }))
        .then((body) => {
          const [previous, last] = body.bars;
          if (cancelled || previous === undefined || last === undefined) return;
          // Two closes on either side of the hidden holdout set are not one day apart: no change then.
          const acrossGap = body.hiddenTo !== null && previous.time < body.hiddenTo && last.time >= body.hiddenTo;
          setQuotes((now) => ({
            ...now,
            [name]: { last: last.close, change: acrossGap ? null : (last.close / previous.close - 1) * 100, digits: body.digits },
          }));
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [symbols, timeframes]);

  useEffect(() => {
    if (online !== null) return;
    fetch("/api/reports", { cache: "no-store" })
      .then(async (response) => (await response.json()) as RunSummary[] | ApiError)
      .then((body) => setRuns(Array.isArray(body) ? body : []))
      .catch(() => setRuns([]));
  }, [online]);

  useEffect(() => {
    if (runId === "") {
      setRun(null);
      setRunError(null);
      return;
    }
    let cancelled = false;
    fetch(`/api/reports/run?id=${encodeURIComponent(runId)}`, { cache: "no-store" })
      .then(async (response) => (await response.json()) as RunResponse | ApiError)
      .then((body) => {
        if (cancelled) return;
        if ("error" in body) {
          setRunError(body.error);
          setRun(null);
        } else {
          setRunError(null);
          setRun(body);
        }
      })
      .catch(() => {
        if (!cancelled) setRunError("Не удалось загрузить сделки.");
      });
    return () => {
      cancelled = true;
    };
  }, [runId]);

  const bars = useMemo<readonly ChartBar[]>(() => {
    if (loaded === null) return [];
    return loaded.timeframe === "H4" ? aggregateH4(loaded.bars) : loaded.bars;
  }, [loaded]);
  /** The candles as drawn. Indicators and trades always use the real bars. */
  /** The first bar after the hidden holdout set: nothing is computed across that break. */
  const restart = useMemo(() => restartIndex(bars, loaded?.hiddenTo ?? null), [bars, loaded]);
  const drawn = useMemo<readonly ChartBar[]>(
    () => (setup.type === "heikin" ? acrossBreak(bars, restart, heikinAshi) : bars),
    [bars, restart, setup.type],
  );

  // Calendar releases over the loaded bars, for the flags and the legend.
  const newsFrom = bars[0]?.time;
  const newsTo = bars[bars.length - 1]?.time;
  useEffect(() => {
    if (newsMode === "none" || newsFrom === undefined || newsTo === undefined) {
      setNews([]);
      return;
    }
    let cancelled = false;
    const query = new URLSearchParams({ symbol, from: String(newsFrom), to: String(newsTo + 86_400), importance: newsMode });
    fetch(`/api/news?${query}`, { cache: "no-store" })
      .then(async (response) => (await response.json()) as NewsResponse | ApiError)
      .then((body) => {
        if (cancelled) return;
        if ("error" in body) {
          setNews([]);
          setNewsProblem(body.error);
        } else {
          setNews(body.items);
          setNewsProblem(body.problem);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [symbol, newsMode, newsFrom, newsTo]);

  const newsByBar = useMemo(() => {
    const map = new Map<number, NewsItem[]>();
    for (const item of news) {
      const index = barAtOrBefore(bars, item.time);
      if (index === -1) continue;
      map.set(index, [...(map.get(index) ?? []), item]);
    }
    return map;
  }, [news, bars]);

  // What every indicator on show draws, and the same list in the order of the panes.
  const studies = setup.studies;
  const outputs = useMemo(() => {
    const map = new Map<string, StudyOutput>();
    for (const item of studies) if (!item.hidden) map.set(item.id, buildStudy(item, bars, restart));
    return map;
  }, [studies, bars, restart]);
  const plots = useMemo(() => [...outputs.values()], [outputs]);
  const atrValues = useMemo(() => acrossBreak(bars, restart, (part) => atr(part, 14)), [bars, restart]);

  const trades = useMemo<readonly ChartTrade[]>(
    () => run?.trades.filter((trade) => trade.symbol === symbol) ?? [],
    [run, symbol],
  );
  // Runs saved before unfilled orders were recorded have no such list.
  const orders = useMemo<readonly ChartOrder[]>(
    () => (run?.orders ?? []).filter((order) => order.symbol === symbol),
    [run, symbol],
  );
  const guide = run === null ? undefined : guideFor(run.summary.strategy);

  const focusOn = useCallback(
    (time: number) => {
      focusToken.current += 1;
      setFocus({ time, token: focusToken.current });
      const inside = bars.length > 0 && time >= (bars[0] as ChartBar).time && time <= (bars[bars.length - 1] as ChartBar).time;
      if (!inside) setAnchor((now) => ({ around: time, date: null, token: now.token + 1 }));
    },
    [bars],
  );

  // «Показать на графике» from a guide card: once the run's trades are here, go to the first one.
  useEffect(() => {
    if (!pendingFirstTrade.current || run === null) return;
    const first = trades[0];
    if (first === undefined) return;
    pendingFirstTrade.current = false;
    focusOn(first.entryTime);
  }, [run, trades, focusOn]);

  const setStudies = (change: (list: readonly StudyInstance[]) => readonly StudyInstance[]): void =>
    setSetup((now) => ({ ...now, studies: change(now.studies) }));

  /** The timeframe and the levels a strategy looks at, so that its trades are read against them. */
  const applyGuide = (next: StrategyGuide): void => {
    setView(next.timeframe);
    setStudies((list) => {
      let shown = list.filter(
        (item) => !(item.kind === "donchian" && next.overlay !== "channel") && !(item.kind === "swings" && next.overlay !== "swings"),
      );
      if (next.overlay === "channel") shown = ensureStudy(shown, "donchian", { period: 20 });
      if (next.overlay === "swings") shown = ensureStudy(shown, "swings", { wings: 10 });
      return withStrategyStudies(shown, next.name);
    });
  };

  const showExample = (next: StrategyGuide): void => {
    const candidates = runs.filter((item) => item.strategy === next.name);
    const chosen = candidates.find((item) => item.dataset === "dev") ?? candidates[0];
    if (chosen === undefined) return;
    if (symbol !== "EURUSD" && symbols.includes("EURUSD")) setSymbol("EURUSD");
    applyGuide(next);
    pendingFirstTrade.current = true;
    setRunId(chosen.id);
  };

  const drawings = useMemo(() => allDrawings[symbol] ?? [], [allDrawings, symbol]);
  const risk = useRisk({ deposit: riskDefaults.deposit, riskPct: riskDefaults.riskPct, currency: "USD" });
  const contract = contracts[symbol] ?? null;
  const money = useMemo(
    () => (contract === null ? null : { contract, account: { deposit: risk.deposit, riskPct: risk.riskPct } }),
    [contract, risk.deposit, risk.riskPct],
  );
  const setDrawings = (change: (list: readonly Drawing[]) => readonly Drawing[]): void => editDrawings(symbol, change);
  const onDraw = useCallback(
    (drawing: Drawing) => {
      editDrawings(symbol, (list) => [...list, drawing].slice(-MAX_DRAWINGS));
      setTool("none");
      setSelected(drawing.id);
    },
    [symbol, editDrawings],
  );
  const onChangeDrawing = useCallback(
    (drawing: Drawing) => editDrawings(symbol, (list) => list.map((item) => (item.id === drawing.id ? drawing : item))),
    [symbol, editDrawings],
  );
  const steps = history.current[symbol] ?? { past: [], future: [] };
  const travel = useCallback(
    (back: boolean) => {
      const record = history.current[symbol];
      const from = back ? record?.past : record?.future;
      if (record === undefined || from === undefined || from.length === 0) return;
      const current = drawingsNow.current[symbol] ?? [];
      const target = from[from.length - 1] as Drawing[];
      history.current[symbol] = back
        ? { past: record.past.slice(0, -1), future: [...record.future, current] }
        : { past: [...record.past, current], future: record.future.slice(0, -1) };
      putDrawings(symbol, target);
      setSelected(null);
      setHistoryTick((tick) => tick + 1);
    },
    [symbol, putDrawings],
  );
  // Ctrl+Z takes the last change of this instrument's drawings back, Ctrl+Y or Ctrl+Shift+Z puts it again.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target !== null && (target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      // By the key's place, so it works on the Russian layout too.
      const redo = event.code === "KeyY" || (event.code === "KeyZ" && event.shiftKey);
      if (event.code !== "KeyZ" && !redo) return;
      event.preventDefault();
      travel(!redo);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [travel]);
  const chosen = drawings.find((item) => item.id === selected) ?? null;
  // A drawing of another instrument is not selected here.
  useEffect(() => {
    if (selected !== null && !drawings.some((item) => item.id === selected)) setSelected(null);
  }, [drawings, selected]);
  const pickTool = (kind: DrawKind): void => {
    setLastTool(kind);
    setSelected(null);
    setDrawingsHidden(false);
    setTool(tool === kind ? "none" : kind);
  };

  const saveImage = (): void => {
    const shot = chartApi.current?.screenshot();
    if (shot == null) return;
    // The picture of the chart has no legend: the name and the indicators are written into its corner.
    const canvas = document.createElement("canvas");
    canvas.width = shot.width;
    canvas.height = shot.height;
    const context = canvas.getContext("2d");
    if (context === null) return;
    context.drawImage(shot, 0, 0);
    const ratio = window.devicePixelRatio || 1;
    const style = getComputedStyle(document.documentElement);
    context.font = `600 ${13 * ratio}px ${style.getPropertyValue("--font-text") || "sans-serif"}`;
    context.fillStyle = style.getPropertyValue("--text") || "#e7edf3";
    context.textBaseline = "top";
    context.fillText([`${symbol} · ${view}`, ...studies.filter((item) => !item.hidden).map(studyTitle)].join("   "), 10 * ratio, 8 * ratio);
    canvas.toBlob((blob) => {
      if (blob === null) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${symbol}_${view}.png`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, "image/png");
  };

  const digits = loaded?.digits ?? 5;
  const intraday = view !== "D1";
  const shownIndex = hover ?? (bars.length > 0 ? bars.length - 1 : null);
  const shownBar = shownIndex === null ? undefined : drawn[shownIndex];
  const realBar = shownIndex === null ? undefined : bars[shownIndex];
  const before = shownIndex === null || shownIndex === 0 ? undefined : bars[shownIndex - 1];
  // Two candles on either side of the hidden holdout set are not neighbours: no change then.
  const acrossGap = loaded?.hiddenTo != null && before !== undefined && realBar !== undefined && before.time < loaded.hiddenTo && realBar.time >= loaded.hiddenTo;
  const change = before === undefined || realBar === undefined || acrossGap ? null : (realBar.close / before.close - 1) * 100;
  const groups = [...new Set(symbols.map(group))];
  const strategyNames = [...new Set(runs.map((item) => item.strategy))];
  const newsHere = shownIndex === null ? [] : (newsByBar.get(shownIndex) ?? []);

  const row = (item: StudyInstance, up: boolean): ReactNode => (
    <StudyRow
      key={item.id}
      instance={item}
      output={outputs.get(item.id)}
      index={shownIndex}
      digits={digits}
      up={up}
      onUpdate={(patch) => setStudies((list) => updateStudy(list, item.id, patch))}
      onRemove={() => setStudies((list) => list.filter((other) => other.id !== item.id))}
    />
  );
  const onPrice = studies.filter((item) => studyDefinition(item.kind).pane === "price");
  const inPanes = studies.filter((item) => studyDefinition(item.kind).pane === "own");
  const legends: ReactNode[] = [
    <>
      <div className="lg-row lg-head">
        <strong>{symbol}</strong>
        <span className="lg-dim">{view}</span>
        {setup.type === "heikin" && <span className="lg-tag">Хейкен Аши: сглаженные свечи, не цены сделок</span>}
        {shownBar !== undefined && (
          <>
            <span className="lg-dim">{formatServer(shownBar.serverTime, intraday)}</span>
            {(["open", "high", "low", "close"] as const).map((key) => (
              <span key={key} className="lg-ohlc">
                <i>{key[0]?.toUpperCase()}</i>
                <span className="num">{shownBar[key].toFixed(digits)}</span>
              </span>
            ))}
            {change !== null && (
              <span className={change >= 0 ? "num ok" : "num bad"}>
                {change >= 0 ? "+" : "−"}
                {Math.abs(change).toFixed(2)}%
              </span>
            )}
            <span className="lg-dim">
              ATR14 <span className="num">{number(shownIndex === null ? undefined : atrValues[shownIndex], digits)}</span>
            </span>
          </>
        )}
      </div>
      {onPrice.map((item) => row(item, false))}
      {inPanes.filter((item) => item.hidden).map((item) => row(item, false))}
    </>,
    ...inPanes.filter((item) => !item.hidden).map((item) => row(item, true)),
  ];

  return (
    <div className="terminal">
      <div className={expanded ? "terminal-main expanded" : "terminal-main"}>
        <div className="tv-bar" role="toolbar" aria-label="Панель графика">
          <select className="tv-select tv-symbol" aria-label="Инструмент" title="Инструмент" value={symbol} onChange={(event) => setSymbol(event.target.value as SymbolName)}>
            {symbols.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
          <span className="tv-sep" />
          <div className="tv-seg" role="group" aria-label="Таймфрейм">
            {VIEW_TIMEFRAMES.map((item) => {
              const available = (timeframes[symbol] ?? []).includes(fileTimeframe(item));
              return (
                <button
                  key={item}
                  type="button"
                  className={item === view ? "on" : undefined}
                  aria-pressed={item === view}
                  disabled={!available}
                  title={
                    item === "H4"
                      ? "H4 собирается из H1 по времени сервера, как в MT5"
                      : !available
                        ? online === null
                          ? `Нет выгрузки ${item} для ${symbol}: сохраните её из MT5 в папку данных`
                          : `Свечей ${item} для ${symbol} компьютер не присылал: их пишет индикатор MetaTrader с версии 1.40`
                        : undefined
                  }
                  onClick={() => setView(item)}
                >
                  {item}
                </button>
              );
            })}
          </div>
          <span className="tv-sep" />
          <Popover
            name={`Вид графика: ${CHART_TYPE_TITLES[setup.type]}`}
            title="Вид графика"
            button={
              <>
                <Icon name={setup.type} />
                <span className="tv-label">{CHART_TYPE_TITLES[setup.type]}</span>
                <Icon name="chevron" size={12} />
              </>
            }
          >
            {(close) => (
              <div className="tv-list" role="group" aria-label="Вид графика">
                {CHART_TYPES.map((item) => (
                  <button
                    key={item}
                    type="button"
                    className={item === setup.type ? "tv-item on" : "tv-item"}
                    aria-pressed={item === setup.type}
                    onClick={() => {
                      setSetup((now) => ({ ...now, type: item }));
                      close();
                    }}
                  >
                    <Icon name={item} />
                    <span>{CHART_TYPE_TITLES[item]}</span>
                    {item === setup.type && <Icon name="check" size={14} />}
                  </button>
                ))}
                <p className="tv-foot">Хейкен Аши сглаживает свечи: их цены не те, по которым шла торговля. Индикаторы и сделки всегда считаются по настоящим свечам.</p>
              </div>
            )}
          </Popover>
          <Popover
            name={`Индикаторы: на графике ${studies.length}`}
            title="Индикаторы"
            panelClass="wide"
            button={
              <>
                <Icon name="indicators" />
                <span className="tv-label">Индикаторы</span>
                {studies.length > 0 && <span className="tv-count num">{studies.length}</span>}
              </>
            }
          >
            <StudyMenu
              studies={studies}
              // On D1 a VWAP of one day is one candle: it starts from the week there.
              onAdd={(kind) => setStudies((list) => addStudy(list, kind, kind === "vwap" && view === "D1" ? { anchor: 2 } : {}))}
              onClear={() => setStudies(() => [])}
            />
          </Popover>
          <span className="tv-sep" />
          <span className="tv-split" role="group" aria-label="Рисование">
            <button
              type="button"
              className={tool === lastTool ? "tv-btn icon on" : "tv-btn icon"}
              title={`${drawTool(lastTool).title}: нажмите и кликните по графику`}
              aria-label={drawTool(lastTool).title}
              aria-pressed={tool === lastTool}
              onClick={() => pickTool(lastTool)}
            >
              <Icon name={DRAW_ICONS[lastTool]} />
            </button>
            <Popover name="Все инструменты рисования" title="Инструменты рисования" buttonClass="tv-btn tv-more" button={<Icon name="chevron" size={12} />}>
              {(close) => (
                <div className="tv-list" role="group" aria-label="Инструменты рисования">
                  {DRAW_GROUPS.map((group) => (
                    <div key={group} className="tv-group">
                      <p className="tv-head">{DRAW_GROUP_TITLES[group]}</p>
                      {DRAW_TOOLS.filter((item) => item.group === group).map((item) => (
                        <button
                          key={item.kind}
                          type="button"
                          className={tool === item.kind ? "tv-item on" : "tv-item"}
                          aria-pressed={tool === item.kind}
                          onClick={() => {
                            pickTool(item.kind);
                            close();
                          }}
                        >
                          <Icon name={DRAW_ICONS[item.kind]} />
                          <span>{item.title}</span>
                          {tool === item.kind && <Icon name="check" size={14} />}
                        </button>
                      ))}
                    </div>
                  ))}
                  <p className="tv-foot">
                    Щелчок по линии выделяет её: тяните за кружки — меняется точка, за саму линию — она переносится целиком. Delete убирает
                    выделенную, Ctrl+Z отменяет последнее изменение, Ctrl+Y повторяет. Над выделенной линией можно дать ей подпись, двойной
                    щелчок по надписи меняет текст. Позиция: вход, стоп (по нему же правый край), тейк — показывает риск и прибыль, это не сигнал. Магнит из настроек вида прижимает точку к цене свечи.
                  </p>
                </div>
              )}
            </Popover>
          </span>
          <button
            type="button"
            className={drawingsHidden ? "tv-btn icon on" : "tv-btn icon"}
            title={drawingsHidden ? "Показать линии" : "Скрыть линии"}
            aria-label={drawingsHidden ? "Показать линии" : "Скрыть линии"}
            aria-pressed={drawingsHidden}
            disabled={drawings.length === 0}
            onClick={() => {
              setDrawingsHidden((now) => !now);
              setSelected(null);
            }}
          >
            <Icon name={drawingsHidden ? "eyeOff" : "eye"} />
          </button>
          <button
            type="button"
            className="tv-btn icon"
            title="Отменить (Ctrl+Z)"
            aria-label="Отменить последнее изменение линий"
            disabled={steps.past.length === 0}
            onClick={() => travel(true)}
          >
            <Icon name="undo" />
          </button>
          <button
            type="button"
            className="tv-btn icon"
            title="Повторить (Ctrl+Y)"
            aria-label="Повторить отменённое изменение линий"
            disabled={steps.future.length === 0}
            onClick={() => travel(false)}
          >
            <Icon name="redo" />
          </button>
          <Popover name={`Убрать линии: нарисовано ${drawings.length}`} title="Убрать линии" buttonClass="tv-btn icon" button={<Icon name="trash" />}>
            {(close) => (
              <div className="tv-list">
                <button
                  type="button"
                  className="tv-item"
                  disabled={chosen === null}
                  onClick={() => {
                    setDrawings((list) => list.filter((item) => item.id !== selected));
                    setSelected(null);
                    close();
                  }}
                >
                  Убрать выделенную
                </button>
                <button type="button" className="tv-item" disabled={drawings.length === 0} onClick={() => setDrawings((list) => list.slice(0, -1))}>
                  Убрать последнюю линию
                </button>
                <button
                  type="button"
                  className="tv-item"
                  disabled={drawings.length === 0}
                  onClick={() => {
                    setDrawings(() => []);
                    close();
                  }}
                >
                  Убрать все линии {symbol}
                  <span className="tv-count num">{drawings.length}</span>
                </button>
                <p className="tv-foot">Линии хранятся в этом браузере, отдельно для каждого инструмента.</p>
              </div>
            )}
          </Popover>
          <span className="tv-sep" />
          <select
            className="tv-select"
            aria-label="Новости на графике"
            title="События экономического календаря MT5 по валютам инструмента (у золота и индексов — USD)"
            value={newsMode}
            onChange={(event) => setNewsMode(event.target.value as typeof newsMode)}
          >
            <option value="none">Новости: нет</option>
            <option value="HIGH">Новости: важные</option>
            <option value="MODERATE">Новости: важные и средние</option>
          </select>
          {online === null && (
          <select
            className="tv-select tv-run"
            aria-label="Сделки стратегии"
            title="Показать на графике сделки сохранённого прогона"
            value={runId}
            onChange={(event) => {
              const id = event.target.value;
              setRunId(id);
              const chosen = runs.find((item) => item.id === id);
              if (chosen === undefined) return;
              const next = guideFor(chosen.strategy);
              if (next !== undefined) applyGuide(next);
              else setStudies((list) => withStrategyStudies(list, chosen.strategy));
            }}
          >
            <option value="">Сделки: не показывать</option>
            {strategyNames.map((name) => (
              <optgroup key={name} label={guideFor(name)?.title ?? name}>
                {runs
                  .filter((item) => item.strategy === name)
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.strategy} · {item.dataset} · {item.trades} сд. · {item.id.slice(item.dataset.length + 1, item.dataset.length + 17).replace("_", " ")}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
          )}
          <span className="tv-space" />
          <span className="tv-loading" role="status">
            {loading ? "Загружаю…" : ""}
          </span>
          <input
            className="tv-select tv-date"
            type="date"
            aria-label="Показать с даты"
            title="Показать свечи с этой даты"
            value={anchor.date ?? ""}
            onChange={(event) =>
              setAnchor((now) => ({ around: null, date: event.target.value === "" ? null : event.target.value, token: now.token + 1 }))
            }
          />
          <button
            type="button"
            className="tv-btn icon"
            title="К последним свечам"
            aria-label="К последним свечам"
            onClick={() => setAnchor((now) => ({ around: null, date: null, token: now.token + 1 }))}
          >
            <Icon name="latest" />
          </button>
          <span className="tv-sep" />
          <Popover name="Настройки вида" title="Шкала, сетка, перекрестие" buttonClass="tv-btn icon" end button={<Icon name="sliders" />}>
            <div className="st-form">
              <p className="st-title">Шкала цены</p>
              <div className="tv-seg" role="group" aria-label="Шкала цены">
                {SCALE_MODES.map((item) => (
                  <button
                    key={item}
                    type="button"
                    className={item === setup.scale ? "on" : undefined}
                    aria-pressed={item === setup.scale}
                    onClick={() => setSetup((now) => ({ ...now, scale: item }))}
                  >
                    {SCALE_TITLES[item]}
                  </button>
                ))}
              </div>
              <p className="st-about">
                Логарифмическая: равные расстояния — равные проценты, а не равные пункты. В процентах: изменение от первой свечи на экране.
              </p>
              <label className="st-check">
                <input type="checkbox" checked={setup.grid} onChange={(event) => setSetup((now) => ({ ...now, grid: event.target.checked }))} />
                Сетка
              </label>
              <label className="st-check">
                <input type="checkbox" checked={setup.magnet} onChange={(event) => setSetup((now) => ({ ...now, magnet: event.target.checked }))} />
                Перекрестие прилипает к цене закрытия
              </label>
            </div>
          </Popover>
          <button type="button" className="tv-btn icon" title="Сохранить картинку графика (PNG)" aria-label="Сохранить картинку графика" onClick={saveImage}>
            <Icon name="camera" />
          </button>
          <button
            type="button"
            className={expanded ? "tv-btn icon on" : "tv-btn icon"}
            title={expanded ? "Вернуть обычный размер (Esc)" : "Развернуть график на всё окно"}
            aria-label="Развернуть график на всё окно"
            aria-pressed={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            <Icon name={expanded ? "collapse" : "expand"} />
          </button>
        </div>

        {error !== null && <div className="card error">{error}</div>}
        <ProChart
          ref={chartApi}
          bars={bars}
          drawn={drawn}
          restart={restart}
          dataKey={loaded?.key ?? ""}
          digits={digits}
          intraday={intraday}
          type={setup.type}
          scale={setup.scale}
          grid={setup.grid}
          magnet={setup.magnet}
          plots={plots}
          trades={trades}
          orders={orders}
          news={news}
          drawings={drawings}
          selected={selected}
          drawingsHidden={drawingsHidden}
          tool={tool}
          focus={focus}
          legends={legends}
          money={money}
          onDraw={onDraw}
          onChange={onChangeDrawing}
          onSelect={setSelected}
          onHover={setHover}
          onEdge={onEdge}
        >
          {chosen !== null && !drawingsHidden && (
            <div className="draw-bar" role="toolbar" aria-label={`Выделено: ${drawTool(chosen.kind).title}`}>
              <span className="draw-kind" title={drawTool(chosen.kind).title}>
                <Icon name={DRAW_ICONS[chosen.kind]} size={16} />
              </span>
              {chosen.kind !== "text" && (
                <input
                  key={`${chosen.id}:${chosen.label}`}
                  className="draw-label"
                  type="text"
                  defaultValue={chosen.label}
                  maxLength={MAX_LABEL}
                  placeholder="Подпись"
                  aria-label="Подпись линии"
                  title="Имя линии на графике: Enter — сохранить"
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                    if (event.key === "Escape") {
                      event.currentTarget.value = chosen.label;
                      event.currentTarget.blur();
                    }
                  }}
                  onBlur={(event) => {
                    const label = cleanLabel(event.currentTarget.value);
                    if (label !== chosen.label) onChangeDrawing({ ...chosen, label });
                  }}
                />
              )}
              {(chosen.kind === "long" || chosen.kind === "short") && (
                <span className="draw-risk" role="group" aria-label="Депозит и риск для лота">
                  <NumberField
                    label="Депозит, USD"
                    value={risk.deposit}
                    onCommit={(deposit) => saveRisk({ ...risk.own, deposit })}
                    width={78}
                  />
                  <NumberField
                    label="Риск, %"
                    value={risk.riskPct}
                    max={100}
                    onCommit={(riskPct) => saveRisk({ ...risk.own, riskPct })}
                    width={48}
                  />
                  <span
                    className="draw-source"
                    title="Плановый риск: без спреда, комиссии, свопа и проскальзывания. Сделок сайт не открывает."
                  >
                    {contract === null
                      ? "лот не считается: нет контракта"
                      : `${contract.source}, лот от ${contract.lotMin} шагом ${contract.lotStep} · без спреда и комиссии`}
                  </span>
                </span>
              )}
              {chosen.kind !== "text" && (
                <span className="draw-widths" role="group" aria-label="Толщина">
                  {DRAW_WIDTHS.map((width) => (
                    <button
                      key={width}
                      type="button"
                      className={width === chosen.width ? "draw-width on" : "draw-width"}
                      title={`Линия ${DRAW_WIDTH_NAMES[width]}`}
                      aria-label={`Линия ${DRAW_WIDTH_NAMES[width]}`}
                      aria-pressed={width === chosen.width}
                      onClick={() => onChangeDrawing({ ...chosen, width })}
                    >
                      <span style={{ height: DRAW_WIDTH_PX[width] }} />
                    </button>
                  ))}
                </span>
              )}
              <span className="draw-colors" role="group" aria-label="Цвет">
                {DRAW_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    className={color === chosen.color ? "st-color on" : "st-color"}
                    style={{ background: color }}
                    title={DRAW_COLOR_NAMES[color]}
                    aria-label={DRAW_COLOR_NAMES[color]}
                    aria-pressed={color === chosen.color}
                    onClick={() => onChangeDrawing({ ...chosen, color })}
                  />
                ))}
              </span>
              <button
                type="button"
                className="tv-btn icon"
                title="Убрать (Delete)"
                aria-label="Убрать линию"
                onClick={() => {
                  setDrawings((list) => list.filter((item) => item.id !== chosen.id));
                  setSelected(null);
                }}
              >
                <Icon name="trash" size={16} />
              </button>
              <button type="button" className="tv-btn icon" title="Снять выделение (Esc)" aria-label="Снять выделение" onClick={() => setSelected(null)}>
                <Icon name="close" size={16} />
              </button>
            </div>
          )}
        </ProChart>
        {newsHere.length > 0 && (
          <ul className="news-legend">
            {newsHere.map((item) => (
              <li key={`${item.time}-${item.code}-${item.currency}`}>
                <span className="news-dot" style={{ background: NEWS_COLORS[item.importance] }} />
                <strong>{item.currency}</strong> {formatServer(item.time + ((realBar?.serverTime ?? 0) - (realBar?.time ?? 0)), true).slice(11)} {item.name}
                {": "}
                факт {newsValue(item, item.actual)}, прогноз {newsValue(item, item.forecast)}, пред. {newsValue(item, item.previous)}
              </li>
            ))}
          </ul>
        )}
        {newsMode !== "none" && newsProblem !== null && <p className="note bad small-text">Новостей нет: {newsProblem}.</p>}
        <p className="muted small-text chart-note">
          Время на оси — сервера брокера ({brokerTimeZone}), как в MT5. Цены — Bid. Тяните график влево — подгрузится более ранняя
          история. Колёсико — масштаб. Границу между панелями можно тянуть мышью.
          {loaded?.hiddenFrom != null &&
            (loaded.hiddenTo != null
              ? ` Свечи с ${serverClock(loaded.hiddenFrom, brokerTimeZone, false)} до ${serverClock(loaded.hiddenTo, brokerTimeZone, false)} не показываются: это набор holdout, его не смотрим до финальной проверки. Индикаторы после этого разрыва считаются заново, поэтому длинной средней там может ещё не хватать свечей.`
              : ` Свечи с ${serverClock(loaded.hiddenFrom, brokerTimeZone, false)} не показываются: это набор holdout, его не смотрим до финальной проверки.`)}
          {loaded?.liveTo != null &&
            ` После него — свечи из MetaTrader, последняя закрытая открылась ${serverClock(loaded.liveTo, brokerTimeZone, loaded.timeframe !== "D1")}; новые появятся после обновления страницы.`}
          {trades.length > 0 &&
            " Сделки: стрелка — вход, кружок — выход, красный и зелёный пунктир — стоп и тейк, линия из точек — уровень сделки, серые квадраты — моменты, которые назвала стратегия."}
          {orders.length > 0 && " Серая линия с квадратом на конце — ордер, который снят без сделки."}
          {online !== null &&
            ` Это сайт в интернете: здесь только свечи из MetaTrader после набора holdout, последние ${online.maxBars} на каждом таймфрейме; история до holdout и сделки прогонов остаются на компьютере. Компьютер присылает свечи и новости раз в час, когда появились новые; последний раз — ${serverClock(online.pushedAt / 1000, brokerTimeZone, true)} по времени сервера.`}
        </p>

        {runError !== null && <div className="card error">{runError}</div>}
        {run !== null ? (
          <RunPanel run={run} guide={guide} trades={trades} symbol={symbol} digits={digits} brokerTimeZone={brokerTimeZone} onFocus={focusOn} />
        ) : online === null ? (
          <LevelsGuide runs={runs} onShow={showExample} />
        ) : null}
      </div>

      <aside className="watchlist card" aria-label="Список инструментов">
        {groups.map((name) => (
          <div key={name}>
            <div className="watch-group">{name}</div>
            {symbols
              .filter((item) => group(item) === name)
              .map((item) => {
                const quote = quotes[item];
                return (
                  <button
                    key={item}
                    type="button"
                    className={item === symbol ? "watch-row active" : "watch-row"}
                    onClick={() => setSymbol(item)}
                  >
                    <span className="watch-symbol">{item}</span>
                    <span className="watch-last">{quote === undefined ? "…" : quote.last.toFixed(quote.digits)}</span>
                    <span className={quote?.change == null ? "watch-change" : quote.change >= 0 ? "watch-change ok" : "watch-change bad"}>
                      {quote?.change == null ? "" : `${quote.change >= 0 ? "+" : ""}${quote.change.toFixed(2)}%`}
                    </span>
                  </button>
                );
              })}
          </div>
        ))}
        <p className="muted small-text">
          Последнее дневное закрытие и изменение за день: из MetaTrader, если он передаёт свечи этого инструмента, иначе — перед
          набором holdout.
        </p>
      </aside>
    </div>
  );
}

const GROUP_ORDER: readonly StudyGroup[] = ["averages", "channels", "trend", "oscillators", "strength", "volume", "levels"];

/** The list an indicator is added from: searched by name, grouped by what the indicators are for. */
function StudyMenu({ studies, onAdd, onClear }: { studies: readonly StudyInstance[]; onAdd: (kind: StudyKind) => void; onClear: () => void }) {
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  // The cursor goes to the search once the panel stands where it will stay: a field
  // that takes it earlier makes a phone scroll sideways to where the panel was.
  useEffect(() => {
    search.current?.focus();
  }, []);
  const wanted = query.trim().toLowerCase();
  const found = STUDIES.filter(
    (definition) => wanted === "" || `${definition.short} ${definition.name} ${definition.about}`.toLowerCase().includes(wanted),
  );
  /** Set when the chart holds as many indicators as it can. */
  const full = addProblem(studies, "sma");
  return (
    <div className="study-menu">
      <input
        className="study-search"
        type="search"
        placeholder="Найти индикатор"
        aria-label="Найти индикатор"
        ref={search}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="study-list">
        {found.length === 0 && <p className="tv-foot">Такого индикатора в списке нет.</p>}
        {GROUP_ORDER.map((name) => {
          const items = found.filter((definition) => definition.group === name);
          if (items.length === 0) return null;
          return (
            <section key={name}>
              <h3 className="study-group">{GROUP_TITLES[name]}</h3>
              {items.map((definition) => {
                const count = studies.filter((item) => item.kind === definition.kind).length;
                const problem = addProblem(studies, definition.kind);
                return (
                  <button
                    key={definition.kind}
                    type="button"
                    className="study-item"
                    disabled={problem !== null}
                    title={problem ?? undefined}
                    onClick={() => onAdd(definition.kind)}
                  >
                    <span className="study-name">
                      {definition.name}
                      <span className="study-short">{definition.short}</span>
                      {count > 0 && <span className="tv-count num">на графике: {count}</span>}
                    </span>
                    <span className="study-about">{definition.about}</span>
                    <span className="study-add">
                      <Icon name="plus" size={16} />
                    </span>
                  </button>
                );
              })}
            </section>
          );
        })}
      </div>
      <div className="study-foot">
        {full !== null && <p className="warn">{full}</p>}
        <p>
          Индикаторы помогают читать график; настройки и цвет — в значке рядом с названием на графике. Объём здесь тиковый: сколько
          раз менялась цена на сервере брокера, а не сколько куплено. В проверке проекта на долларовых парах (ТЗ 17.34) он не показал,
          куда пара пойдёт дальше.
        </p>
        {studies.length > 0 && (
          <button type="button" className="button secondary small" onClick={onClear}>
            Убрать все индикаторы
          </button>
        )}
      </div>
    </div>
  );
}

/** One indicator in the corner of its pane: the name, the values under the pointer and the buttons to hide, set up and remove it. */
function StudyRow({
  instance,
  output,
  index,
  digits,
  up,
  onUpdate,
  onRemove,
}: {
  instance: StudyInstance;
  /** What it draws; absent while it is hidden. */
  output: StudyOutput | undefined;
  index: number | null;
  digits: number;
  /** The settings open upward: the pane is low. */
  up: boolean;
  onUpdate: (patch: { params?: Record<string, number>; color?: string; hidden?: boolean }) => void;
  onRemove: () => void;
}) {
  const definition = studyDefinition(instance.kind);
  const title = studyTitle(instance);
  const places = output?.decimals ?? digits;
  return (
    <div className={instance.hidden ? "lg-row lg-study off" : "lg-row lg-study"}>
      <span className="lg-name" title={definition.name}>
        {title}
      </span>
      {output?.legend.map((item) => (
        <span key={item.label} className="lg-value" title={item.label}>
          <i className={item.color === SPLIT_COLOR ? "lg-swatch split" : "lg-swatch"} style={item.color === SPLIT_COLOR ? undefined : { background: item.color }} />
          {item.values.length > 0 && <span className="num">{number(index === null ? undefined : item.values[index], places)}</span>}
        </span>
      ))}
      <span className="lg-tools">
        <button
          type="button"
          className="lg-btn"
          title={instance.hidden ? "Показать" : "Скрыть"}
          aria-label={`${instance.hidden ? "Показать" : "Скрыть"} ${title}`}
          onClick={() => onUpdate({ hidden: !instance.hidden })}
        >
          <Icon name={instance.hidden ? "eyeOff" : "eye"} size={15} />
        </button>
        <Popover name={`Настройки: ${title}`} title="Настройки" buttonClass="lg-btn" panelClass="form" up={up} button={<Icon name="sliders" size={15} />}>
          {(close) => (
            <div className="st-form">
              <p className="st-title">{definition.name}</p>
              <p className="st-about">{definition.about}</p>
              {definition.params.map((spec) => (
                <ParamField key={spec.key} spec={spec} value={instance.params[spec.key] as number} onCommit={(value) => onUpdate({ params: { [spec.key]: value } })} />
              ))}
              {definition.colored && (
                <div className="st-colors" role="group" aria-label="Цвет линии">
                  <span>Цвет</span>
                  {STUDY_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={color === instance.color ? "st-color on" : "st-color"}
                      style={{ background: color }}
                      title={STUDY_COLOR_NAMES[color]}
                      aria-label={STUDY_COLOR_NAMES[color]}
                      aria-pressed={color === instance.color}
                      onClick={() => onUpdate({ color })}
                    />
                  ))}
                </div>
              )}
              <div className="st-actions">
                <button
                  type="button"
                  className="button secondary small"
                  onClick={() => onUpdate({ params: Object.fromEntries(definition.params.map((spec) => [spec.key, spec.value])) })}
                >
                  Как было
                </button>
                <button
                  type="button"
                  className="button secondary small"
                  onClick={() => {
                    close();
                    onRemove();
                  }}
                >
                  Убрать
                </button>
              </div>
            </div>
          )}
        </Popover>
        <button type="button" className="lg-btn" title="Убрать" aria-label={`Убрать ${title}`} onClick={onRemove}>
          <Icon name="close" size={15} />
        </button>
      </span>
    </div>
  );
}

/** A number of an indicator's settings. What is typed is taken as soon as it is a number inside the limits. */
function ParamField({ spec, value, onCommit }: { spec: StudyParam; value: number; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  if (spec.choices !== undefined) {
    return (
      <label className="st-field wide">
        <span>{spec.label}</span>
        <select value={value} onChange={(event) => onCommit(Number(event.target.value))}>
          {spec.choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <label className="st-field">
      <span>{spec.label}</span>
      <input
        type="number"
        inputMode="decimal"
        min={spec.min}
        max={spec.max}
        step={spec.step}
        value={draft}
        onChange={(event) => {
          const text = event.target.value;
          setDraft(text);
          const parsed = Number(text);
          if (text.trim() !== "" && Number.isFinite(parsed) && parsed >= spec.min && parsed <= spec.max) onCommit(parsed);
        }}
        onBlur={() => setDraft(String(value))}
      />
      <span className="st-range num">
        {spec.min}–{spec.max}
      </span>
    </label>
  );
}

/** A small number field that saves on Enter or when left; a wrong number goes back to the value in use. */
function NumberField(props: { label: string; value: number; max?: number; width: number; onCommit: (value: number) => void }) {
  const { label, value, max, width, onCommit } = props;
  const commit = (text: string): boolean => {
    const typed = Number(text.replace(",", "."));
    if (text.trim() === "" || !Number.isFinite(typed) || typed <= 0 || (max !== undefined && typed > max)) return false;
    if (typed !== value) onCommit(typed);
    return true;
  };
  return (
    <label className="draw-number" title={`${label}: общий со страницей «Сигналы», хранится в этом браузере`}>
      <span>{label}</span>
      <input
        key={value}
        type="text"
        inputMode="decimal"
        defaultValue={String(value)}
        aria-label={label}
        style={{ width }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            event.currentTarget.value = String(value);
            event.currentTarget.blur();
          }
        }}
        onBlur={(event) => {
          if (!commit(event.currentTarget.value)) event.currentTarget.value = String(value);
        }}
      />
    </label>
  );
}
