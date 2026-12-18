/**
 * Deterministic seeding for the synthetic-tenant generator (spec: r64_capacity_economics_model.md section 3.3 item 1).
 * Master seed string `ft-synth-v1`; every entity draws from its own stream seeded by SHA-256(master|class|entity|index), so changing one volume never
 * reorders another entity's data. PRNG: mulberry32. No Math.random anywhere in the harness.
 */
import { createHash } from 'node:crypto';

export const MASTER_SEED = 'ft-synth-v1';

export function sha256Hex(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

/** First 4 bytes of SHA-256(parts joined by '|') as an unsigned 32-bit seed. */
export function seedFor(...parts: Array<string | number>): number {
  return createHash('sha256').update(parts.join('|'), 'utf8').digest().readUInt32BE(0);
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Rng {
  private readonly f: () => number;
  constructor(seed: number) { this.f = mulberry32(seed); }
  next(): number { return this.f(); }
  /** Integer in [0, n). */
  int(n: number): number { return Math.floor(this.f() * n); }
  chance(p: number): boolean { return this.f() < p; }
  pick<T>(xs: readonly T[]): T { return xs[this.int(xs.length)]; }
  /** Index in [0, n) with a Zipf(s) distribution (index 0 most likely); the CDF is cached per (n, s). */
  zipf(n: number, s = 1.1): number {
    const cdf = zipfCdf(n, s);
    const u = this.f() * cdf[n - 1];
    let lo = 0, hi = n - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cdf[mid] >= u) hi = mid; else lo = mid + 1; }
    return lo;
  }
}

const CDF_CACHE = new Map<string, Float64Array>();
function zipfCdf(n: number, s: number): Float64Array {
  const k = `${n}|${s}`;
  let c = CDF_CACHE.get(k);
  if (!c) {
    c = new Float64Array(n);
    let acc = 0;
    for (let i = 1; i <= n; i++) { acc += 1 / Math.pow(i, s); c[i - 1] = acc; }
    CDF_CACHE.set(k, c);
  }
  return c;
}

export const rngFor = (...parts: Array<string | number>): Rng => new Rng(seedFor(...parts));
