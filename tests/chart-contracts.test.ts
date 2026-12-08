import { describe, expect, it } from "vitest";
import { parseConfig, type Config } from "../src/config";
import { chartMoney } from "../src/app/_lib/chart-contracts";
import type { FeedRead, TerminalFeed } from "../src/signals/terminal-feed";

const index = { digits: 2, contractSize: 10, usdSide: "quote", swapLongPips: 0, swapShortPips: 0, timeZoneCheck: false } as const;
const config: Config = parseConfig({
  brokerTimeZone: "Europe/Athens",
  dataDir: "data",
  reportsDir: "reports",
  initialCapitalUsd: 10_000,
  riskPerTradePct: 0.5,
  costs: { minSpreadPoints: 0, commissionPerLotRoundTrip: 0, slippagePips: 0 },
  symbols: {
    EURUSD: { digits: 5, contractSize: 100_000, usdSide: "quote", swapLongPips: 0, swapShortPips: 0 },
    USDJPY: { digits: 3, contractSize: 100_000, usdSide: "base", swapLongPips: 0, swapShortPips: 0 },
    US500: index,
    US2000: index,
  },
  usdExposureLimit: false,
});

const terminal = (over: Partial<TerminalFeed> = {}): FeedRead => ({
  kind: "ok",
  feed: {
    dir: "feed",
    server: "MetaQuotes-Demo",
    serverTime: "2026.12.08 14:20:17",
    currency: "USD",
    balance: 100_000,
    ageSeconds: 5,
    stale: false,
    symbols: [
      { symbol: "US500", title: "S&P 500", file: "US500_D1.csv", digits: 2, tickSize: 0.01, tickValue: 0.01, lotMin: 0.1, lotStep: 0.1, lotMax: 250, dayOpen: true },
      { symbol: "US2000", title: "Russell 2000", file: "US2000_D1.csv", digits: 2, tickSize: 0.01, tickValue: 0, lotMin: 1, lotStep: 1, lotMax: 250, dayOpen: true },
    ],
    ...over,
  },
});

describe("chartMoney (TZ 17.63)", () => {
  it("takes the config with 0.01 lots when there is no terminal", () => {
    const money = chartMoney(config, { kind: "absent" });
    expect(money.account).toEqual({ deposit: 10_000, riskPct: 0.5 });
    expect(money.contracts.USDJPY).toEqual({ contractSize: 100_000, usdSide: "base", lotStep: 0.01, lotMin: 0.01, lotMax: 0, source: "конфиг проекта" });
    expect(money.contracts.US500?.contractSize).toBe(10);
  });

  it("takes the broker's contract and lots where the terminal gives them, as the Signals page does", () => {
    const money = chartMoney(config, terminal());
    expect(money.contracts.US500).toEqual({ contractSize: 1, usdSide: "quote", lotStep: 0.1, lotMin: 0.1, lotMax: 250, source: "терминал MetaQuotes-Demo" });
    // No tick value from the broker: the config stays.
    expect(money.contracts.US2000?.source).toBe("конфиг проекта");
    expect(money.contracts.EURUSD?.source).toBe("конфиг проекта");
    expect(money.account.deposit).toBe(100_000);
  });

  it("counts no money when the terminal's account is not in USD", () => {
    const money = chartMoney(config, terminal({ currency: "EUR" }));
    expect(money.contracts).toEqual({});
    expect(money.problem).toContain("EUR");
  });
});
