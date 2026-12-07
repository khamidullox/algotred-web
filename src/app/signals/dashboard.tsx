// What the "Signals" page draws, whether its data was computed here at home
// or came in a snapshot from the computer (TZ 17.55). Server components: no
// state of their own; the deposit form and the lot live in risk-controls.tsx.
import { DateTime } from "luxon";
import type { ReactNode } from "react";
import { Hint } from "../_components/hint";
import { Term } from "../_components/term";
import { formatInZone } from "../../data/time";
import type { DailyPosition, DailyTrade } from "../../signals/daily-state";
import { FEED_FOLDER } from "../../signals/terminal-feed";
import { RSI2_REVERSION } from "../../strategies/rsi2-reversion-d1";
import { JOURNAL_DAYS, type JournalTrade } from "../_lib/signals-journal";
import { STALE_AFTER_DAYS, type SignalCard, type SignalsView } from "../_lib/signals-store";
import { HEARTBEAT_MS } from "../_lib/snapshot-push";
import type { StrategyStats } from "../_lib/strategy-stats";
import { EquityCurve, type CurvePoint } from "./equity-curve";
import { LotAdvice, RiskForm, type RiskDefaults } from "./risk-controls";

/** When the orders are placed by hand: the hour the rule was checked with (TZ 17.49). */
const ORDER_HOUR = "к 9:00 по Ташкенту";
/** A snapshot older than this means the computer is not sending any more: it sends at least once in half an hour. */
const SNAPSHOT_STALE_SECONDS = (HEARTBEAT_MS + 10 * 60_000) / 1000;

const DIRECTION = { BUY: "покупка", SELL: "продажа" } as const;
const ACTION = { BUY: "купить", SELL: "продать" } as const;
const TO_CLOSE = { BUY: "покупку", SELL: "продажу" } as const;

export type DashboardMode =
  /** Computed here, now. */
  | { readonly kind: "live"; readonly dataDir: string }
  /** Computed here for a past day. */
  | { readonly kind: "past"; readonly date: string; readonly dataDir: string }
  /** Drawn online from a snapshot the computer sent. */
  | { readonly kind: "cloud"; readonly pushedAt: number; readonly now: number };

