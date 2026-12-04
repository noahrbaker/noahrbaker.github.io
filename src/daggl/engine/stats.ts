/** Small, dependency-free numerical routines: seeded RNG, GLM fitting. */

/** sfc32 PRNG seeded through splitmix32: fast, good statistical quality, reproducible. */
export class Rng {
  private a: number; private b: number; private c: number; private d: number;
  private spare: number | null = null;
  constructor(seed: number) {
    let s = seed >>> 0;
    const sm = () => {
      s = (s + 0x9e3779b9) | 0;
      let z = s;
      z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
      z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
      return (z ^ (z >>> 16)) >>> 0;
    };
    this.a = sm(); this.b = sm(); this.c = sm(); this.d = sm();
    for (let i = 0; i < 12; i++) this.uniform();
  }
  uniform(): number {
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return (t >>> 0) / 4294967296;
  }
  normal(): number {
    if (this.spare !== null) { const s = this.spare; this.spare = null; return s; }
    let u = 0;
    while (u === 0) u = this.uniform();
    const v = this.uniform();
    const r = Math.sqrt(-2 * Math.log(u));
    this.spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  }
}

export const expit = (x: number) => 1 / (1 + Math.exp(-x));
export const logit = (p: number) => Math.log(p / (1 - p));

/** Solve symmetric positive-definite A x = b via Cholesky. Returns null if not PD. */
function cholesky(A: number[][]): number[][] | null {
  const p = A.length;
  const L = Array.from({ length: p }, () => new Array(p).fill(0));
  for (let i = 0; i < p; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i][j];
      for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
      if (i === j) {
        if (s <= 1e-12) return null;
        L[i][i] = Math.sqrt(s);
      } else L[i][j] = s / L[j][j];
    }
  }
  return L;
}
function cholSolve(L: number[][], b: number[]): number[] {
  const p = L.length;
  const z = new Array(p).fill(0);
  for (let i = 0; i < p; i++) {
    let s = b[i];
    for (let k = 0; k < i; k++) s -= L[i][k] * z[k];
    z[i] = s / L[i][i];
  }
  const x = new Array(p).fill(0);
  for (let i = p - 1; i >= 0; i--) {
    let s = z[i];
    for (let k = i + 1; k < p; k++) s -= L[k][i] * x[k];
    x[i] = s / L[i][i];
  }
  return x;
}
function diagInverse(L: number[][]): number[] {
  const p = L.length;
  return Array.from({ length: p }, (_, j) => {
    const e = new Array(p).fill(0);
    e[j] = 1;
    return cholSolve(L, e)[j];
  });
}

export interface Fit {
  coef: number[];
  se: number[];
  ok: boolean;
  /** Logistic only: the iterations converged (ok also requires every |coefficient| < 25). */
  converged?: boolean;
}

/** Design matrix stored by column; first column should be the intercept. */
export type Design = Float64Array[];

export function linpred(X: Design, coef: number[], i: number): number {
  let s = 0;
  for (let j = 0; j < X.length; j++) s += X[j][i] * coef[j];
  return s;
}

function crossprod(X: Design, w: Float64Array | null, n: number) {
  const p = X.length;
  const XtWX = Array.from({ length: p }, () => new Array(p).fill(0));
  for (let j = 0; j < p; j++) {
    for (let k = 0; k <= j; k++) {
      let s = 0;
      const xj = X[j]; const xk = X[k];
      if (w) for (let i = 0; i < n; i++) s += xj[i] * xk[i] * w[i];
      else for (let i = 0; i < n; i++) s += xj[i] * xk[i];
      XtWX[j][k] = s; XtWX[k][j] = s;
    }
  }
  return XtWX;
}

/** Logistic regression by iteratively reweighted least squares (Fisher scoring), with optional case weights. */
export function logistic(X: Design, y: Float64Array, maxIter = 30, tol = 1e-8, start?: number[], caseW?: Float64Array): Fit {
  const n = y.length;
  const p = X.length;
  let coef = start ? [...start] : new Array(p).fill(0);
  const w = new Float64Array(n);
  const z = new Float64Array(n);
  let L: number[][] | null = null;
  for (let iter = 0; iter < maxIter; iter++) {
    for (let i = 0; i < n; i++) {
      const eta = linpred(X, coef, i);
      const mu = expit(eta);
      const v = Math.max(mu * (1 - mu), 1e-10);
      w[i] = caseW ? v * caseW[i] : v;
      z[i] = eta + (y[i] - mu) / v;
    }
    L = cholesky(crossprod(X, w, n));
    if (!L) return { coef: coef.map(() => NaN), se: coef.map(() => NaN), ok: false };
    const rhs = X.map((xj) => { let s = 0; for (let i = 0; i < n; i++) s += xj[i] * w[i] * z[i]; return s; });
    const next = cholSolve(L, rhs);
    const delta = Math.max(...next.map((b, j) => Math.abs(b - coef[j])));
    coef = next;
    if (delta < tol) {
      const ok = coef.every((b) => Number.isFinite(b) && Math.abs(b) < 25);
      return { coef, se: diagInverse(L).map(Math.sqrt), ok, converged: true };
    }
  }
  return { coef, se: coef.map(() => NaN), ok: false };
}

/** Ordinary least squares with model-based standard errors. */
export function ols(X: Design, y: Float64Array): Fit {
  const n = y.length;
  const p = X.length;
  const L = cholesky(crossprod(X, null, n));
  if (!L || n <= p) return { coef: new Array(p).fill(NaN), se: new Array(p).fill(NaN), ok: false };
  const rhs = X.map((xj) => { let s = 0; for (let i = 0; i < n; i++) s += xj[i] * y[i]; return s; });
  const coef = cholSolve(L, rhs);
  let rss = 0;
  for (let i = 0; i < n; i++) { const r = y[i] - linpred(X, coef, i); rss += r * r; }
  const s2 = rss / (n - p);
  return { coef, se: diagInverse(L).map((d) => Math.sqrt(d * s2)), ok: true };
}

export function mean(a: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s / a.length;
}
export function sd(a: ArrayLike<number>): number {
  const m = mean(a);
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - m) ** 2;
  return Math.sqrt(s / (a.length - 1));
}
export function quantile(sorted: ArrayLike<number>, q: number): number {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
