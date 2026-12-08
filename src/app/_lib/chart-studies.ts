// The chart page's indicators as the person sees them (TZ 17.57): which ones
// can be added, with which settings, and what each one draws. The numbers come
// from chart-math.ts (what the strategies use) and chart-indicators.ts.
//
// The texts explain what an indicator computes. They do not say when to buy or
// sell: no rule of the project trades by an indicator unless the TZ says so.
import type { ChartBar } from "./api-types";
import {
  adx,
  awesome,
  bollinger,
  cci,
  cmf,
  ema,
  envelope,
  hma,
  keltner,
  macd,
  mfi,
  momentum,
  obv,
  parabolicSar,
  roc,
  stochastic,
  supertrend,
  williamsR,
  wma,
  vwap,
  type Bands,
  type VwapAnchor,
} from "./chart-indicators";
import { atr, channel, marketStructure, rsiWilder, sma, swingLevels, type MarketStructure, type SwingLevel } from "./chart-math";

/**
 * Line colours in the order they are given out. Checked with the dataviz
 * palette validator on the chart's dark surface (#121922): lightness band,
 * chroma, colour-blind and normal-vision separation of neighbours, contrast.
 */
export const STUDY_COLORS = ["#338ced", "#e76624", "#9887ef", "#d28e05", "#e24d8b", "#0aac23"] as const;
export const STUDY_COLOR_NAMES: Readonly<Record<string, string>> = {
  "#338ced": "синий",
  "#e76624": "оранжевый",
  "#9887ef": "фиолетовый",
  "#d28e05": "жёлтый",
  "#e24d8b": "розовый",
  "#0aac23": "зелёный",
};
/** Colours that mean a direction, taken from the page's own tokens. */
export const UP_COLOR = "var(--good)";
export const DOWN_COLOR = "var(--danger)";
/** A legend mark for something drawn in both direction colours. */
export const SPLIT_COLOR = "split";

export const MAX_STUDIES = 10;
export const MAX_PANES = 4;

export type StudyKind =
  | "sma"
  | "ema"
  | "wma"
  | "hma"
  | "bollinger"
  | "keltner"
  | "envelope"
  | "psar"
  | "supertrend"
  | "rsi"
  | "stochastic"
  | "macd"
  | "cci"
  | "williams"
  | "roc"
  | "momentum"
  | "awesome"
  | "adx"
  | "atr"
  | "volume"
  | "obv"
  | "vwap"
  | "mfi"
  | "cmf"
  | "donchian"
  | "swings"
  | "structure";

export type StudyGroup = "averages" | "channels" | "trend" | "oscillators" | "strength" | "volume" | "levels";

export const GROUP_TITLES: Readonly<Record<StudyGroup, string>> = {
  averages: "Скользящие средние",
  channels: "Полосы и каналы",
  trend: "Линии, которые идут за ценой",
  oscillators: "Осцилляторы",
  strength: "Сила движения и размер свечи",
  volume: "По тиковому объёму",
  levels: "Уровни стратегий проекта",
};

export interface StudyParam {
  readonly key: string;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  /** The value a new copy starts with. */
  readonly value: number;
  /** A setting picked from a list rather than typed: each value with its name. */
  readonly choices?: readonly { readonly value: number; readonly label: string }[];
}

export interface StudyLine {
  /** One value per bar; NaN where there is nothing to draw. */
  readonly values: readonly number[];
  readonly color: string;
  readonly width: 1 | 2;
  readonly style: "solid" | "dashed";
  /** Drawn as steps: the value holds for the whole bar. */
  readonly steps: boolean;
  /** Points without a line between them. */
  readonly dots: boolean;
  /** Bars that start a new stretch: the line is not joined to them from the bar before. */
  readonly breaks: readonly number[];
}

export interface StudyLegendItem {
  readonly label: string;
  readonly color: string;
  /** One value per bar; empty when the mark has no number to show. */
  readonly values: readonly number[];
}

/** What one indicator draws over the loaded bars. */
export interface StudyOutput {
  readonly id: string;
  readonly title: string;
  readonly pane: "price" | "own";
  readonly lines: readonly StudyLine[];
  /** Columns from zero; `rising` picks the colour of each. */
  readonly histogram: { readonly values: readonly number[]; readonly rising: readonly boolean[] } | null;
  /** Horizontal marks of the indicator's own scale. */
  readonly guides: readonly number[];
  /** Decimals of the values; null means as many as the instrument's price has. */
  readonly decimals: number | null;
  readonly swings: readonly SwingLevel[] | null;
  /** Swing labels and breaks of the market structure study; null for every other one. */
  readonly structure: StructureView | null;
  readonly legend: readonly StudyLegendItem[];
}

/** The market structure and where its swing labels stand: on the swing itself or on the bar that confirmed it. */
export interface StructureView extends MarketStructure {
  readonly labelAt: "event" | "confirmed";
}

