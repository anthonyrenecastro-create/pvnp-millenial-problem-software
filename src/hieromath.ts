import { clamp, clampInt } from './math';
import type { ConstraintDirectiveValue, HRMState, HieroObject, ProblemKind } from './types';

function avg(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
}

export function compileDirective(
  state: HRMState,
  problem: ProblemKind,
  scale: number,
  replaySeed: string
): HieroObject {
  const phiA = avg(state.field.phi.slice(0, 4));
  const phiB = avg(state.field.phi.slice(4, 8));
  const phiC = avg(state.field.phi.slice(8, 12));
  const mem = avg(state.memory.values);
  const cog = avg(state.cognition.values);
  const hier = avg(state.hierarchy.regions);
  const geom = avg(state.geometry.ringWeights) - 1;
  const inhibit = clamp(1 - 0.55 * state.resources.pressure, 0.25, 1);

  // Hieromathematics remains a bounded semantic compiler. It may reorder exact
  // search and enable sound reductions, but it is never allowed to waive proof checks.
  const satCouple = clamp(0.40 * phiA + 0.25 * mem + 0.20 * cog + 0.15 * hier, -1, 1);
  const tspCouple = clamp(0.38 * phiB + 0.22 * geom + 0.22 * cog + 0.18 * mem, -1, 1);
  const collapse = clamp(0.5 + 0.28 * phiC + 0.14 * hier - 0.18 * state.resources.pressure, 0, 1);

  const value: ConstraintDirectiveValue = {
    sat: {
      activityWeight: clamp(0.5 + 0.35 * satCouple, 0.1, 0.95),
      shortClauseWeight: clamp(0.55 + 0.30 * phiB, 0.1, 0.95),
      polarityBias: clamp(0.5 + 0.35 * phiC, 0.05, 0.95),
      propagationCadence: clampInt((32 + scale * 2) / inhibit, 16, 512),
      pureLiteralPass: false, // disabled until preprocessing transformations have their own checkable proof trace
      subsumptionPass: collapse > 0.62
    },
    tsp: {
      nearestEdgeWeight: clamp(0.6 + 0.28 * tspCouple, 0.1, 0.95),
      incumbentWeight: clamp(0.45 + 0.35 * phiA, 0.1, 0.95),
      lowerBoundLevel: 3 as const,
      heldKarpIterations: clampInt(3 + 9 * collapse, 3, 12),
      localImprovePasses: clampInt(1 + 4 * collapse, 1, 5)
    },
    hcc: {
      collapseAggression: collapse,
      certificateCadence: clampInt((64 + scale * 4) / inhibit, 32, 2048)
    }
  };

  const errors: string[] = [];
  if (value.sat.activityWeight < 0 || value.sat.activityWeight > 1) errors.push('sat.activityWeight out of bounds');
  if (value.sat.polarityBias <= 0 || value.sat.polarityBias >= 1) errors.push('sat.polarityBias out of bounds');
  if (![1, 2, 3].includes(value.tsp.lowerBoundLevel)) errors.push('tsp.lowerBoundLevel invalid');
  if (value.hcc.collapseAggression < 0 || value.hcc.collapseAggression > 1) errors.push('hcc.collapseAggression out of bounds');

  return {
    identity: 'constraint-search-directive',
    value,
    category: 'constraint_control',
    context: { problem, scale, replaySeed },
    behavior: ['COUPLE', 'BIND', 'INHIBIT', 'PROJECT', 'PROPAGATE', 'COLLAPSE', 'CERTIFY'],
    state: errors.length ? 'invalid' : 'valid',
    representation: 'hierocode-json-v2',
    validationErrors: errors
  };
}
