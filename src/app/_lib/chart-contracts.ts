// What the chart's long and short positions count money with (TZ 17.63): the
// contract and lot rules of every instrument and the account. Server-side and
// home-side only: it reads the MT5 indicator's feed.
//
// Where the indicator passes an instrument's contract (the indices), the
// broker's facts are used, as the "Signals" page uses them: on MetaQuotes-Demo
// one lot of US500 is 1 USD a point with 0.1 lots, while the project's config
// keeps FundedNext's 10 USD a point for the backtests. Every other instrument
// takes the config with 0.01 lots. The deposit is the terminal's balance when it
// is connected, else the config's, again as on the "Signals" page.
import { symbolNames, type Config } from "../../config";
import { symbolSpec } from "../../engine/symbols";
import type { FeedRead } from "../../signals/terminal-feed";
import { POSITION_LOT_STEP, type Contract, type RiskAccount } from "./chart-drawings";

export interface ChartMoney {
  /** Empty when the money cannot be counted in USD: the terminal's account is in another currency. */
  readonly contracts: Readonly<Record<string, Contract>>;
  readonly account: RiskAccount;
  /** Why there are no contracts; null when there are. */
  readonly problem: string | null;
}

export function chartMoney(config: Config, feed: FeedRead): ChartMoney {
  const terminal = feed.kind === "ok" ? feed.feed : null;
  const account = { deposit: terminal !== null && terminal.balance > 0 ? terminal.balance : config.initialCapitalUsd, riskPct: config.riskPerTradePct };
  if (terminal !== null && terminal.currency !== "USD") {
    return { contracts: {}, account, problem: `счёт терминала в ${terminal.currency}, а деньги позиции считаются в USD` };
  }
  const contracts: Record<string, Contract> = {};
  for (const symbol of symbolNames(config)) {
    const own = terminal?.symbols.find((item) => item.symbol === symbol);
    if (terminal !== null && own !== undefined && own.tickValue > 0 && own.lotStep > 0 && own.lotMin > 0) {
      contracts[symbol] = {
        contractSize: own.tickValue / own.tickSize,
        usdSide: "quote",
        lotStep: own.lotStep,
        lotMin: own.lotMin,
        lotMax: own.lotMax,
        source: `терминал ${terminal.server}`.slice(0, 80),
      };
      continue;
    }
    const spec = symbolSpec(config, symbol);
    contracts[symbol] = {
      contractSize: spec.contractSize,
      usdSide: spec.usdSide,
      lotStep: POSITION_LOT_STEP,
      lotMin: POSITION_LOT_STEP,
      lotMax: 0,
      source: "конфиг проекта",
    };
  }
  return { contracts, account, problem: null };
}
