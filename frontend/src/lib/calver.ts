/** Waggle versions are CalVer: YYYY.M.D, and YYYY.M.D.N for a later release
 *  on the same day. A version is also a date. */

function parts(version: string): number[] {
  return version.split('.').map(Number);
}

/** Negative when `a` is older than `b`. Lexical comparison is wrong here:
 *  "2026.10.1" sorts before "2026.8.15" as a string. */
export function compareCalver(a: string, b: string): number {
  const [ay, am, ad, an = 0] = parts(a);
  const [by, bm, bd, bn = 0] = parts(b);
  return ay - by || am - bm || ad - bd || an - bn;
}

export function calverToDate(version: string): Date {
  const [y, m, d] = parts(version);
  return new Date(y, m - 1, d);
}
