/**
 * True when the site runs online (on Vercel), where there are no files of the
 * computer: no candles, no terminal, no reports. ALGOTRED_CLOUD=1 turns the
 * same mode on at home, to try it.
 */
export function isCloud(): boolean {
  return process.env.VERCEL === "1" || process.env.ALGOTRED_CLOUD === "1";
}