type Drawn = Pick<StudyOutput, "lines" | "legend"> & Partial<Pick<StudyOutput, "histogram" | "guides" | "decimals" | "swings" | "structure">>;
type Params = Readonly<Record<string, number>>;

export interface StudyDefinition {
  readonly kind: StudyKind;
  /** The short name on the chart: "SMA". */
  readonly short: string;
  readonly name: string;
  /** What it computes, in plain words. */
  readonly about: string;
  readonly group: StudyGroup;
  readonly pane: "price" | "own";
  readonly params: readonly StudyParam[];
  /** Settings of the second, third… copy, so that two averages do not land on each other. */
  readonly next?: readonly Params[];
  /** False when the lines take direction colours and the copy's own colour is not used. */
  readonly colored: boolean;
  readonly title?: (params: Params) => string;
  readonly draw: (params: Params, bars: readonly ChartBar[], color: string) => Drawn;
}

export interface StudyInstance {
  readonly id: string;
  readonly kind: StudyKind;
  readonly params: Params;
  readonly color: string;
  readonly hidden: boolean;
}

const period = (value: number, label = "Период", max = 500): StudyParam => ({ key: "period", label, min: 2, max, step: 1, value });
const param = (key: string, label: string, min: number, max: number, step: number, value: number): StudyParam => ({ key, label, min, max, step, value });
const of = (params: Params, key: string): number => params[key] as number;
const closes = (bars: readonly ChartBar[]): number[] => bars.map((bar) => bar.close);

const line = (values: readonly number[], color: string, options: Partial<Omit<StudyLine, "values" | "color">> = {}): StudyLine => ({
  values,
  color,
  width: 2,
  style: "solid",
  steps: false,
  dots: false,
  breaks: [],
  ...options,
});

/** A second colour next to the copy's own, for a signal line. */
const partner = (color: string): string => (color === STUDY_COLORS[1] ? STUDY_COLORS[0] : STUDY_COLORS[1]);

const single = (values: readonly number[], color: string, label: string): Drawn => ({
  lines: [line(values, color)],
  legend: [{ label, color, values }],
});

const bands = (result: Bands, color: string, steps = false): Drawn => ({
  lines: [
    line(result.upper, color, { width: 1, steps }),
    line(result.middle, color, { width: 1, style: "dashed", steps }),
    line(result.lower, color, { width: 1, steps }),
  ],
  legend: [
    { label: "верхняя линия", color, values: result.upper },
    { label: "средняя", color, values: result.middle },
    { label: "нижняя линия", color, values: result.lower },
  ],
});

const rising = (values: readonly number[]): boolean[] => values.map((value, index) => index === 0 || value >= (values[index - 1] as number));

/** Where the average by volume starts again, as the setting stores it. */
const ANCHORS: readonly { readonly value: number; readonly label: string; readonly every: string; readonly anchor: VwapAnchor }[] = [
  { value: 1, label: "день", every: "каждый день", anchor: "day" },
  { value: 2, label: "неделя", every: "каждую неделю", anchor: "week" },
  { value: 3, label: "месяц", every: "каждый месяц", anchor: "month" },
];
const anchorOf = (params: Params): (typeof ANCHORS)[number] => ANCHORS.find((item) => item.value === of(params, "anchor")) ?? (ANCHORS[0] as (typeof ANCHORS)[number]);

/** The bars at which a new period starts, the first bar aside. */
const periodStarts = (periods: readonly number[]): number[] =>
  periods.flatMap((period, index) => (index > 0 && period !== periods[index - 1] ? [index] : []));

