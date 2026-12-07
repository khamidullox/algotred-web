"use client";

// What stands under the chart: the trades of the chosen run with the strategy's
// rules, or, when no run is chosen, how the project's strategies use levels.
import type { ChartTrade, RunResponse, RunSummary } from "../_lib/api-types";
import { GUIDES, type StrategyGuide } from "./strategy-guide";

const EXIT_LABELS: Record<ChartTrade["exitReason"], string> = {
  stop: "стоп",
  take: "тейк",
  strategy: "правило",
  "end-of-data": "конец данных",
  breakeven: "безубыток",
};

function formatInZone(seconds: number, zone: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: zone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(seconds * 1000));
}

export function RunPanel({
  run,
  guide,
  trades,
  symbol,
  digits,
  brokerTimeZone,
  onFocus,
}: {
  run: RunResponse;
  guide: StrategyGuide | undefined;
  trades: readonly ChartTrade[];
  symbol: string;
  digits: number;
  brokerTimeZone: string;
  onFocus: (time: number) => void;
}) {
  return (
    <section className="run-panel">
      <h2>
        {guide?.title ?? run.summary.strategy} <span className="muted">({run.summary.strategy}, набор {run.summary.dataset})</span>
      </h2>
      {guide !== undefined && (
        <div className="card guide-card">
          <p>{guide.idea}</p>
          <ol>
            {guide.rules.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ol>
          <p className="muted">{guide.result}</p>
        </div>
      )}
      <h3>
        Сделки по {symbol}: {trades.length}
      </h3>
      {trades.length === 0 ? (
        <p className="muted">По этому инструменту сделок в прогоне нет — выберите другой справа.</p>
      ) : (
        <div className="card table-wrap trades-wrap">
          <table className="trades">
            <thead>
              <tr>
                <th>№</th>
                <th>Напр.</th>
                <th>Вход (сервер)</th>
                <th>Цена входа</th>
                <th>Стоп</th>
                <th>Тейк</th>
                <th>Выход (сервер)</th>
                <th>Цена выхода</th>
                <th>Как</th>
                <th>R</th>
                <th>Почему вошла</th>
                <th>Показать</th>
              </tr>
            </thead>
            <tbody>
              {trades.map((trade) => (
                <tr key={trade.n}>
                  <td>{trade.n}</td>
                  <td>{trade.direction}</td>
                  <td>{formatInZone(trade.entryTime, brokerTimeZone)}</td>
                  <td>{trade.entryPrice.toFixed(digits)}</td>
                  <td>{trade.stopLoss.toFixed(digits)}</td>
                  <td>{trade.takeProfit === null ? "—" : trade.takeProfit.toFixed(digits)}</td>
                  <td>{formatInZone(trade.exitTime, brokerTimeZone)}</td>
                  <td>{trade.exitPrice.toFixed(digits)}</td>
                  <td>{EXIT_LABELS[trade.exitReason]}</td>
                  <td className={trade.netPnlUsd >= 0 ? "ok" : "bad"}>
                    {trade.rMultiple >= 0 ? "+" : ""}
                    {trade.rMultiple.toFixed(2)}
                  </td>
                  <td className="reason-cell">{trade.reason}</td>
                  <td className="nowrap">
                    <button type="button" className="button secondary small" onClick={() => onFocus(trade.entryTime)}>
                      Вход
                    </button>{" "}
                    <button type="button" className="button secondary small" onClick={() => onFocus(trade.exitTime)}>
                      Выход
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function LevelsGuide({ runs, onShow }: { runs: readonly RunSummary[]; onShow: (guide: StrategyGuide) => void }) {
  const levelGuides = GUIDES.filter((guide) => guide.levels);
  return (
    <section className="run-panel">
      <h2>Как наши стратегии работают от уровней</h2>
      <dl className="concepts card">
        <dt>Уровень поддержки и сопротивления</dt>
        <dd>
          Цена, от которой рынок уже разворачивался. У нас два вида: экстремум 20 свечей (самый высокий максимум и самый низкий
          минимум за 20 предыдущих свечей — в меню «Индикаторы» это «Экстремум N свечей») и разворот ±10 (свеча, чей максимум выше 10
          свечей слева и справа, — там же «Развороты ±N свечей»). Над ценой — сопротивление, под ценой — поддержка.
        </dd>
        <dt>Пробой</dt>
        <dd>Свеча закрылась за уровнем, а не просто проколола его тенью. У нас — дальше чем на 0,1 ATR.</dd>
        <dt>Откат (ретест)</dt>
        <dd>
          После пробоя цена возвращается к уровню, касается его и закрывается по сторону пробоя: бывшее сопротивление стало поддержкой.
          На откате входят стратегии «пробой с откатом».
        </dd>
        <dt>Ложный пробой</dt>
        <dd>После пробоя свеча быстро закрылась обратно за уровень. На этом входит FailedBreakoutV1 — в обратную сторону.</dd>
        <dt>ATR</dt>
        <dd>Средний размер свечи за 14 свечей; его значение стоит в верхней строке графика, рядом с ценами свечи.</dd>
      </dl>
      <p className="muted">
        Ни одна из этих стратегий не прошла проверку: на истории 2015–2021 годов ни пробой, ни откат, ни ложный пробой не дали
        преимущества после издержек. График нужен, чтобы понять, как они входили, а не чтобы подобрать правила «на глаз».
      </p>
      <div className="guide-grid">
        {levelGuides.map((guide) => {
          const has = runs.some((item) => item.strategy === guide.name);
          return (
            <article key={guide.name} className="card guide-card">
              <h3>{guide.title}</h3>
              <p className="muted small-text">{guide.name}</p>
              <p>{guide.idea}</p>
              <p className="small-text">{guide.result}</p>
              <button type="button" className="button small" disabled={!has || guide.name === "RectangleV1"} onClick={() => onShow(guide)}>
                Показать на графике
              </button>
            </article>
          );
        })}
      </div>
    </section>
  );
}
