import { CHART_ONLY_TIMEFRAMES, ConfigError, loadConfig, symbolNames, type AnyTimeframe, type Config } from "../../config";
import { symbolSpec } from "../../engine/symbols";
import { findExport } from "../_lib/big-series";
import { isCloud } from "../_lib/cloud";
import { CLOUD_MAX_BARS, CLOUD_TIMEFRAMES } from "../_lib/cloud-data";
import { readCloudCandles } from "../_lib/cloud-store";
import { listSeriesFiles } from "../_lib/data-store";
import { ChartWorkspace } from "./chart-workspace";
import "./chart.css";

/** Used only until the computer sends the config's numbers; without contracts no money is drawn anyway. */
const ONLINE_RISK_UNTIL_SENT = { deposit: 10000, riskPct: 0.5 };

// Files in the data directory change outside the app: read them on every request.
export const dynamic = "force-dynamic";

/** Online (TZ 17.60): the candles the computer sent, nothing else. */
async function OnlineChart() {
  const candles = await readCloudCandles();
  const timeframes: Record<string, AnyTimeframe[]> = {};
  for (const item of candles?.symbols ?? []) {
    const present = CLOUD_TIMEFRAMES.filter((timeframe) => (item.series[timeframe]?.length ?? 0) > 0);
    if (present.length > 0) timeframes[item.symbol] = present;
  }
  const symbols = Object.keys(timeframes);
  if (candles === null || symbols.length === 0) {
    return (
      <>
        <h1>График</h1>
        <p className="muted">
          Свечи ещё не присланы с компьютера. Их отправляет та же программа, что и сигналы, раз в час, когда в MetaTrader появились
          новые.
        </p>
      </>
    );
  }
  return (
    <ChartWorkspace
      symbols={symbols}
      timeframes={timeframes}
      brokerTimeZone={candles.zone}
      online={{ pushedAt: candles.pushedAt, maxBars: CLOUD_MAX_BARS }}
      contracts={Object.fromEntries(
        candles.symbols.flatMap((item) =>
          item.contractSize === undefined || item.usdSide === undefined ? [] : [[item.symbol, { contractSize: item.contractSize, usdSide: item.usdSide }]],
        ),
      )}
      riskDefaults={candles.account ?? ONLINE_RISK_UNTIL_SENT}
    />
  );
}

export default function ChartPage() {
  if (isCloud()) return <OnlineChart />;
  let config: Config;
  try {
    config = loadConfig();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return (
      <>
        <h1>График</h1>
        <div className="card error">{error.message}</div>
      </>
    );
  }
  const timeframes: Record<string, AnyTimeframe[]> = {};
  for (const file of listSeriesFiles(config)) {
    if (!file.present) continue;
    (timeframes[file.symbol] ??= []).push(file.timeframe);
  }
  // M1 and M5 are optional and only for the chart: exports with any MT5 name count.
  for (const symbol of symbolNames(config)) {
    for (const timeframe of CHART_ONLY_TIMEFRAMES) {
      if (findExport(config.dataDir, symbol, timeframe) !== null) (timeframes[symbol] ??= []).push(timeframe);
    }
  }
  const symbols = symbolNames(config).filter((symbol) => (timeframes[symbol] ?? []).length > 0);

  if (symbols.length === 0) {
    return (
      <>
        <h1>График</h1>
        <p className="muted">Нет ни одного файла с барами — загрузите их на странице «Данные».</p>
      </>
    );
  }
  const contracts = Object.fromEntries(
    symbols.map((symbol) => {
      const spec = symbolSpec(config, symbol);
      return [symbol, { contractSize: spec.contractSize, usdSide: spec.usdSide }];
    }),
  );
  return (
    <ChartWorkspace
      symbols={symbols}
      timeframes={timeframes}
      brokerTimeZone={config.brokerTimeZone}
      contracts={contracts}
      riskDefaults={{ deposit: config.initialCapitalUsd, riskPct: config.riskPerTradePct }}
    />
  );
}