export const STUDIES: readonly StudyDefinition[] = [
  {
    kind: "sma",
    short: "SMA",
    name: "Простая скользящая средняя",
    about: "Средняя цена закрытия за N свечей. Сглаживает график: видно общее направление.",
    group: "averages",
    pane: "price",
    params: [period(50)],
    next: [{ period: 200 }, { period: 20 }],
    colored: true,
    draw: (params, bars, color) => single(sma(closes(bars), of(params, "period")), color, "средняя"),
  },
  {
    kind: "ema",
    short: "EMA",
    name: "Экспоненциальная средняя",
    about: "Средняя, в которой последние свечи весят больше. Поворачивает за ценой быстрее простой.",
    group: "averages",
    pane: "price",
    params: [period(20)],
    next: [{ period: 50 }, { period: 200 }],
    colored: true,
    draw: (params, bars, color) => single(ema(closes(bars), of(params, "period")), color, "средняя"),
  },
  {
    kind: "wma",
    short: "WMA",
    name: "Взвешенная средняя",
    about: "Средняя с весами по порядку: самая новая свеча весит больше всех, самая старая — меньше всех.",
    group: "averages",
    pane: "price",
    params: [period(20)],
    next: [{ period: 50 }],
    colored: true,
    draw: (params, bars, color) => single(wma(closes(bars), of(params, "period")), color, "средняя"),
  },
  {
    kind: "hma",
    short: "HMA",
    name: "Средняя Халла",
    about: "Собрана из трёх взвешенных средних так, чтобы почти не отставать от цены.",
    group: "averages",
    pane: "price",
    params: [period(21, "Период", 400)],
    next: [{ period: 55 }],
    colored: true,
    draw: (params, bars, color) => single(hma(closes(bars), of(params, "period")), color, "средняя"),
  },
  {
    kind: "bollinger",
    short: "BB",
    name: "Полосы Боллинджера",
    about: "Средняя за N свечей и две линии на расстоянии K стандартных отклонений. Полосы расходятся, когда цена мечется, и сжимаются в затишье.",
    group: "channels",
    pane: "price",
    params: [period(20), param("width", "Ширина, отклонений", 0.5, 5, 0.1, 2)],
    colored: true,
    draw: (params, bars, color) => bands(bollinger(closes(bars), of(params, "period"), of(params, "width")), color),
  },
  {
    kind: "keltner",
    short: "KC",
    name: "Канал Кельтнера",
    about: "Экспоненциальная средняя и две линии на расстоянии K средних размеров свечи (ATR).",
    group: "channels",
    pane: "price",
    params: [period(20), param("range", "Период ATR", 2, 200, 1, 10), param("width", "Ширина, ATR", 0.5, 10, 0.1, 2)],
    colored: true,
    draw: (params, bars, color) => bands(keltner(bars, of(params, "period"), of(params, "range"), of(params, "width")), color),
  },
  {
    kind: "envelope",
    short: "ENV",
    name: "Конверт",
    about: "Простая средняя за N свечей и две линии на P процентов выше и ниже неё.",
    group: "channels",
    pane: "price",
    params: [period(20), param("percent", "Отступ, %", 0.05, 20, 0.05, 1)],
    colored: true,
    draw: (params, bars, color) => bands(envelope(closes(bars), of(params, "period"), of(params, "percent")), color),
  },
  {
    kind: "psar",
    short: "SAR",
    name: "Параболик SAR",
    about: "Точки под ценой при росте и над ценой при падении. С каждым новым экстремумом они подтягиваются быстрее, а когда цена их задевает, перескакивают на другую сторону.",
    group: "trend",
    pane: "price",
    params: [param("step", "Шаг", 0.005, 0.2, 0.005, 0.02), param("max", "Предел", 0.05, 1, 0.05, 0.2)],
    colored: true,
    draw: (params, bars, color) => {
      const { value } = parabolicSar(bars, of(params, "step"), of(params, "max"));
      return { lines: [line(value, color, { dots: true })], legend: [{ label: "точка", color, values: value }] };
    },
  },
  {
    kind: "supertrend",
    short: "Supertrend",
    name: "Супертренд",
    about: "Линия на расстоянии K размеров свечи (ATR) от цены: зелёная под ценой, красная над ней. Меняет сторону, когда свеча закрылась за линией.",
    group: "trend",
    pane: "price",
    params: [period(10, "Период ATR", 200), param("width", "Расстояние, ATR", 0.5, 10, 0.5, 3)],
    colored: false,
    draw: (params, bars) => {
      const result = supertrend(bars, of(params, "period"), of(params, "width"));
      const side = (up: boolean): number[] => result.value.map((value, index) => (result.rising[index] === up ? value : Number.NaN));
      return {
        lines: [line(side(true), UP_COLOR), line(side(false), DOWN_COLOR)],
        legend: [{ label: "линия", color: SPLIT_COLOR, values: result.value }],
      };
    },
  },
  {
    kind: "rsi",
    short: "RSI",
    name: "Индекс относительной силы",
    about: "От 0 до 100: какую долю движения за N свечей составил рост. Считается по Уайлдеру, как в стратегиях проекта; правило со страницы «Сигналы» смотрит RSI с периодом 2.",
    group: "oscillators",
    pane: "own",
    params: [period(14, "Период", 200)],
    next: [{ period: 2 }],
    colored: true,
    draw: (params, bars, color) => {
      const length = of(params, "period");
      const edge = length <= 2 ? 5 : 30;
      return { ...single(rsiWilder(closes(bars), length), color, "RSI"), guides: [edge, 100 - edge], decimals: 2 };
    },
  },
  {
    kind: "stochastic",
    short: "Stoch",
    name: "Стохастик",
    about: "От 0 до 100: где закрытие стоит между минимумом и максимумом N свечей. Вторая линия — сглаженная первая.",
    group: "oscillators",
    pane: "own",
    params: [period(14, "Период", 200), param("smooth", "Сглаживание %K", 1, 50, 1, 3), param("signal", "Сглаживание %D", 1, 50, 1, 3)],
    colored: true,
    draw: (params, bars, color) => {
      const { k, d } = stochastic(bars, of(params, "period"), of(params, "smooth"), of(params, "signal"));
      return {
        lines: [line(k, color), line(d, partner(color), { width: 1 })],
        legend: [
          { label: "%K", color, values: k },
          { label: "%D", color: partner(color), values: d },
        ],
        guides: [20, 80],
        decimals: 2,
      };
    },
  },
  {
    kind: "macd",
    short: "MACD",
    name: "MACD",
    about: "Разница двух экспоненциальных средних, быстрой и медленной. Вторая линия — её сглаженная копия, столбики — расстояние между линиями.",
    group: "oscillators",
    pane: "own",
    params: [param("fast", "Быстрая", 2, 200, 1, 12), param("slow", "Медленная", 3, 400, 1, 26), param("signal", "Сглаживание", 2, 100, 1, 9)],
    colored: true,
    draw: (params, bars, color) => {
      const result = macd(closes(bars), of(params, "fast"), of(params, "slow"), of(params, "signal"));
      return {
        lines: [line(result.macd, color), line(result.signal, partner(color), { width: 1 })],
        histogram: { values: result.histogram, rising: result.histogram.map((value) => value >= 0) },
        legend: [
          { label: "MACD", color, values: result.macd },
          { label: "сглаженная", color: partner(color), values: result.signal },
          { label: "разница", color: SPLIT_COLOR, values: result.histogram },
        ],
        guides: [0],
      };
    },
  },
  {
    kind: "cci",
    short: "CCI",
    name: "Индекс товарного канала",
    about: "Насколько цена отошла от своей средней, в единицах обычного для неё отклонения. Около нуля — цена у средней.",
    group: "oscillators",
    pane: "own",
    params: [period(20, "Период", 200)],
    colored: true,
    draw: (params, bars, color) => ({ ...single(cci(bars, of(params, "period")), color, "CCI"), guides: [-100, 100], decimals: 2 }),
  },
  {
    kind: "williams",
    short: "%R",
    name: "Процентный диапазон Вильямса",
    about: "От 0 до −100: насколько закрытие ниже максимума N свечей. Тот же стохастик, только перевёрнутый и без сглаживания.",
    group: "oscillators",
    pane: "own",
    params: [period(14, "Период", 200)],
    colored: true,
    draw: (params, bars, color) => ({ ...single(williamsR(bars, of(params, "period")), color, "%R"), guides: [-80, -20], decimals: 2 }),
  },
  {
    kind: "roc",
    short: "ROC",
    name: "Скорость изменения",
    about: "На сколько процентов цена изменилась за N свечей.",
    group: "oscillators",
    pane: "own",
    params: [period(12, "Период", 200)],
    colored: true,
    draw: (params, bars, color) => ({ ...single(roc(closes(bars), of(params, "period")), color, "ROC, %"), guides: [0], decimals: 2 }),
  },
  {
    kind: "momentum",
    short: "Mom",
    name: "Моментум",
    about: "Разница между закрытием и закрытием N свечей назад, в единицах цены.",
    group: "oscillators",
    pane: "own",
    params: [period(10, "Период", 200)],
    colored: true,
    draw: (params, bars, color) => ({ ...single(momentum(closes(bars), of(params, "period")), color, "моментум"), guides: [0] }),
  },
  {
    kind: "awesome",
    short: "AO",
    name: "Awesome Oscillator",
    about: "Разница средних за 5 и 34 свечи, взятых по середине свечи. Столбик зелёный, когда значение выше предыдущего.",
    group: "oscillators",
    pane: "own",
    params: [param("fast", "Быстрая", 2, 100, 1, 5), param("slow", "Медленная", 3, 300, 1, 34)],
    colored: false,
    draw: (params, bars) => {
      const values = awesome(bars, of(params, "fast"), of(params, "slow"));
      return {
        lines: [],
        histogram: { values, rising: rising(values) },
        legend: [{ label: "AO", color: SPLIT_COLOR, values }],
      };
    },
  },
  {
    kind: "adx",
    short: "ADX",
    name: "Сила движения ADX",
    about: "Толстая линия — сила движения от 0 до 100, без направления. Зелёная +DI — доля движения вверх, красная −DI — вниз.",
    group: "strength",
    pane: "own",
    params: [period(14, "Период", 200)],
    colored: true,
    draw: (params, bars, color) => {
      const result = adx(bars, of(params, "period"));
      return {
        lines: [line(result.plus, UP_COLOR, { width: 1 }), line(result.minus, DOWN_COLOR, { width: 1 }), line(result.adx, color)],
        legend: [
          { label: "ADX", color, values: result.adx },
          { label: "+DI", color: UP_COLOR, values: result.plus },
          { label: "−DI", color: DOWN_COLOR, values: result.minus },
        ],
        decimals: 2,
      };
    },
  },
  {
    kind: "atr",
    short: "ATR",
    name: "Средний размер свечи ATR",
    about: "Средний размах свечи за N свечей с учётом разрывов между ними. В ATR стратегии проекта меряют расстояния: например, пробой — это закрытие дальше 0,1 ATR за уровнем.",
    group: "strength",
    pane: "own",
    params: [period(14, "Период", 200)],
    colored: true,
    draw: (params, bars, color) => single(atr(bars, of(params, "period")), color, "ATR"),
  },
  {
    kind: "volume",
    short: "Vol",
    name: "Тиковый объём",
    about:
      "Сколько раз за свечу менялась цена на сервере брокера, а не сколько куплено и продано; уровень зависит от сервера и года. Столбик зелёный у свечи, закрывшейся выше открытия. Линия — средняя за N свечей.",
    group: "volume",
    pane: "own",
    params: [period(20, "Средняя за")],
    colored: true,
    draw: (params, bars, color) => {
      const volume = bars.map((bar) => bar.tickVolume);
      const average = sma(volume, of(params, "period"));
      return {
        lines: [line(average, color, { width: 1 })],
        histogram: { values: volume, rising: bars.map((bar) => bar.close >= bar.open) },
        legend: [
          { label: "объём", color: SPLIT_COLOR, values: volume },
          { label: "средняя", color, values: average },
        ],
        decimals: 0,
      };
    },
  },
  {
    kind: "obv",
    short: "OBV",
    name: "Балансовый объём OBV",
    about:
      "Накопленный тиковый объём: объём свечи прибавляется, если она закрылась выше предыдущей, и вычитается, если ниже. Счёт идёт от первой загруженной свечи, поэтому смысл имеет наклон линии, а не само число.",
    group: "volume",
    pane: "own",
    params: [],
    colored: true,
    draw: (_params, bars, color) => ({ ...single(obv(bars), color, "OBV"), decimals: 0 }),
  },
  {
    kind: "vwap",
    short: "VWAP",
    name: "Средняя цена по объёму VWAP",
    about:
      "Средняя цена свечей (максимум, минимум, закрытие), взвешенная по тиковому объёму, от начала дня, недели или месяца по времени сервера. На D1 выберите неделю или месяц: дневная начинается заново на каждой свече.",
    group: "volume",
    pane: "price",
    params: [
      {
        key: "anchor",
        label: "Начинать заново",
        min: 1,
        max: 3,
        step: 1,
        value: 1,
        choices: ANCHORS.map(({ value, every }) => ({ value, label: every })),
      },
    ],
    colored: true,
    title: (params) => `VWAP ${anchorOf(params).label}`,
    draw: (params, bars, color) => {
      const result = vwap(bars, anchorOf(params).anchor);
      return {
        lines: [line(result.value, color, { breaks: periodStarts(result.period) })],
        legend: [{ label: "VWAP", color, values: result.value }],
      };
    },
  },
  {
    kind: "mfi",
    short: "MFI",
    name: "Индекс денежного потока MFI",
    about: "От 0 до 100: как RSI, только каждая свеча весит по своему тиковому объёму. Считается по средней цене свечи (максимум, минимум, закрытие).",
    group: "volume",
    pane: "own",
    params: [period(14, "Период", 200)],
    colored: true,
    draw: (params, bars, color) => ({ ...single(mfi(bars, of(params, "period")), color, "MFI"), guides: [20, 80], decimals: 2 }),
  },
  {
    kind: "cmf",
    short: "CMF",
    name: "Денежный поток Чайкина CMF",
    about: "От −1 до +1: где в среднем закрывались свечи за N свечей — у максимума (+1) или у минимума (−1), с весом по тиковому объёму.",
    group: "volume",
    pane: "own",
    params: [period(20, "Период", 200)],
    colored: true,
    draw: (params, bars, color) => ({ ...single(cmf(bars, of(params, "period")), color, "CMF"), guides: [0], decimals: 3 }),
  },
  {
    kind: "donchian",
    short: "Экстремум",
    name: "Экстремум N свечей",
    about: "Самый высокий максимум и самый низкий минимум N предыдущих свечей, текущая не в счёт. Так уровень пробоя считают стратегии проекта; в TradingView похожий канал Дончиана берёт и текущую свечу.",
    group: "levels",
    pane: "price",
    params: [period(20, "Свечей")],
    next: [{ period: 55 }],
    colored: true,
    draw: (params, bars, color) => {
      const points = channel(bars, of(params, "period"));
      const high = points.map((point) => point?.high ?? Number.NaN);
      const low = points.map((point) => point?.low ?? Number.NaN);
      return {
        lines: [line(high, color, { width: 1, steps: true }), line(low, color, { width: 1, steps: true })],
        legend: [
          { label: "максимум", color, values: high },
          { label: "минимум", color, values: low },
        ],
      };
    },
  },
  {
    kind: "swings",
    short: "Развороты",
    name: "Развороты ±N свечей",
    about: "Свечи, чей максимум выше (минимум ниже), чем у N свечей слева и справа, и уровни от них: красный над ценой, зелёный под ней. Разворот становится известен только через N свечей после него.",
    group: "levels",
    pane: "price",
    params: [param("wings", "Свечей с каждой стороны", 2, 50, 1, 10)],
    colored: false,
    title: (params) => `Развороты ±${of(params, "wings")}`,
    draw: (params, bars) => ({
      lines: [],
      swings: swingLevels(bars, of(params, "wings"), 120),
      legend: [{ label: "уровни разворотов", color: SPLIT_COLOR, values: [] }],
    }),
  },
  {
    kind: "structure",
    short: "Структура",
    name: "Структура рынка (HH, HL, BOS, CHoCH)",
    about:
      "Развороты ±N свечей с подписями: максимум строго выше N свечей слева и справа (минимум — строго ниже); при равных соседях разворота нет. HH — максимум выше прошлого максимума, LH — ниже или равен; HL — минимум выше прошлого минимума или равен, LL — ниже. У первого разворота каждой стороны подписи нет: сравнить не с чем. BOS — закрытие свечи за последним непробитым разворотом в сторону прошлого пробоя (или первый пробой), CHoCH — против неё; касание тенью без закрытия — не пробой. Разворот становится известен только на закрытии N-й свечи после него: по умолчанию подпись стоит на этой свече, в настройке её можно перенести на сам разворот. Пробой отмечается на свече, чьё закрытие его дало. Задним числом ничего не перерисовывается. Это описание графика, не сигнал: вход по слому структуры проверен в ТЗ 17.25 на 14 753 сделках — около нуля до издержек и минус после них; пробой уровня, ретест и ложный пробой тоже проверены без преимущества.",
    group: "levels",
    pane: "price",
    params: [
      param("wings", "Свечей с каждой стороны", 2, 50, 1, 5),
      {
        key: "labelAt",
        label: "Подпись разворота",
        min: 0,
        max: 1,
        step: 1,
        value: 1,
        choices: [
          { value: 1, label: "где он стал известен" },
          { value: 0, label: "на самом развороте" },
        ],
      },
    ],
    colored: false,
    title: (params) => `Структура ±${of(params, "wings")}`,
    draw: (params, bars) => ({
      lines: [],
      structure: { ...marketStructure(bars, of(params, "wings")), labelAt: of(params, "labelAt") === 0 ? "event" : "confirmed" },
      legend: [{ label: "пробои вверх и вниз", color: SPLIT_COLOR, values: [] }],
    }),
  },
];

