/**
 * Statistical helpers for notation comparison:
 * - Wilson 95% score confidence interval for binomial proportions.
 * - Exact two-sided McNemar's test for paired binary outcomes.
 */

const Z_95 = 1.959963984540054;

export type ProportionCI = {
  readonly k: number;
  readonly n: number;
  readonly rate: number;
  readonly lower: number;
  readonly upper: number;
};

/** Computes the Wilson score 95% confidence interval for `k` successes in `n` trials. */
export const wilsonCI = (k: number, n: number, z = Z_95): ProportionCI => {
  if (n <= 0) return { k: 0, n: 0, rate: 0, lower: 0, upper: 0 };
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / denom;
  return {
    k,
    n,
    rate: p,
    lower: Math.max(0, center - half),
    upper: Math.min(1, center + half),
  };
};

export const formatCI = (ci: ProportionCI): string => {
  if (ci.n === 0) return "0/0 (—)";
  const pct = (ci.rate * 100).toFixed(1);
  const lo = (ci.lower * 100).toFixed(1);
  const hi = (ci.upper * 100).toFixed(1);
  return `${ci.k}/${ci.n} (${pct}%, 95% CI ${lo}%–${hi}%)`;
};

export type McNemarResult = {
  /** Total paired observations. */
  readonly n: number;
  /** Both Loominate and Liquid positive. */
  readonly both: number;
  /** Loominate positive, Liquid negative (discordant b). */
  readonly loomOnly: number;
  /** Liquid positive, Loominate negative (discordant c). */
  readonly liquidOnly: number;
  /** Neither positive. */
  readonly neither: number;
  /** Paired difference in proportion: rate(Loominate) - rate(Liquid). */
  readonly diff: number;
  /** Exact two-sided binomial p-value on discordant pairs (b vs b+c, p=0.5). */
  readonly pValue: number;
  /** True when pValue < 0.05. */
  readonly significant: boolean;
};

/** Exact log-binomial probability log(C(n, k) * 0.5^n) using log-gamma via Stirling/exact sum. */
const logFactorial = (n: number): number => {
  let sum = 0;
  for (let i = 2; i <= n; i++) sum += Math.log(i);
  return sum;
};

const binomProbHalf = (n: number, k: number): number =>
  Math.exp(logFactorial(n) - logFactorial(k) - logFactorial(n - k) - n * Math.LN2);

/**
 * Exact two-sided McNemar's test for paired binary outcomes `(loom, liquid)`.
 * When `b + c == 0`, returns `pValue = 1`.
 */
export const mcnemarExact = (
  pairs: readonly { readonly loom: boolean; readonly liquid: boolean }[],
): McNemarResult => {
  let both = 0;
  let loomOnly = 0;
  let liquidOnly = 0;
  let neither = 0;
  for (const { loom, liquid } of pairs) {
    if (loom && liquid) both++;
    else if (loom) loomOnly++;
    else if (liquid) liquidOnly++;
    else neither++;
  }
  const n = pairs.length;
  const discordant = loomOnly + liquidOnly;
  let pValue = 1;
  if (discordant > 0) {
    const tail = Math.min(loomOnly, liquidOnly);
    let sum = 0;
    for (let i = 0; i <= tail; i++) sum += binomProbHalf(discordant, i);
    pValue = Math.min(1, 2 * sum);
  }
  return {
    n,
    both,
    loomOnly,
    liquidOnly,
    neither,
    diff: n === 0 ? 0 : (loomOnly - liquidOnly) / n,
    pValue,
    significant: pValue < 0.05,
  };
};

export const formatPValue = (p: number): string => (p < 0.0001 ? "< 0.0001" : p.toFixed(4));