const ru = (value: number, digits: number): string => value.toLocaleString("ru-RU", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const signedR = (value: number, digits = 2): string => `${value > 0 ? "+" : value < 0 ? "−" : ""}${ru(Math.abs(value), digits)}`;

function age(seconds: number): string {
  if (seconds < 90) return `${seconds} с назад`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} мин назад`;
  if (seconds < 172_800) return `${Math.round(seconds / 3600)} ч назад`;
  return `${Math.round(seconds / 86_400)} дн назад`;
}

function stateLabel(card: SignalCard): string {
  const { state } = card;
  const opened = card.today !== null;
  if (state.kind === "enter") return opened ? `Вход сегодня: ${ACTION[state.direction]}` : `Сигнал: ${DIRECTION[state.direction]} на следующий день`;
  if (state.kind === "open") return `В сделке: ${DIRECTION[state.position.direction]}`;
  if (state.kind === "exit") return opened ? "Выход сегодня: закрыть" : "Сигнал: закрыть на следующий день";
  return "Сигнала нет";
}

/** Where the numbers come from and how fresh they are, as one chip and, when something is wrong, a banner. */
function sourceOf(view: SignalsView, mode: DashboardMode, day: (ms: number) => string): { chip: ReactNode; banner: ReactNode } {
  if (mode.kind === "past") {
    return { chip: <span className="chip plain">Состояние на {mode.date}</span>, banner: null };
  }
  if (mode.kind === "cloud") {
    const seconds = Math.max(0, Math.round((mode.now - mode.pushedAt) / 1000));
    const stale = seconds > SNAPSHOT_STALE_SECONDS;
    const terminalStale = view.source.kind === "terminal" && view.source.stale;
    return {
      chip: (
        <span className={`chip ${stale || terminalStale ? "stale" : "live"}`}>
          {stale ? `Компьютер не на связи: снимок ${age(seconds)}` : `Снимок с компьютера · ${age(seconds)}`}
          <Term k="snapshot" />
        </span>
      ),
      banner: stale ? (
        <div className="banner bad">
          Компьютер перестал присылать данные {age(seconds)}. Ниже — состояние на тот момент; чтобы оно обновлялось, на компьютере
          должны работать MetaTrader 5 и отправка снимка.
        </div>
      ) : terminalStale ? (
        <div className="banner bad">Компьютер на связи, но MetaTrader 5 на нём не обновляет данные: проверьте, что терминал открыт.</div>
      ) : view.source.kind === "files" ? (
        <div className="banner warn">На компьютере не запущен MetaTrader 5: снимок собран из старых файлов, а не из свежих свечей.</div>
      ) : null,
    };
  }
  const source = view.source;
  if (source.kind === "terminal") {
    return {
      chip: <span className={`chip ${source.stale ? "stale" : "live"}`}>{source.stale ? `MetaTrader молчит ${age(source.ageSeconds)}` : `MetaTrader · ${age(source.ageSeconds)}`}</span>,
      banner: source.stale ? (
        <div className="banner bad">
          Терминал перестал присылать данные: последний раз {age(source.ageSeconds)}. Откройте MetaTrader 5 и проверьте, что индикатор{" "}
          <code>Rsi2IndexSignal</code> стоит на графике. Ниже — состояние на тот момент.
        </div>
      ) : null,
    };
  }
  const stale = view.cards.filter((card) => card.problem === null && card.ageDays > STALE_AFTER_DAYS);
  return {
    chip: <span className="chip">Файлы из папки данных</span>,
    banner: (
      <>
        {stale.length > 0 && (
          <div className="banner bad">
            Данные устарели: последняя дневная свеча — {day(Math.max(...stale.map((card) => card.asOf ?? 0)))}. Поставьте индикатор в MetaTrader 5
            или выгрузите свежие дневные свечи в папку <code>{mode.dataDir}</code>.
          </div>
        )}
        <p className="note">
          Чтобы сигналы приходили сюда сами, поставьте в MetaTrader 5 индикатор <code>Rsi2IndexSignal</code> и держите терминал открытым.
          {source.feedProblem === null ? "" : ` ${source.feedProblem}`}
        </p>
      </>
    ),
  };
}

export function Dashboard(props: { view: SignalsView; stats: StrategyStats | null; zone: string; mode: DashboardMode; children?: ReactNode }) {
  const { view, stats, zone, mode } = props;
  const day = (ms: number): string => formatInZone(ms, zone, "dd.LL.yyyy");
  const count = (kind: string): number => view.cards.filter((card) => card.problem === null && card.state.kind === kind).length;
  const defaults: RiskDefaults = { deposit: view.accountSize, riskPct: view.riskPct, currency: view.currency };
  const { chip, banner } = sourceOf(view, mode, day);
  const live = mode.kind !== "past";
  const last = view.journal.find((trade) => trade.exitTime !== null) ?? view.journal[0];
  const enter = count("enter");
  const exit = count("exit");

  return (
    <>
      <div className="page-head">
        <h1>Сигналы</h1>
        {chip}
      </div>
      <p className="lead">
        Проверенное правило «откат по RSI(2) на индексах США»: что оно говорит сегодня. Сайт сделок не открывает, решение за вами.
      </p>
      {banner}

      <div className="tiles">
        <div className={`tile${enter > 0 ? " on" : ""}`}>
          <span className="tile-label">
            Вход сегодня <Term k="enter" />
          </span>
          <span className="tile-value">{enter}</span>
          <span className="tile-note">{enter > 0 ? `поставить ${ORDER_HOUR}` : "сигналов нет"}</span>
        </div>
        <div className="tile">
          <span className="tile-label">
            В сделке <Term k="held" />
          </span>
          <span className="tile-value">{count("open")}</span>
          <span className="tile-note">позиций правила</span>
        </div>
        <div className={`tile${exit > 0 ? " on" : ""}`}>
          <span className="tile-label">
            Выход сегодня <Term k="exit" />
          </span>
          <span className="tile-value">{exit}</span>
          <span className="tile-note">{exit > 0 ? `закрыть ${ORDER_HOUR}` : "закрывать нечего"}</span>
        </div>
        <div className="tile">
          <span className="tile-label">
            Последняя сделка <Term k="lastTrade" />
          </span>
          <span className={`tile-value ${last === undefined ? "" : last.r >= 0 ? "ok" : "bad"}`}>{last === undefined ? "—" : `${signedR(last.r)} R`}</span>
          <span className="tile-note">{last === undefined ? `за ${JOURNAL_DAYS} дней сделок не было` : `${last.title}, ${DIRECTION[last.direction]}`}</span>
        </div>
      </div>

      <RiskForm defaults={defaults} />

      <JournalSection journal={view.journal} from={view.journalFrom} zone={zone} past={mode.kind === "past"} />

      <h2 className="section-title">Индексы</h2>
      {mode.kind !== "past" && view.source.kind === "terminal" && view.cards.length === 0 && (
        <div className="banner bad">Терминал пока не передал ни одного индекса. Посмотрите таблицу индикатора на графике: там написано, чего у брокера не нашлось.</div>
      )}
      <div className="signal-grid">
        {view.cards.map((card) => (
          <SignalSection key={card.symbol} card={card} day={day} defaults={defaults} live={live} fromFiles={view.source.kind === "files"} />
        ))}
      </div>

      {stats !== null && <StatsSection stats={stats} zone={zone} />}

      {props.children}

      <details className="card">
        <summary>Как читать эту страницу</summary>
        <ul className="issues">
          <li>
            Покупка: день закрылся выше SMA({RSI2_REVERSION.trendSmaPeriod}), а RSI({RSI2_REVERSION.rsiPeriod}) ниже {RSI2_REVERSION.buyBelowRsi}.
            Продажа: ниже SMA({RSI2_REVERSION.trendSmaPeriod}) и RSI выше {RSI2_REVERSION.sellAboveRsi}. Вход — на следующий торговый день.
          </li>
          <li>
            Сделки ставятся утром, {ORDER_HOUR}: с этим часом правило проверено на истории и результата не теряет (ТЗ 17.49). Вечером, после
            открытия торгов в США, вход теряет больше половины перевеса (ТЗ 17.48).
          </li>
          <li>
            Стоп — {RSI2_REVERSION.atrMultiple} × ATR({RSI2_REVERSION.atrPeriod}) от фактической цены входа. Тейка у правила нет: выход — после дня,
            закрывшегося за SMA({RSI2_REVERSION.exitSmaPeriod}).
          </li>
          <li>
            Лот считается от стопа: при срабатывании стопа сделка теряет заданный процент депозита. Если даже минимальный лот рискует больше,
            сигнал пропускают.
          </li>
          <li>
            Карточки индексов считают по дневным свечам: вход по открытию дня, стоп по дневному диапазону. Поэтому цены в карточке — от
            открытия дня, а в журнале — в 9:00 по Ташкенту (ТЗ 17.20, 17.53).
          </li>
          <li>
            Данные для страницы индикатор пишет в папку <code>{FEED_FOLDER}</code> в общей папке файлов терминала.
          </li>
        </ul>
      </details>
    </>
  );
}

/** The rule's trades of the last days: what someone who was away has missed. */
function JournalSection(props: { journal: readonly JournalTrade[]; from: number; zone: string; past: boolean }) {
  const { journal, from, zone, past } = props;
  const day = (ms: number): string => formatInZone(ms, zone, "dd.LL");
  const tashkent = (ms: number): string => DateTime.fromMillis(ms, { zone: "Asia/Tashkent" }).toFormat("dd.LL HH:mm");
  const when = (trade: JournalTrade, time: number): string => (trade.method === "hour" ? tashkent(time) : `${day(time)}, открытие`);
  const byHour = [...new Set(journal.filter((trade) => trade.method === "hour").map((trade) => trade.title))];
  const byOpen = [...new Set(journal.filter((trade) => trade.method === "open").map((trade) => trade.title))];
  return (
    <>
      <h2 className="section-title">
        Сделки правила за {JOURNAL_DAYS} дней{past ? " до выбранной даты" : ""}
      </h2>
      <section className="card signal-journal">
        <p className="muted">С {day(from)}. Это сделки правила, а не вашего счёта: если вы в них не входили, закрывать нечего.</p>
        {journal.length === 0 ? (
          <p>Сигналов в эти дни не было.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Индекс</th>
                  <th>Сделка</th>
                  <th>
                    Сигнал <Term k="signalDay" />
                  </th>
                  <th>Вход</th>
                  <th>
                    Стоп <Term k="stop" />
                  </th>
                  <th>Выход</th>
                  <th>
                    Итог <Term k="r" />
                  </th>
                </tr>
              </thead>
              <tbody>
                {journal.map((trade) => {
                  const price = (value: number): string => value.toFixed(trade.digits);
                  return (
                    <tr key={`${trade.symbol}-${trade.entryTime}`}>
                      <td>{trade.title}</td>
                      <td>{DIRECTION[trade.direction]}</td>
                      <td className="num">{trade.signalDay === null ? "—" : day(trade.signalDay)}</td>
                      <td className="num">
                        {when(trade, trade.entryTime)} · {price(trade.entryPrice)}
                      </td>
                      <td className="num">{price(trade.stopLoss)}</td>
                      <td className="num">
                        {trade.exitTime === null || trade.exitPrice === null
                          ? "открыта"
                          : `${trade.exitReason === "stop" ? `${day(trade.exitTime)}, стоп` : when(trade, trade.exitTime)} · ${price(trade.exitPrice)}`}
                      </td>
                      <td className={`num ${trade.r >= 0 ? "ok" : "bad"}`}>{trade.exitTime === null ? `сейчас ${signedR(trade.r)}` : signedR(trade.r)} R</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {byHour.length > 0 && (
          <p className="note muted">
            {byHour.join(", ")}: тот же расчёт, что в проверке правила, по свечам из MetaTrader — вход и выход в 9:00 по Ташкенту, итог после
            издержек.
          </p>
        )}
        {byOpen.length > 0 && (
          <p className="note muted">{byOpen.join(", ")}: по дневным свечам — вход и выход по открытию дня, итог до издержек.</p>
        )}
      </section>
    </>
  );
}

/** Where RSI(2) stands between 0 and 100, with the two zones in which the rule acts. */
function RsiGauge({ value }: { value: number }) {
  const at = Math.min(100, Math.max(0, value));
  return (
    <div className="gauge" role="img" aria-label={`RSI(2) равен ${ru(value, 1)} из 100`}>
      <span className="gauge-zone buy" style={{ width: `${RSI2_REVERSION.buyBelowRsi}%` }} />
      <span className="gauge-zone sell" style={{ left: `${RSI2_REVERSION.sellAboveRsi}%`, width: `${100 - RSI2_REVERSION.sellAboveRsi}%` }} />
      <span className="gauge-mark" style={{ left: `${at}%` }} />
    </div>
  );
}

/** The last daily closes as a small line. */
function Sparkline({ values }: { values: readonly number[] }) {
  if (values.length < 2) return null;
  const width = 150, height = 40, pad = 3;
  const low = Math.min(...values);
  const span = Math.max(...values) - low || 1;
  const x = (index: number): number => pad + (index * (width - 2 * pad)) / (values.length - 1);
  const y = (value: number): number => height - pad - ((value - low) * (height - 2 * pad)) / span;
  const points = values.map((value, index) => `${x(index).toFixed(1)},${y(value).toFixed(1)}`).join(" ");
  const lastValue = values.at(-1) as number;
  return (
    <svg className="spark" viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label="Дневные закрытия за три месяца">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(values.length - 1)} cy={y(lastValue)} r="2.6" fill="currentColor" />
    </svg>
  );
}

function SignalSection(props: { card: SignalCard; day: (ms: number) => string; defaults: RiskDefaults; live: boolean; fromFiles: boolean }) {
  const { card, day, defaults, live, fromFiles } = props;
  const price = (value: number): string => value.toFixed(card.digits);
  const head = (
    <header className="signal-head">
      <div>
        <h3>
          {card.title} <span className="muted">{card.symbol}</span>
        </h3>
      </div>
      {card.problem === null && <span className={`signal-state signal-${card.state.kind}`}>{stateLabel(card)}</span>}
    </header>
  );
  if (card.problem !== null || card.indicators === null || card.asOf === null) {
    return (
      <section className="card signal-card">
        {head}
        <p className="bad">{card.problem ?? "Нет данных."}</p>
      </section>
    );
  }

  const { indicators: ind, state, sizing, today, plan } = card;
  const up = ind.close > ind.trendSma;
  const exitRule = (direction: "BUY" | "SELL"): string =>
    `тейка нет; закрыть утром после дня, который закроется ${direction === "BUY" ? "выше" : "ниже"} SMA(${RSI2_REVERSION.exitSmaPeriod}), сейчас она ${price(ind.exitSma)}`;
  const held = (position: DailyPosition): string =>
    `${DIRECTION[position.direction]} с ${day(position.entryTime)} по ${price(position.entryPrice)} (открытие дня); закрытий в сделке: ${position.days}`;
  const lot: ReactNode = sizing === null ? null : <LotAdvice rules={card.lotRules} stopDistance={sizing.stopDistance} defaults={defaults} />;

  // The hint for a trade: where to enter, where the stop is, which lot, when to leave.
  const steps: { name: string; term?: ReactNode; text: ReactNode }[] = [];
  if (state.kind === "enter" && sizing !== null) {
    const below = state.direction === "BUY" ? "ниже" : "выше";
    if (plan !== null) {
      steps.push({ name: "Вход", text: `${ACTION[state.direction]} по рынку сегодня, ${ORDER_HOUR}. Открытие дня ${price(plan.openPrice)}, сейчас ${price(plan.lastPrice)}.` });
      steps.push({
        name: "Стоп",
        term: <Term k="stop" />,
        text: `на ${price(sizing.stopDistance)} ${below} цены, по которой вы вошли; при входе по текущей цене это ${price(plan.stopAtLast)}.`,
      });
    } else {
      const around = state.direction === "BUY" ? ind.close - sizing.stopDistance : ind.close + sizing.stopDistance;
      steps.push({ name: "Вход", text: `${ACTION[state.direction]} по рынку в следующий торговый день, ${ORDER_HOUR}.` });
      steps.push({
        name: "Стоп",
        term: <Term k="stop" />,
        text: `на ${price(sizing.stopDistance)} ${below} цены входа; при входе около ${price(ind.close)} это ${price(around)}.`,
      });
    }
    steps.push({ name: "Лот", term: <Term k="lot" />, text: lot });
    steps.push({ name: "Выход", term: <Term k="take" />, text: `${exitRule(state.direction)}.` });
  } else if (state.kind === "open" && sizing !== null) {
    const below = state.position.direction === "BUY" ? "ниже" : "выше";
    steps.push({ name: "Позиция", text: `${held(state.position)}.` });
    steps.push({
      name: "Стоп",
      term: <Term k="stop" />,
      text: `на ${price(sizing.stopDistance)} ${below} вашей цены входа; от открытия дня входа это ${price(state.position.stopLoss)}.`,
    });
    steps.push({ name: "Лот", term: <Term k="lot" />, text: lot });
    steps.push({ name: "Выход", term: <Term k="take" />, text: `${exitRule(state.position.direction)}; закрытие ${price(ind.close)}.` });
  } else if (state.kind === "exit") {
    const when = today !== null ? `по рынку сегодня, ${ORDER_HOUR}` : `по рынку в следующий торговый день, ${ORDER_HOUR}`;
    const side = state.position.direction === "BUY" ? "выше" : "ниже";
    steps.push({ name: "Выход", text: `закрыть ${TO_CLOSE[state.position.direction]} ${when}: последний день закрылся ${side} SMA(${RSI2_REVERSION.exitSmaPeriod}).` });
    steps.push({ name: "Позиция", text: `${held(state.position)}; стоп ${price(state.position.stopLoss)}.` });
  }

  const next = card.nextDay;
  const nextText =
    next === null || today === null ? null
    : next.kind === "enter" && next.direction !== null ? `вход, ${DIRECTION[next.direction]}`
    : next.kind === "exit" ? "выход из позиции"
    : next.kind === "open" ? "позиция остаётся"
    : "сигнала нет";
  const wait = up
    ? `Рынок растёт: покупка будет, когда RSI опустится ниже ${RSI2_REVERSION.buyBelowRsi}.`
    : `Рынок падает: продажа будет, когда RSI поднимется выше ${RSI2_REVERSION.sellAboveRsi}.`;

  return (
    <section className={`card signal-card state-${state.kind}`}>
      {head}
      <div className="signal-top">
        <p className="muted">
          По свече за {day(card.asOf)}
          {live && card.unfinishedDayDropped ? "; сегодняшняя ещё идёт" : ""}
          {live && fromFiles && card.ageDays > STALE_AFTER_DAYS ? `, данным ${card.ageDays} дн` : ""}.{card.note === null ? "" : ` ${card.note}`}
        </p>
        <span className="spark-wrap">
          <Sparkline values={card.spark} />
        </span>
      </div>

      {steps.length > 0 && (
        <dl className="signal-plan">
          {steps.map((step) => (
            <div key={step.name}>
              <dt>
                {step.name} {step.term}
              </dt>
              <dd>{step.text}</dd>
            </div>
          ))}
        </dl>
      )}
      {card.stopTouchedToday && (
        <p className="bad">Сегодня цена дошла до стопа, посчитанного от открытия дня входа. Сработал ли ваш стоп, видно в терминале.</p>
      )}

      <div className="rsi-row">
        <span className="rsi-name">
          RSI({RSI2_REVERSION.rsiPeriod}) <Term k="rsi" />
        </span>
        <RsiGauge value={ind.rsi} />
        <span className="num rsi-value">{ru(ind.rsi, 1)}</span>
      </div>
      {state.kind === "flat" && <p className="muted">{wait}</p>}
      {live && nextText !== null && today !== null && (
        <p className="note">
          Если день закроется по {price(today.last)}, завтра: <strong>{nextText}</strong>. <Term k="nextDay" />
        </p>
      )}

      <dl className="facts">
        <div>
          <dt>Закрытие</dt>
          <dd className="num">{price(ind.close)}</dd>
        </div>
        <div>
          <dt>
            SMA({RSI2_REVERSION.trendSmaPeriod}) <Term k="trend" />
          </dt>
          <dd className="num">
            {price(ind.trendSma)} <span className="muted">{up ? "цена выше" : "цена ниже"}</span>
          </dd>
        </div>
        <div>
          <dt>
            SMA({RSI2_REVERSION.exitSmaPeriod}) <Term k="exitSma" />
          </dt>
          <dd className="num">{price(ind.exitSma)}</dd>
        </div>
        <div>
          <dt>
            ATR({RSI2_REVERSION.atrPeriod}) <Term k="atr" />
          </dt>
          <dd className="num">
            {price(ind.atr)} <span className="muted">стоп {price(RSI2_REVERSION.atrMultiple * ind.atr)}</span>
          </dd>
        </div>
      </dl>

      {card.recent.length > 0 && (
        <details>
          <summary>Последние сделки по правилу</summary>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Сделка</th>
                  <th>Вход</th>
                  <th>Выход</th>
                  <th>Как</th>
                  <th>R до издержек</th>
                </tr>
              </thead>
              <tbody>
                {card.recent.map((trade: DailyTrade) => (
                  <tr key={trade.entryTime}>
                    <td>{DIRECTION[trade.direction]}</td>
                    <td className="num">
                      {day(trade.entryTime)} · {price(trade.entryPrice)}
                    </td>
                    <td className="num">
                      {day(trade.exitTime)} · {price(trade.exitPrice)}
                    </td>
                    <td>{trade.exitReason === "stop" ? "стоп" : "правило"}</td>
                    <td className={`num ${trade.r >= 0 ? "ok" : "bad"}`}>{signedR(trade.r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}

/** How the rule did on the two check periods: tiles and the running sum of its trades. */
function StatsSection({ stats, zone }: { stats: StrategyStats; zone: string }) {
  const year = (ms: number): string => formatInZone(ms, zone, "yyyy");
  let before = 0;
  const points: CurvePoint[] = stats.curve.map((point) => {
    const r = point.sum - before;
    before = point.sum;
    return { time: point.time, sum: point.sum, r, date: formatInZone(point.time, zone, "dd.LL.yyyy") };
  });
  const years: { time: number; label: string }[] = [];
  for (let at = DateTime.fromMillis(stats.from, { zone }).startOf("year").plus({ years: 1 }); at.toMillis() < stats.to; at = at.plus({ years: 1 })) {
    years.push({ time: at.toMillis(), label: at.toFormat("yyyy") });
  }
  // The same numbers as a table, for those who read rows better than a line.
  const byYear = new Map<string, { trades: number; r: number; sum: number }>();
  for (const point of points) {
    const row = byYear.get(year(point.time)) ?? { trades: 0, r: 0, sum: 0 };
    byYear.set(year(point.time), { trades: row.trades + 1, r: row.r + point.r, sum: point.sum });
  }
  return (
    <>
      <h2 className="section-title">
        Правило на проверке, {year(stats.from)}–{year(stats.to)} <Term k="checked" />
      </h2>
      <div className="tiles">
        <div className="tile">
          <span className="tile-label">
            Сделок <Term k="perYear" />
          </span>
          <span className="tile-value">{stats.trades}</span>
          <span className="tile-note">около {ru(stats.tradesPerYear, 0)} в год</span>
        </div>
        <div className="tile">
          <span className="tile-label">
            Прибыльных <Term k="winRate" />
          </span>
          <span className="tile-value">{ru((100 * stats.wins) / stats.trades, 0)}%</span>
          <span className="tile-note">
            {stats.wins} из {stats.trades}
          </span>
        </div>
        <div className="tile">
          <span className="tile-label">
            Средний итог <Term k="meanR" />
          </span>
          <span className={`tile-value ${stats.meanR >= 0 ? "ok" : "bad"}`}>{signedR(stats.meanR)} R</span>
          <span className="tile-note">
            в плюс {signedR(stats.avgWinR)}, в минус {signedR(stats.avgLossR)}
          </span>
        </div>
        <div className="tile">
          <span className="tile-label">
            Сумма <Term k="sumR" />
          </span>
          <span className={`tile-value ${stats.sumR >= 0 ? "ok" : "bad"}`}>{signedR(stats.sumR, 1)} R</span>
          <span className="tile-note">после издержек</span>
        </div>
        <div className="tile">
          <span className="tile-label">
            Худшая просадка <Term k="drawdown" />
          </span>
          <span className="tile-value">{ru(stats.maxDrawdownR, 1)} R</span>
          <span className="tile-note">от прошлого максимума</span>
        </div>
      </div>
      <section className="card">
        <p className="muted curve-title">
          Сумма результатов по сделкам, в R <Term k="equity" />
        </p>
        <EquityCurve
          points={points}
          from={stats.from}
          to={stats.to}
          split={stats.holdoutFrom}
          years={years}
          summary={`Сумма результатов ${stats.trades} сделок: ${signedR(stats.sumR, 1)} R.`}
        />
        <details>
          <summary>Таблица по годам</summary>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Год</th>
                  <th>Сделок</th>
                  <th>Итог года, R</th>
                  <th>Сумма с начала, R</th>
                </tr>
              </thead>
              <tbody>
                {[...byYear].map(([label, row]) => (
                  <tr key={label}>
                    <td className="num">{label}</td>
                    <td className="num">{row.trades}</td>
                    <td className={`num ${row.r >= 0 ? "ok" : "bad"}`}>{signedR(row.r)}</td>
                    <td className="num">{signedR(row.sum)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
        <p className="note muted">
          Это проверка на истории с приказами в 9:00 по Ташкенту (<code>{stats.strategy}</code>), а не результат вашего счёта и не обещание
          прибыли.{" "}
          <Hint title="Почему только эти годы">
            Период до декабря 2021 года — тот, на котором правило искали. Его результат сюда не входит: честнее смотреть на данные, которых
            правило не видело.
          </Hint>
        </p>
      </section>
    </>
  );
}