const BY_KIND = new Map<string, StudyDefinition>(STUDIES.map((definition) => [definition.kind, definition]));

export function studyDefinition(kind: StudyKind): StudyDefinition {
  return BY_KIND.get(kind) as StudyDefinition;
}

/** A setting brought to its step and its limits; anything that is not a number becomes the starting value. */
function cleanValue(spec: StudyParam, raw: unknown): number {
  if (spec.choices !== undefined) return spec.choices.some((choice) => choice.value === raw) ? (raw as number) : spec.value;
  const value = typeof raw === "number" && Number.isFinite(raw) ? raw : spec.value;
  const stepped = Math.round(value / spec.step) * spec.step;
  return Number(Math.min(spec.max, Math.max(spec.min, stepped)).toFixed(4));
}

/** Every setting of the kind, each inside its limits. */
export function cleanParams(kind: StudyKind, raw: Readonly<Record<string, unknown>>): Record<string, number> {
  return Object.fromEntries(studyDefinition(kind).params.map((spec) => [spec.key, cleanValue(spec, raw[spec.key])]));
}

/** The name on the chart: the short name and the settings, "SMA 50". */
export function studyTitle(instance: Pick<StudyInstance, "kind" | "params">): string {
  const definition = studyDefinition(instance.kind);
  if (definition.title !== undefined) return definition.title(instance.params);
  return [definition.short, ...definition.params.map((spec) => String(of(instance.params, spec.key)))].join(" ");
}

