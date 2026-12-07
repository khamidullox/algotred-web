import { DateTime } from "luxon";
import Link from "next/link";
import { ConfigError, loadConfig, type Config } from "../../config";
import { defaultFeedDir } from "../../signals/terminal-feed";
import { Term } from "../_components/term";
import { isCloud } from "../_lib/cloud";
import { defaultLiveDir } from "../_lib/live-series";
import { loadSignals } from "../_lib/signals-store";
import { parseSnapshot } from "../_lib/snapshot";
import { readSnapshotText } from "../_lib/snapshot-store";
import { loadStrategyStats } from "../_lib/strategy-stats";
import { Dashboard } from "./dashboard";
import { AutoRefresh } from "./risk-controls";
import "./signals.css";

// The daily files and the snapshot change outside the app: read them on every request.
export const dynamic = "force-dynamic";

/** How often the page asks for fresh data at home; the indicator rewrites its files every 30 seconds. */
const REFRESH_SECONDS = 30;
/** Online: the computer sends a snapshot when the signals change and once in half an hour; every read of it is counted. */
const CLOUD_REFRESH_SECONDS = 300;

export default async function SignalsPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (isCloud()) return <CloudSignals />;

  // `/signals?asOf=2026-03-12` shows what the strategy said after that day closed.
  const { asOf } = await props.searchParams;
  let config: Config;
  try {
    config = loadConfig();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return (
      <>
        <h1>Сигналы</h1>
        <div className="card error">{error.message}</div>
      </>
    );
  }

  const zone = config.brokerTimeZone;
  const wanted = typeof asOf === "string" ? DateTime.fromISO(asOf, { zone }) : null;
  const past = wanted !== null && wanted.isValid ? wanted.startOf("day") : null;
  // A past date is answered from the files of the data folder: the end of the chosen
  // server day stands in for "now", later bars are not looked at.
  const view =
    past === null
      ? loadSignals(config, Date.now(), defaultFeedDir(), defaultLiveDir())
      : loadSignals(config, past.plus({ days: 1 }).toMillis());

  return (
    <>
      {past === null && <AutoRefresh seconds={REFRESH_SECONDS} />}
      <Dashboard
        view={view}
        stats={loadStrategyStats(config)}
        zone={zone}
        mode={past === null ? { kind: "live", dataDir: config.dataDir } : { kind: "past", date: past.toFormat("dd.LL.yyyy"), dataDir: config.dataDir }}
      >
        <h2 className="section-title">Другой день</h2>
        <section className="card">
          <form className="toolbar" method="get">
            <label>
              Состояние на дату
              <input type="date" name="asOf" defaultValue={past === null ? "" : past.toFormat("yyyy-LL-dd")} />
            </label>
            <button className="button small" type="submit">
              Показать
            </button>
            {past !== null && (
              <Link className="button small secondary" href="/signals">
                К последним данным
              </Link>
            )}
          </form>
          <p className="note muted">
            {past === null
              ? "Показывает, что правило говорило после закрытия выбранного дня, по файлам из папки данных."
              : `Показано состояние после закрытия дня ${past.toFormat("dd.LL.yyyy")} по файлам из папки ${config.dataDir}. Более поздние свечи не учитываются.`}
          </p>
        </section>
      </Dashboard>
    </>
  );
}

/** The online site: draws the last snapshot the computer has sent. */
async function CloudSignals() {
  let text: string | null = null;
  let broken = false;
  try {
    text = await readSnapshotText();
  } catch {
    broken = true;
  }
  const snapshot = text === null ? null : parseSnapshot(text);
  if (snapshot === null) {
    return (
      <>
        <AutoRefresh seconds={CLOUD_REFRESH_SECONDS} />
        <div className="page-head">
          <h1>Сигналы</h1>
          <span className="chip stale">
            Снимка пока нет <Term k="snapshot" />
          </span>
        </div>
        <div className={`banner ${broken ? "bad" : "warn"}`}>
          {broken
            ? "Хранилище снимков не отвечает или не подключено к сайту. Сигналы появятся, когда оно заработает."
            : text === null
              ? "Компьютер ещё не прислал ни одного снимка. На компьютере должны работать MetaTrader 5 с индикатором и отправка снимка: команда npm run cloud:push в папке проекта."
              : "Последний снимок не читается: его прислала другая версия программы. Обновите проект на компьютере и запустите отправку снова."}
        </div>
      </>
    );
  }
  return (
    <>
      <AutoRefresh seconds={CLOUD_REFRESH_SECONDS} />
      <Dashboard view={snapshot.view} stats={snapshot.stats} zone={snapshot.zone} mode={{ kind: "cloud", pushedAt: snapshot.pushedAt, now: Date.now() }} />
    </>
  );
}
