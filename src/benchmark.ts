import { solveProblem } from './solver';
import { satToDimacs, tspToText } from './problems';
import { seedFromString, XorShift64 } from './math';
import type { BenchmarkPoint, BenchmarkSeries, ProblemKind, Profile, SATInstance } from './types';

function makePlanted3Sat(vars: number, seed: string): SATInstance {
  const rng = new XorShift64(seedFromString(seed));
  const planted = Array.from({ length: vars + 1 }, (_, i) => i === 0 ? false : (rng.nextU64() & 1n) === 1n);
  const clauses: number[][] = [];
  const count = Math.max(4, Math.round(vars * 4.2));
  for (let c = 0; c < count; c++) {
    const used = new Set<number>();
    const clause: number[] = [];
    while (clause.length < 3) {
      const v = Number(rng.nextU64() % BigInt(vars)) + 1;
      if (used.has(v)) continue;
      used.add(v);
      clause.push(((rng.nextU64() & 1n) === 1n ? 1 : -1) * v);
    }
    if (!clause.some(lit => (lit > 0) === planted[Math.abs(lit)])) {
      const idx = Number(rng.nextU64() % 3n);
      clause[idx] = planted[Math.abs(clause[idx])] ? Math.abs(clause[idx]) : -Math.abs(clause[idx]);
    }
    clauses.push(clause);
  }
  return { variables: vars, clauses };
}

function makePhaseTransition3Sat(vars: number, seed: string): SATInstance {
  const rng = new XorShift64(seedFromString(seed));
  const clauses: number[][] = [];
  const count = Math.max(4, Math.round(vars * 4.26));
  for (let c = 0; c < count; c++) {
    const used = new Set<number>();
    const clause: number[] = [];
    while (clause.length < 3) {
      const v = Number(rng.nextU64() % BigInt(vars)) + 1;
      if (used.has(v)) continue;
      used.add(v);
      clause.push(((rng.nextU64() & 1n) === 1n ? 1 : -1) * v);
    }
    clauses.push(clause);
  }
  return { variables: vars, clauses };
}

function makePigeonhole(pigeons: number): SATInstance {
  const holes = pigeons - 1;
  const variable = (p: number, h: number) => p * holes + h + 1;
  const clauses: number[][] = [];
  for (let p = 0; p < pigeons; p++) clauses.push(Array.from({ length: holes }, (_, h) => variable(p, h)));
  for (let h = 0; h < holes; h++) {
    for (let a = 0; a < pigeons; a++) for (let b = a + 1; b < pigeons; b++) clauses.push([-variable(a, h), -variable(b, h)]);
  }
  return { variables: pigeons * holes, clauses };
}

function makeTseitinCycle(vars: number): SATInstance {
  const clauses: number[][] = [];
  const xor = (a: number, b: number, parity: 0 | 1) => {
    if (parity === 0) clauses.push([a, -b], [-a, b]);
    else clauses.push([a, b], [-a, -b]);
  };
  for (let i = 1; i <= vars; i++) xor(i, i === vars ? 1 : i + 1, i === vars ? 1 : 0);
  return { variables: vars, clauses };
}

function randomCoords(size: number, seed: string): Array<{ x: number; y: number }> {
  const rng = new XorShift64(seedFromString(seed));
  return Array.from({ length: size }, () => ({
    x: Number(rng.nextU64() % 100000n) / 1000,
    y: Number(rng.nextU64() % 100000n) / 1000
  }));
}

function gridCoords(size: number): Array<{ x: number; y: number }> {
  const width = Math.ceil(Math.sqrt(size));
  return Array.from({ length: size }, (_, i) => ({ x: (i % width) * 10, y: Math.floor(i / width) * 10 }));
}

function clusteredCoords(size: number, seed: string): Array<{ x: number; y: number }> {
  const rng = new XorShift64(seedFromString(seed));
  const centers = [{ x: 10, y: 10 }, { x: 80, y: 20 }, { x: 45, y: 80 }];
  return Array.from({ length: size }, (_, i) => {
    const c = centers[i % centers.length];
    const dx = Number(rng.nextU64() % 9000n) / 1000 - 4.5;
    const dy = Number(rng.nextU64() % 9000n) / 1000 - 4.5;
    return { x: c.x + dx, y: c.y + dy };
  });
}