/** The first colour nobody has taken; when all are taken, the one used least. */
export function nextColor(list: readonly StudyInstance[]): string {
  const counts = STUDY_COLORS.map((color) => list.filter((item) => item.color === color).length);
  return STUDY_COLORS[counts.indexOf(Math.min(...counts))] as string;
}

/** Why one more indicator of this kind cannot be added; null when it can. */
export function addProblem(list: readonly StudyInstance[], kind: StudyKind): string | null {
  if (list.length >= MAX_STUDIES) return `На графике уже ${MAX_STUDIES} индикаторов: уберите один, чтобы добавить новый.`;
  const panes = list.filter((item) => studyDefinition(item.kind).pane === "own").length;
  if (studyDefinition(kind).pane === "own" && panes >= MAX_PANES) {
    return `Под графиком уже ${MAX_PANES} панели: уберите одну, чтобы добавить новую.`;
  }
  return null;
}

/** The list with one more indicator; unchanged when there is no room. */
export function addStudy(list: readonly StudyInstance[], kind: StudyKind, params: Readonly<Record<string, number>> = {}): StudyInstance[] {
  if (addProblem(list, kind) !== null) return [...list];
  const definition = studyDefinition(kind);
  const same = list.filter((item) => item.kind === kind).length;
  const preset = same === 0 ? {} : (definition.next?.[same - 1] ?? {});
  let number = 1;
  while (list.some((item) => item.id === `${kind}-${number}`)) number += 1;
  return [...list, { id: `${kind}-${number}`, kind, params: cleanParams(kind, { ...preset, ...params }), color: nextColor(list), hidden: false }];
}

