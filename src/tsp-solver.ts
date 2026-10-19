import type { SolveRequest, SolveResult, TSPInstance } from './types';
import { parseTsp } from './problems';
import { AugmentationController } from './augmentation';
import { BinarySemanticLedger } from './ledger';
import { blankOps, observe, shouldStop, type ProgressSink, type RuntimeContext } from './solver-common';

function tourCost(instance: TSPInstance, tour: number[]): number {
  let total = 0;
  for (let i = 0; i < tour.length; i++) total += instance.distances[tour[i]][tour[(i + 1) % tour.length]];
  return total;
}

function nearestNeighbor(instance: TSPInstance): number[] {
  const n = instance.distances.length;
  const used = new Uint8Array(n);
  const tour = [0];
  used[0] = 1;
  let cur = 0;
  while (tour.length < n) {
    let best = -1;
    let bestD = Infinity;
    for (let j = 1; j < n; j++) if (!used[j] && instance.distances[cur][j] < bestD) { best = j; bestD = instance.distances[cur][j]; }
    if (best < 0) throw new Error('TSP graph is disconnected.');
    used[best] = 1;
    tour.push(best);
    cur = best;
  }
  return tour;
}

function twoOpt(instance: TSPInstance, initial: number[], passes: number): { tour: number[]; improvements: number } {
  let tour = initial.slice();
  let improvements = 0;
  for (let pass = 0; pass < passes; pass++) {
    let changed = false;
    for (let i = 1; i < tour.length - 2; i++) {
      for (let k = i + 1; k < tour.length - 1; k++) {
        const a = tour[i - 1], b = tour[i], c = tour[k], d = tour[k + 1];
        const delta = instance.distances[a][c] + instance.distances[b][d] - instance.distances[a][b] - instance.distances[c][d];
        if (delta < -1e-12) {
          tour = [...tour.slice(0, i), ...tour.slice(i, k + 1).reverse(), ...tour.slice(k + 1)];
          improvements++;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return { tour, improvements };
}

function mstCost(instance: TSPInstance, nodes: number[], ctx: RuntimeContext): number {
  if (nodes.length <= 1) return 0;
  ctx.ops.mstEvaluations++;
  const inTree = new Set<number>([nodes[0]]);
  const best = new Map<number, number>();
  for (const v of nodes.slice(1)) best.set(v, instance.distances[nodes[0]][v]);
  let total = 0;
  while (inTree.size < nodes.length) {
    let chosen = -1;
    let chosenCost = Infinity;
    for (const [v, c] of best) {
      ctx.ops.primitiveOps++;
      if (!inTree.has(v) && c < chosenCost) { chosen = v; chosenCost = c; }
    }
    if (chosen < 0) return Infinity;
    inTree.add(chosen);
    total += chosenCost;
    for (const v of nodes) if (!inTree.has(v)) {
      const d = instance.distances[chosen][v];
      ctx.ops.primitiveOps++;
      if (d < (best.get(v) ?? Infinity)) best.set(v, d);
    }
  }
  return total;
}

interface OneTreeResult { adjustedCost: number; degrees: number[]; }

function minOneTree(base: number[][], root: number, penalties: number[], ctx: RuntimeContext): OneTreeResult {
  const n = base.length;
  ctx.ops.oneTreeEvaluations++;
  const adjusted = (i: number, j: number) => {
    const c = base[i][j];
    return Number.isFinite(c) ? c + penalties[i] + penalties[j] : Infinity;
  };
  const degrees = Array(n).fill(0);
  const nonRoot = Array.from({ length: n }, (_, i) => i).filter(i => i !== root);
  if (nonRoot.length < 2) return { adjustedCost: Infinity, degrees };

  // Prim MST on V \ {root}.
  const inTree = new Set<number>([nonRoot[0]]);
  const bestCost = new Map<number, number>();
  const bestParent = new Map<number, number>();
  for (const v of nonRoot.slice(1)) {
    bestCost.set(v, adjusted(nonRoot[0], v));
    bestParent.set(v, nonRoot[0]);
  }
  let total = 0;
  while (inTree.size < nonRoot.length) {
    let chosen = -1;
    let chosenCost = Infinity;
    for (const v of nonRoot) {
      if (inTree.has(v)) continue;
      const c = bestCost.get(v) ?? Infinity;
      ctx.ops.primitiveOps++;
      if (c < chosenCost) { chosen = v; chosenCost = c; }
    }
    if (chosen < 0 || !Number.isFinite(chosenCost)) return { adjustedCost: Infinity, degrees };
    const parent = bestParent.get(chosen)!;
    inTree.add(chosen);
    total += chosenCost;
    degrees[chosen]++;
    degrees[parent]++;
    for (const v of nonRoot) if (!inTree.has(v)) {
      const c = adjusted(chosen, v);
      ctx.ops.primitiveOps++;
      if (c < (bestCost.get(v) ?? Infinity)) { bestCost.set(v, c); bestParent.set(v, chosen); }
    }
  }

  // Add the two cheapest allowed root edges.
  const rootEdges = nonRoot
    .map(v => ({ v, c: adjusted(root, v) }))
    .filter(e => Number.isFinite(e.c))
    .sort((a, b) => a.c - b.c || a.v - b.v);
  if (rootEdges.length < 2) return { adjustedCost: Infinity, degrees };
  for (const e of rootEdges.slice(0, 2)) {
    total += e.c;
    degrees[root]++;
    degrees[e.v]++;
  }
  return { adjustedCost: total, degrees };
}

function averageFiniteEdge(base: number[][]): number {
  let total = 0, count = 0;
  for (let i = 0; i < base.length; i++) for (let j = i + 1; j < base.length; j++) {
    if (Number.isFinite(base[i][j])) { total += base[i][j]; count++; }
  }
  return count ? total / count : 1;
}

/**
 * Held-Karp-style Lagrangian 1-tree bound. For a partial path 0...current,
 * completion is converted to a Hamiltonian cycle by adding a dummy vertex
 * with zero-cost edges only to the two path endpoints. Every legal completion
 * maps to such a cycle, so every penalized 1-tree value is an admissible lower
 * bound on the remaining completion cost.
 */
function heldKarpCompletionBound(instance: TSPInstance, current: number, unvisited: number[], costSoFar: number, ctx: RuntimeContext, iterations: number): number {
  if (unvisited.length === 0) return costSoFar + instance.distances[current][0];
  const atRoot = current === 0 && unvisited.length === instance.distances.length - 1;
  let base: number[][];
  let root: number;

  if (atRoot) {
    base = instance.distances.map(row => row.slice());
    root = 0;
  } else {
    const originals = [0, current, ...unvisited.filter(v => v !== 0 && v !== current)];
    const m = originals.length + 1;
    const dummy = m - 1;
    base = Array.from({ length: m }, () => Array(m).fill(Infinity));
    for (let i = 0; i < originals.length; i++) {
      base[i][i] = 0;
      for (let j = i + 1; j < originals.length; j++) {
        const d = instance.distances[originals[i]][originals[j]];
        base[i][j] = base[j][i] = d;
      }
    }
    base[dummy][dummy] = 0;
    base[dummy][0] = base[0][dummy] = 0;
    base[dummy][1] = base[1][dummy] = 0;
    root = dummy;
  }

  const penalties = Array(base.length).fill(0);
  const scale = Math.max(1e-9, averageFiniteEdge(base));
  let best = -Infinity;
  const rounds = Math.max(1, Math.min(20, Math.floor(iterations)));
  for (let iter = 0; iter < rounds; iter++) {
    const tree = minOneTree(base, root, penalties, ctx);
    if (!Number.isFinite(tree.adjustedCost)) break;
    const penaltyCorrection = 2 * penalties.reduce((a, b) => a + b, 0);
    const lb = tree.adjustedCost - penaltyCorrection;
    if (lb > best) best = lb;
    const gradient = tree.degrees.map(d => d - 2);
    const norm2 = gradient.reduce((s, g) => s + g * g, 0);
    if (norm2 === 0) break;
    const step = (0.45 * scale) / Math.sqrt(iter + 1) / Math.max(1, Math.sqrt(norm2));
    for (let i = 0; i < penalties.length; i++) penalties[i] += step * gradient[i];
  }
  return costSoFar + (Number.isFinite(best) ? best : 0);
}

interface BoundResult { value: number; mst: number; oneTree: number; }

function lowerBound(instance: TSPInstance, current: number, unvisited: number[], costSoFar: number, ctx: RuntimeContext, level: 1 | 2 | 3, hkIterations: number): BoundResult {
  ctx.ops.boundEvaluations++;
  if (unvisited.length === 0) {
    const exact = costSoFar + instance.distances[current][0];
    return { value: exact, mst: exact, oneTree: exact };
  }
  let minFromCurrent = Infinity;
  let minToStart = Infinity;
  for (const v of unvisited) {
    minFromCurrent = Math.min(minFromCurrent, instance.distances[current][v]);
    minToStart = Math.min(minToStart, instance.distances[v][0]);
    ctx.ops.primitiveOps += 2;
  }
  const simple = costSoFar + minFromCurrent + minToStart;
  if (level === 1) return { value: simple, mst: simple, oneTree: -Infinity };
  const mst = costSoFar + minFromCurrent + minToStart + mstCost(instance, unvisited, ctx);
  if (level === 2) return { value: mst, mst, oneTree: -Infinity };
  const oneTree = heldKarpCompletionBound(instance, current, unvisited, costSoFar, ctx, hkIterations);
  return { value: Math.max(mst, oneTree), mst, oneTree };
}

function verifyTour(instance: TSPInstance, tour: number[], claimed: number): { ok: boolean; checks: number; recomputed: number } {
  const n = instance.distances.length;
  if (tour.length !== n) return { ok: false, checks: 1, recomputed: Infinity };
  const seen = new Set(tour);
  if (seen.size !== n || !tour.every(v => Number.isInteger(v) && v >= 0 && v < n)) return { ok: false, checks: n, recomputed: Infinity };
  const recomputed = tourCost(instance, tour);
  return { ok: Math.abs(recomputed - claimed) <= 1e-8 * Math.max(1, claimed), checks: n + 1, recomputed };
}

export function solveTSP(request: SolveRequest, progress?: ProgressSink, cancelled?: () => boolean): SolveResult {
  const instance = parseTsp(request.input);
  const n = instance.distances.length;
  const startedAt = performance.now();
  const ops = blankOps();
  const augmented = request.profile !== 'classical';
  const ledger = augmented ? new BinarySemanticLedger(request.replaySeed) : undefined;
  const controller = augmented ? new AugmentationController('tsp', n, request.replaySeed) : undefined;
  const ctx: RuntimeContext = {
    profile: request.profile, ops, ledger, controller, startedAt,
    maxNodes: request.limits?.maxNodes ?? 5_000_000,
    maxMillis: request.limits?.maxMillis ?? 30_000,
    progress, cancelled, lastProgressNode: 0
  };

  ledger?.append('PROBLEM_COMPILED', { problem: 'tsp', cities: n, name: instance.name, lowerBound: 'max(endpoint+MST, Held-Karp 1-tree)' });
  const initial = nearestNeighbor(instance);
  const improved = twoOpt(instance, initial, controller?.directive.value.tsp.localImprovePasses ?? 2);
  ops.tourImprovements += improved.improvements;
  let bestTour = improved.tour;
  let bestCost = tourCost(instance, bestTour);
  ledger?.append('TSP_INCUMBENT', { source: 'nearest-neighbor+2opt', cost: bestCost, tour: bestTour });

  const visited = new Uint8Array(n);
  visited[0] = 1;
  const path = [0];
  let stopped = false;
  const boundLevel: 1 | 2 | 3 = 3;

  function dfs(current: number, costSoFar: number, depth: number) {
    if (shouldStop(ctx)) { stopped = true; return; }
    ops.searchNodes++;
    if (depth === n) {
      const total = costSoFar + instance.distances[current][0];
      ops.primitiveOps++;
      if (total < bestCost - 1e-12) {
        bestCost = total;
        bestTour = path.slice();
        ops.tourImprovements++;
        ledger?.append('TSP_INCUMBENT', { source: 'exact-search', cost: bestCost, tour: bestTour });
      }
      return;
    }

    const unvisited: number[] = [];
    for (let v = 1; v < n; v++) if (!visited[v]) unvisited.push(v);
    const baseIterations = request.profile === 'classical' ? 6 : (controller?.directive.value.tsp.heldKarpIterations ?? 6);
    const hkIterations = request.profile === 'hcc' ? Math.min(16, baseIterations + 2) : baseIterations;
    const lb = lowerBound(instance, current, unvisited, costSoFar, ctx, boundLevel, hkIterations);
    if (lb.value >= bestCost - 1e-12) {
      if (request.profile === 'hcc') ops.hccCollapses++;
      ledger?.append('TSP_BOUND_PRUNE', { depth, lowerBound: lb.value, mstBound: lb.mst, oneTreeBound: lb.oneTree, incumbent: bestCost, remaining: unvisited.length, heldKarpIterations: hkIterations });
      return;
    }

    if (augmented && ops.searchNodes - ctx.lastProgressNode >= 64) {
      ctx.lastProgressNode = ops.searchNodes;
      observe(ctx, {
        step: ops.searchNodes,
        normalizedWork: Math.min(1, ops.searchNodes / ctx.maxNodes),
        stagnation: Math.min(1, ops.searchNodes / Math.max(256, ctx.maxNodes / 8)),
        contradiction: 0,
        progressSignal: depth / n,
        propagation: 0,
        boundPressure: Math.min(1, lb.value / Math.max(1, bestCost)),
        branchPressure: Math.min(1, unvisited.length / n),
        entropy: unvisited.length / n
      }, `TSP exact search · node ${ops.searchNodes.toLocaleString()} · incumbent ${bestCost.toFixed(3)}`, depth / n);
    }

    const nearestWeight = controller?.directive.value.tsp.nearestEdgeWeight ?? 0.7;
    unvisited.sort((a, b) => {
      const da = instance.distances[current][a];
      const db = instance.distances[current][b];
      if (request.profile === 'classical') return da - db || a - b;
      const startA = instance.distances[a][0];
      const startB = instance.distances[b][0];
      return (nearestWeight * da + (1 - nearestWeight) * startA) - (nearestWeight * db + (1 - nearestWeight) * startB) || a - b;
    });

    for (const next of unvisited) {
      if (stopped) return;
      ops.branches++;
      const edge = instance.distances[current][next];
      ops.primitiveOps++;
      if (costSoFar + edge >= bestCost) {
        if (request.profile === 'hcc') ops.hccCollapses++;
        continue;
      }
      visited[next] = 1;
      path.push(next);
      ledger?.append('TSP_BRANCH', { depth, from: current, to: next, partialCost: costSoFar + edge });
      dfs(next, costSoFar + edge, depth + 1);
      path.pop();
      visited[next] = 0;
    }
  }

  dfs(0, 0, 1);
  const durationMs = performance.now() - startedAt;
  const tourCheck = verifyTour(instance, bestTour, bestCost);
  const status: SolveResult['status'] = stopped ? 'UNKNOWN' : 'OPTIMAL';
  const verified = tourCheck.ok;
  const verificationNote = stopped
    ? 'Search limit reached. The returned tour is a verified feasible incumbent, but optimality is not claimed.'
    : 'Tour and cost independently verified; exact branch-and-bound exhausted every branch not eliminated by the maximum of two admissible bounds: endpoint+MST and penalized 1-tree.';
  ledger?.append(stopped ? 'SEARCH_LIMIT_REACHED' : 'TSP_OPTIMALITY_SEARCH_EXHAUSTED', { searchNodes: ops.searchNodes, bestCost, verified: tourCheck.ok, oneTreeEvaluations: ops.oneTreeEvaluations });

  return {
    problem: 'tsp', profile: request.profile, status, verified, verificationNote, durationMs,
    inputScale: n, operations: ops, tour: bestTour, tourCost: bestCost,
    certificate: {
      kind: stopped ? 'feasible tour witness' : 'branch-and-bound exhaustion record with dual lower bounds',
      summary: verificationNote,
      checks: tourCheck.checks + ops.boundEvaluations + ops.oneTreeEvaluations
    },
    ledger: ledger?.snapshot(), finalHRM: controller?.state, directive: controller?.directive,
    reconstructionResidualMax: controller?.residualMax,
    notes: [
      'v0.2 uses max(endpoint connectors + MST, deterministic Held-Karp-style penalized 1-tree) as the exact pruning bound.',
      'For partial tours, a dummy zero-edge endpoint transform converts Hamiltonian-path completion into a cycle relaxation; every legal completion remains represented.',
      'HCC may spend additional deterministic 1-tree iterations and changes search order, but it never prunes on a non-admissible estimate.',
      'No polynomial bound on the number of surviving states is assumed.'
    ]
  };
}