function nearCircleCoords(size: number, seed: string): Array<{ x: number; y: number }> {
  const rng = new XorShift64(seedFromString(seed));
  return Array.from({ length: size }, (_, i) => {
    const angle = 2 * Math.PI * i / size;
    const jitter = (Number(rng.nextU64() % 1001n) / 1000 - 0.5) * 0.08;
    const r = 50 * (1 + jitter);
    return { x: 50 + r * Math.cos(angle), y: 50 + r * Math.sin(angle) };
  });
}

function linearSlope(xs: number[], ys: number[]): number | null {
  if (xs.length < 2) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0, den = 0;
  for (let i = 0; i < xs.length; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  return den === 0 ? null : num / den;
}

interface FamilySpec { name: string; sizes: number[]; input: (size: number, seed: string) => string; }

function familySpecs(problem: ProblemKind, quick: boolean): FamilySpec[] {
  if (problem === 'sat') {
    return [
      { name: 'planted-3sat', sizes: quick ? [10, 14] : [10, 16, 22], input: (n, s) => satToDimacs(makePlanted3Sat(n, s)) },
      { name: 'phase-transition-3sat', sizes: quick ? [10, 14] : [10, 14, 18], input: (n, s) => satToDimacs(makePhaseTransition3Sat(n, s)) },
      { name: 'pigeonhole-unsat', sizes: quick ? [4, 5] : [4, 5, 6], input: n => satToDimacs(makePigeonhole(n)) },
      { name: 'tseitin-parity-unsat', sizes: quick ? [8, 12] : [8, 14, 20], input: n => satToDimacs(makeTseitinCycle(n)) }
    ];
  }
  return [
    { name: 'random-euclidean', sizes: quick ? [6, 7] : [6, 8, 10], input: (n, s) => tspToText(randomCoords(n, s)) },
    { name: 'grid-near-ties', sizes: quick ? [6, 7] : [6, 8, 10], input: n => tspToText(gridCoords(n)) },
    { name: 'clustered', sizes: quick ? [6, 7] : [6, 8, 10], input: (n, s) => tspToText(clusteredCoords(n, s)) },
    { name: 'near-degenerate-circle', sizes: quick ? [6, 7] : [6, 8, 10], input: (n, s) => tspToText(nearCircleCoords(n, s)) }
  ];
}

export function runBenchmark(problem: ProblemKind, replaySeed: string, cancelled?: () => boolean, quick = false): BenchmarkSeries {
  const profiles: Profile[] = ['classical', 'hrm', 'hcc'];
  const specs = familySpecs(problem, quick);
  const points: BenchmarkPoint[] = [];
  for (const family of specs) {
    for (const size of family.sizes) {
      const input = family.input(size, `${replaySeed}:${family.name}:${size}`);
      for (const profile of profiles) {
        if (cancelled?.()) throw new Error('Cancelled');
        const result = solveProblem({
          problem, profile, input,
          replaySeed: `${replaySeed}:${family.name}:${size}:${profile}`,
          limits: { maxMillis: quick ? 1500 : 3500, maxNodes: quick ? 150000 : 500000 }
        }, undefined, cancelled);
        points.push({
          family: family.name, size, profile,
          primitiveOps: result.operations.primitiveOps + result.operations.searchNodes,
          durationMs: result.durationMs, status: result.status, verified: result.verified
        });
      }
    }
  }

  const fits = specs.flatMap(family => profiles.map(profile => {
    const pts = points.filter(p => p.family === family.name && p.profile === profile && p.primitiveOps > 0 && p.status !== 'UNKNOWN');
    const polynomialExponent = linearSlope(pts.map(p => Math.log(Math.max(2, p.size))), pts.map(p => Math.log(Math.max(1, p.primitiveOps))));
    const exponentialRate = linearSlope(pts.map(p => p.size), pts.map(p => Math.log2(Math.max(1, p.primitiveOps))));
    return { family: family.name, profile, polynomialExponent, exponentialRate, samples: pts.length };
  }));

  return {
    problem,
    families: specs.map(x => x.name),
    points,
    fits,
    caution: 'v0.3 uses the proof-producing CDCL SAT kernel and retains the adversarial family mix. Fits remain small-instance empirical diagnostics, not complexity proofs; UNKNOWN points are excluded rather than silently treated as solved. LRAT hint generation adds deliberate verification overhead to SAT operation/time measurements.'
  };
}