/** The list with an indicator of this kind and these settings on show: an existing one is used, else one is added. */
export function ensureStudy(list: readonly StudyInstance[], kind: StudyKind, params: Readonly<Record<string, number>>): StudyInstance[] {
  const wanted = cleanParams(kind, params);
  const matches = (item: StudyInstance): boolean => item.kind === kind && Object.keys(params).every((key) => item.params[key] === wanted[key]);
  if (!list.some(matches)) return addStudy(list, kind, params);
  return list.map((item) => (matches(item) ? { ...item, hidden: false } : item));
}

/**
 * The indicators a saved strategy reads, so that its trades can be checked
 * against them on the chart. The periods are the ones in the strategy's code.
 */
export function strategyStudies(strategy: string): readonly { readonly kind: StudyKind; readonly params: Readonly<Record<string, number>> }[] {
  if (strategy === "BreakoutRetestV1-B") return [{ kind: "sma", params: { period: 200 } }];
  // Every variant of the RSI(2) pullback: trend by SMA(200), entry by RSI(2), exit by SMA(5).
  if (strategy.startsWith("Rsi2Reversion")) {
    return [
      { kind: "sma", params: { period: 200 } },
      { kind: "sma", params: { period: 5 } },
      { kind: "rsi", params: { period: 2 } },
    ];
  }
  return [];
}

