/** Waggle versions are CalVer (YYYY.M.D), so a version is also a date. */

function parts(version: string): number[] {
  return version.split('.').map(Number);
}

/** Negative when `a` is older than `b`. Lexical comparison is wrong here:
 *  "2026.10.1" sorts before "2026.8.15" as a string. */
export function compareCalver(a: string, b: string): number {
  const [ay, am, ad] = parts(a);
  const [by, bm, bd] = parts(b);
  return ay - by || am - bm || ad - bd;
}

export function calverToDate(version: string): Date {
  const [y, m, d] = parts(version);
  return new Date(y, m - 1, d);
}
