import { ConfigError, loadConfig } from "../../../config";
import { eventsBetween, IMPORTANCE_RANK, symbolCurrencies, type NewsImportance } from "../../../data/calendar";
import type { NewsItem, NewsResponse } from "../../_lib/api-types";
import { isCloud } from "../../_lib/cloud";
import { readCloudCandles } from "../../_lib/cloud-store";
import { getChartCalendar } from "../../_lib/data-store";

export const dynamic = "force-dynamic";

const MAX_ITEMS = 3000;

/**
 * Online (TZ 17.61): the news the computer sent with the candles, already cut
 * to important and medium releases with an exact time after the hidden set.
 */
async function onlineNews(symbol: string, from: number, to: number, importance: NewsImportance): Promise<NewsResponse> {
  const candles = await readCloudCandles();
  if (candles?.news === undefined) {
    return { items: [], problem: "компьютер ещё не присылал новости" };
  }
  const currencies = symbolCurrencies(symbol);
  const minRank = IMPORTANCE_RANK[importance];
  const items: NewsItem[] = candles.news
    .filter((item) => item.time >= from && item.time < to && currencies.includes(item.currency) && IMPORTANCE_RANK[item.importance] >= minRank)
    .slice(0, MAX_ITEMS);
  return { items, problem: null };
}

/**
 * Calendar releases with an exact time that move an instrument:
 * `?symbol=EURUSD&from=<UTC s>&to=<UTC s>&importance=HIGH|MODERATE`.
 * At home the project's calendar joined with the fresh news of the MT5
 * indicator (TZ 17.61).
 */
export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const symbol = params.get("symbol") ?? "";
  const from = Number(params.get("from"));
  const to = Number(params.get("to"));
  const importance = (params.get("importance") ?? "HIGH") as NewsImportance;
  if (!Number.isFinite(from) || !Number.isFinite(to) || !["HIGH", "MODERATE"].includes(importance)) {
    return Response.json({ error: "Нужны from, to (секунды UTC) и importance HIGH или MODERATE." }, { status: 400 });
  }
  if (isCloud()) return Response.json(await onlineNews(symbol, from, to + 1, importance));
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) return Response.json({ error: error.message }, { status: 500 });
    throw error;
  }
  const calendar = getChartCalendar(config);
  const body: NewsResponse = {
    problem: calendar.file === null && calendar.events.length === 0 ? "календарь не задан в конфиге" : (calendar.problem ?? null),
    items: eventsBetween(calendar.events, from * 1000, to * 1000 + 1, {
      currencies: symbolCurrencies(symbol),
      minImportance: importance,
    })
      .slice(0, MAX_ITEMS)
      .map((event) => ({
        time: event.time / 1000,
        currency: event.currency,
        code: event.code,
        name: event.name,
        importance: event.importance,
        unit: event.unit,
        multiplier: event.multiplier,
        actual: event.actual,
        forecast: event.forecast,
        previous: event.previous,
      })),
  };
  return Response.json(body);
}