/** The list with everything a strategy reads on show; what does not fit on the chart is left out. */
export function withStrategyStudies(list: readonly StudyInstance[], strategy: string): StudyInstance[] {
  return strategyStudies(strategy).reduce((shown, item) => ensureStudy(shown, item.kind, item.params), [...list]);
}

export function updateStudy(
  list: readonly StudyInstance[],
  id: string,
  patch: { readonly params?: Readonly<Record<string, number>>; readonly color?: string; readonly hidden?: boolean },
): StudyInstance[] {
  return list.map((item) => {
    if (item.id !== id) return item;
    return {
      ...item,
      params: patch.params === undefined ? item.params : cleanParams(item.kind, { ...item.params, ...patch.params }),
      color: patch.color !== undefined && (STUDY_COLORS as readonly string[]).includes(patch.color) ? patch.color : item.color,
      hidden: patch.hidden ?? item.hidden,
    };
  });
}

/** What the indicator draws over these bars. */
export interface LinePoint {
  readonly value: number;
  /** Drawn transparent: the point is there only so that the line is not joined across a hole. */
  readonly hidden: boolean;
}

/**
 * How a line with holes is handed to the chart. A line series joins its points
 * across empty bars, so a hole inside the line is filled with invisible points
 * that already stand at the next value, and the last point before the hole is
 * invisible too: the colour of a point is the colour of the stretch that
 * starts at it. Null where there is nothing: before the first value and after
 * the last one. `breaks` are bars that start a new stretch although the bar
 * before has a value: that bar's point is invisible as well.
 */
export function linePoints(values: readonly number[], breaks: readonly number[] = []): (LinePoint | null)[] {
  const starts = new Set(breaks);
  let last = values.length - 1;
  while (last >= 0 && !Number.isFinite(values[last])) last -= 1;
  const out: (LinePoint | null)[] = new Array<LinePoint | null>(values.length).fill(null);
  let ahead = Number.NaN;
  for (let index = last; index >= 0; index--) {
    const value = values[index] as number;
    if (Number.isFinite(value)) {
      out[index] = { value, hidden: index < last && (!Number.isFinite(values[index + 1]) || starts.has(index + 1)) };
      ahead = value;
    } else {
      out[index] = { value: ahead, hidden: true };
    }
  }
  // Nothing stands before the first value: the invisible points there would only stretch the scale.
  for (let index = 0; index <= last && !Number.isFinite(values[index]); index++) out[index] = null;
  return out;
}

/**
 * Index of the first bar after a break in the loaded history: the bars of the
 * hidden holdout set are not served, so the candle before it and the candle
 * after it are not neighbours. Zero when the loaded bars lie on one side.
 */
export function restartIndex(bars: readonly { readonly time: number }[], hiddenTo: number | null): number {
  if (hiddenTo === null) return 0;
  const index = bars.findIndex((bar) => bar.time >= hiddenTo);
  return index > 0 ? index : 0;
}

/**
 * One value per bar, computed separately before and after a break in the
 * history, so that nothing is carried across it: an average of 200 bars after
 * the break has no value until 200 bars have passed there.
 */
export function acrossBreak<B, T>(bars: readonly B[], restart: number, compute: (part: readonly B[]) => readonly T[]): T[] {
  if (restart <= 0 || restart >= bars.length) return [...compute(bars)];
  return [...compute(bars.slice(0, restart)), ...compute(bars.slice(restart))];
}

