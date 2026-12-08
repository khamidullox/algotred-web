import Link from "next/link";
import { ConfigError, loadConfig, type Config } from "../../config";
import { money, pct, pf, r } from "../../report/format-report";
import type { ReactNode } from "react";
import { isCloud } from "../_lib/cloud";
import { readCloudReports } from "../_lib/cloud-store";
import { listReports, type ReportListItem } from "../_lib/reports-store";

// Runs are written by the CLI outside the app: read the directory on every request.
export const dynamic = "force-dynamic";

/** Online the server's clock is UTC: times are written for Tashkent, as on "Signals". */
const ONLINE_TIME_ZONE = "Asia/Tashkent";

export default async function ReportsPage() {
  if (isCloud()) {
    // Online (TZ 17.60): the reports the computer sent, without the trades.
    const sent = await readCloudReports();
    const when = sent === null ? null : new Date(sent.pushedAt).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short", timeZone: ONLINE_TIME_ZONE });
    return (
      <ReportsList
        items={sent?.items ?? []}
        lead={
          <>
            Прогоны, которые прислал компьютер, новые сверху.{" "}
            {when === null
              ? "Компьютер их ещё не присылал."
              : `Последний раз — ${when}; новые приходят, когда на компьютере появился прогон.`}{" "}
            Время — ташкентское. Сами прогоны делаются на компьютере; сделки на графике смотрятся там же.
          </>
        }
        empty="Прогонов на сайте пока нет."
        timeZone={ONLINE_TIME_ZONE}
      />
    );
  }
  let config: Config;
  try {
    config = loadConfig();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return (
      <>
        <h1>Отчёты</h1>
        <div className="card error">{error.message}</div>
      </>
    );
  }

  return (
    <ReportsList
      items={listReports(config)}
      lead={
        <>
          Прогоны из папки <code>{config.reportsDir}</code>, новые сверху. Каждый прогон запускается
          командой <code>npm run backtest</code>; сайт только показывает результат.
        </>
      }
      empty={
        <>
          Прогонов пока нет. Запустите, например:{" "}
          <code>npm run backtest -- --strategy TrendD1 --dataset dev</code>
        </>
      }
    />
  );
}

function ReportsList({
  items,
  lead,
  empty,
  timeZone,
}: {
  items: readonly ReportListItem[];
  lead: ReactNode;
  empty: ReactNode;
  /** Unset at home: the computer's own zone. */
  timeZone?: string;
}) {
  return (
    <>
      <h1>Отчёты</h1>
      <p className="lead">{lead}</p>

      <h2>Прогоны</h2>
      {items.length === 0 ? (
        <div className="card">{empty}</div>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Когда</th>
                <th>Стратегия</th>
                <th>Набор</th>
                <th>Сделок</th>
                <th>Прибыльных</th>
                <th>Средний R</th>
                <th>PF</th>
                <th>Просадка</th>
                <th>Итог, USD</th>
                <th>Вердикт</th>
              </tr>
            </thead>
            <tbody>
              {items.map(({ summary, report }) => (
                <tr key={summary.id}>
                  <td>
                    <Link href={`/reports/${summary.id}`}>
                      {new Date(summary.finishedAt).toLocaleString("ru-RU", {
                        dateStyle: "short",
                        timeStyle: "short",
                        timeZone,
                      })}
                    </Link>
                  </td>
                  <td>{summary.strategy}</td>
                  <td>{summary.dataset}</td>
                  <td>{summary.trades}</td>
                  {report === null ? (
                    <td colSpan={6} className="muted">
                      отчёта нет — прогон сделан до шага 6
                    </td>
                  ) : (
                    <>
                      <td>{pct(report.afterCosts.winRate)}</td>
                      <td>{r(report.afterCosts.meanR)}</td>
                      <td>{pf(report.afterCosts.profitFactor)}</td>
                      <td>{pct(report.afterCosts.maxDrawdownPct)}</td>
                      <td className={report.afterCosts.totalUsd >= 0 ? "ok" : "bad"}>
                        {money(report.afterCosts.totalUsd)}
                      </td>
                      <td>
                        <span className={`verdict verdict-${report.verdict.code.toLowerCase()}`}>
                          {report.verdict.code}
                        </span>
                        {!report.verdict.applies && <span className="muted"> справочно</span>}
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted">
        Прогоны на <code>dev</code> в git не хранятся; прогоны на <code>test</code> и{" "}
        <code>holdout</code> записаны и в <code>EXPERIMENTS.md</code>.
      </p>
    </>
  );
}