/** What an indicator draws; `restart` is the first bar after a break in the history (see `restartIndex`). */
export function buildStudy(instance: StudyInstance, bars: readonly ChartBar[], restart = 0): StudyOutput {
  const definition = studyDefinition(instance.kind);
  const split = restart > 0 && restart < bars.length;
  const first = definition.draw(instance.params, split ? bars.slice(0, restart) : bars, instance.color);
  const second = split ? definition.draw(instance.params, bars.slice(restart), instance.color) : null;
  const joined = (before: readonly number[], after: readonly number[] | undefined): readonly number[] => (second === null ? before : [...before, ...(after ?? [])]);
  const moved = (level: SwingLevel): SwingLevel => ({
    ...level,
    index: level.index + restart,
    knownIndex: level.knownIndex + restart,
    endIndex: level.endIndex + restart,
  });
  return {
    id: instance.id,
    title: studyTitle(instance),
    pane: definition.pane,
    lines: first.lines.map((item, index) => {
      if (second === null) return item;
      const after = second.lines[index];
      return {
        ...item,
        values: joined(item.values, after?.values),
        breaks: [...item.breaks, restart, ...(after?.breaks ?? []).map((at) => at + restart)],
      };
    }),
    histogram:
      first.histogram == null
        ? null
        : second === null
          ? first.histogram
          : {
              values: [...first.histogram.values, ...(second.histogram?.values ?? [])],
              rising: [...first.histogram.rising, ...(second.histogram?.rising ?? [])],
            },
    guides: first.guides ?? [],
    decimals: first.decimals ?? null,
    swings: first.swings == null ? null : [...first.swings, ...(second?.swings ?? []).map(moved)],
    structure:
      first.structure == null
        ? null
        : {
            labelAt: first.structure.labelAt,
            swings: [
              ...first.structure.swings,
              ...(second?.structure?.swings ?? []).map((swing) => ({ ...swing, index: swing.index + restart, knownIndex: swing.knownIndex + restart })),
            ],
            breaks: [
              ...first.structure.breaks,
              ...(second?.structure?.breaks ?? []).map((item) => ({ ...item, index: item.index + restart, fromIndex: item.fromIndex + restart })),
            ],
          },
    legend: first.legend.map((item, index) => ({ ...item, values: joined(item.values, second?.legend[index]?.values) })),
  };
}

export const CHART_TYPES = ["candles", "hollow", "bars", "line", "area", "heikin"] as const;
export type ChartType = (typeof CHART_TYPES)[number];
export const CHART_TYPE_TITLES: Readonly<Record<ChartType, string>> = {
  candles: "Свечи",
  hollow: "Пустые свечи",
  bars: "Бары",
  line: "Линия",
  area: "Область",
  heikin: "Хейкен Аши",
};

export const SCALE_MODES = ["normal", "log", "percent"] as const;
export type ScaleMode = (typeof SCALE_MODES)[number];
export const SCALE_TITLES: Readonly<Record<ScaleMode, string>> = {
  normal: "Обычная",
  log: "Логарифмическая",
  percent: "В процентах",
};

/** How the person has set the chart up; kept in the browser. */
export interface ChartSetup {
  readonly type: ChartType;
  readonly scale: ScaleMode;
  readonly grid: boolean;
  /** The crosshair sticks to the candle's close. */
  readonly magnet: boolean;
  readonly studies: readonly StudyInstance[];
}

export const DEFAULT_SETUP: ChartSetup = { type: "candles", scale: "normal", grid: true, magnet: false, studies: [] };

/** The setup from the text kept in the browser; whatever cannot be read falls back to the default. */
export function parseSetup(text: string | null): ChartSetup {
  if (text === null) return DEFAULT_SETUP;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return DEFAULT_SETUP;
  }
  if (typeof raw !== "object" || raw === null) return DEFAULT_SETUP;
  const source = raw as Record<string, unknown>;
  const studies: StudyInstance[] = [];
  for (const item of Array.isArray(source.studies) ? (source.studies as unknown[]) : []) {
    if (typeof item !== "object" || item === null) continue;
    const { id, kind, params, color, hidden } = item as Record<string, unknown>;
    if (typeof id !== "string" || typeof kind !== "string" || !BY_KIND.has(kind)) continue;
    if (studies.some((study) => study.id === id) || addProblem(studies, kind as StudyKind) !== null) continue;
    studies.push({
      id,
      kind: kind as StudyKind,
      params: cleanParams(kind as StudyKind, typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {}),
      color: typeof color === "string" && (STUDY_COLORS as readonly string[]).includes(color) ? color : nextColor(studies),
      hidden: hidden === true,
    });
  }
  const pick = <T extends string>(list: readonly T[], value: unknown, fallback: T): T => (list.includes(value as T) ? (value as T) : fallback);
  return {
    type: pick(CHART_TYPES, source.type, DEFAULT_SETUP.type),
    scale: pick(SCALE_MODES, source.scale, DEFAULT_SETUP.scale),
    grid: source.grid !== false,
    magnet: source.magnet === true,
    studies,
  };
}
