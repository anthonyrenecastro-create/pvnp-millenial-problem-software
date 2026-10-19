import type { SATInstance, SolveResult, SolveRequest } from './types';
import { parseDimacs } from './problems';
import { AugmentationController } from './augmentation';
import { BinarySemanticLedger } from './ledger';
import { proofToDrat, verifyRupProof } from './sat-proof';
import { blankOps, observe, shouldStop, type ProgressSink, type RuntimeContext } from './solver-common';

interface PropagationResult {
  conflict: boolean;
  changed: number;
  satisfiedClauses: number;
  remainingClauses: number;
}

function literalValue(lit: number, assignment: Int8Array): number {
  const v = assignment[Math.abs(lit)];
  if (v === 0) return 0;
  const truth = v === 1;
  return (lit > 0 ? truth : !truth) ? 1 : -1;
}

function assignLiteral(lit: number, assignment: Int8Array): boolean {
  const variable = Math.abs(lit);
  const value = lit > 0 ? 1 : -1;
  const prior = assignment[variable];
  if (prior !== 0 && prior !== value) return false;
  assignment[variable] = value;
  return true;
}

/** Proof-carrying unit propagation. Pure-literal assignments are intentionally
 * excluded because they are satisfiability-preserving reductions, not RUP
 * implications, and would require a separate preprocessing proof trace. */
function unitPropagate(instance: SATInstance, assignment: Int8Array, ctx: RuntimeContext): PropagationResult {
  let changed = 0;
  let again = true;
  while (again) {
    again = false;
    for (const clause of instance.clauses) {
      let satisfied = false;
      let unassigned = 0;
      let lastLit = 0;
      for (const lit of clause) {
        ctx.ops.primitiveOps++;
        const value = literalValue(lit, assignment);
        if (value === 1) { satisfied = true; break; }
        if (value === 0) { unassigned++; lastLit = lit; }
      }
      if (satisfied) continue;
      if (unassigned === 0) {
        ctx.ops.contradictions++;
        return { conflict: true, changed, satisfiedClauses: 0, remainingClauses: 1 };
      }
      if (unassigned === 1) {
        if (!assignLiteral(lastLit, assignment)) {
          ctx.ops.contradictions++;
          return { conflict: true, changed, satisfiedClauses: 0, remainingClauses: 1 };
        }
        ctx.ops.propagations++;
        changed++;
        again = true;
      }
    }
  }

  let satisfiedClauses = 0;
  let remainingClauses = 0;
  for (const clause of instance.clauses) {
    let sat = false;
    let open = false;
    for (const lit of clause) {
      const value = literalValue(lit, assignment);
      if (value === 1) { sat = true; break; }
      if (value === 0) open = true;
    }
    if (sat) satisfiedClauses++;
    else if (open) remainingClauses++;
    else return { conflict: true, changed, satisfiedClauses, remainingClauses: 1 };
  }
  return { conflict: false, changed, satisfiedClauses, remainingClauses };
}

function removeSubsumedClauses(instance: SATInstance): { instance: SATInstance; removed: number } {
  const unique: number[][] = [];
  const seen = new Set<string>();
  for (const clause of instance.clauses) {
    const set = [...new Set(clause)].sort((a, b) => Math.abs(a) - Math.abs(b) || a - b);
    let tautology = false;
    const lits = new Set(set);
    for (const lit of set) if (lits.has(-lit)) { tautology = true; break; }
    if (tautology) continue;
    const key = set.join(',');
    if (!seen.has(key)) { seen.add(key); unique.push(set); }
  }
  unique.sort((a, b) => a.length - b.length);
  const keep: number[][] = [];
  let removed = instance.clauses.length - unique.length;
  for (const clause of unique) {
    const set = new Set(clause);
    let subsumed = false;
    for (const smaller of keep) {
      if (smaller.length > clause.length) break;
      let all = true;
      for (const lit of smaller) if (!set.has(lit)) { all = false; break; }
      if (all) { subsumed = true; break; }
    }
    if (subsumed) removed++;
    else keep.push(clause);
  }
  return { instance: { variables: instance.variables, clauses: keep }, removed };
}

function chooseVariable(instance: SATInstance, assignment: Int8Array, ctx: RuntimeContext): number {
  const scores = new Float64Array(instance.variables + 1);
  const directive = ctx.controller?.directive.value.sat;
  const activityWeight = directive?.activityWeight ?? 0.65;
  const shortWeight = directive?.shortClauseWeight ?? 0.55;
  for (const clause of instance.clauses) {
    let satisfied = false;
    let openCount = 0;
    for (const lit of clause) {
      const val = literalValue(lit, assignment);
      if (val === 1) { satisfied = true; break; }
      if (val === 0) openCount++;
    }
    if (satisfied || openCount === 0) continue;
    const shortBonus = 1 / openCount;
    for (const lit of clause) {
      const v = Math.abs(lit);
      if (assignment[v] === 0) scores[v] += activityWeight + shortWeight * shortBonus;
    }
  }
  let best = 0;
  let bestScore = -1;
  for (let v = 1; v <= instance.variables; v++) {
    if (assignment[v] === 0 && scores[v] > bestScore) { best = v; bestScore = scores[v]; }
  }
  return best;
}

function preferredPolarity(instance: SATInstance, variable: number, ctx: RuntimeContext): 1 | -1 {
  let positive = 0;
  let negative = 0;
  for (const clause of instance.clauses) {
    for (const lit of clause) {
      if (lit === variable) positive++;
      else if (lit === -variable) negative++;
    }
  }
  const bias = ctx.controller?.directive.value.sat.polarityBias ?? 0.5;
  const raw = positive - negative + (bias - 0.5) * Math.max(1, positive + negative);
  return raw >= 0 ? 1 : -1;
}

function verifyAssignment(instance: SATInstance, assignment: Int8Array): { ok: boolean; checks: number } {
  let checks = 0;
  for (const clause of instance.clauses) {
    let sat = false;
    for (const lit of clause) {
      checks++;
      if (literalValue(lit, assignment) === 1) { sat = true; break; }
    }
    if (!sat) return { ok: false, checks };
  }
  return { ok: true, checks };
}

export function solveSATDpllRegression(request: SolveRequest, progress?: ProgressSink, cancelled?: () => boolean): SolveResult {
  const original = parseDimacs(request.input);
  let instance = original;
  const startedAt = performance.now();
  const ops = blankOps();
  const augmented = request.profile !== 'classical';
  const ledger = augmented ? new BinarySemanticLedger(request.replaySeed) : undefined;
  const controller = augmented ? new AugmentationController('sat', original.variables, request.replaySeed) : undefined;
  const ctx: RuntimeContext = {
    profile: request.profile, ops, ledger, controller, startedAt,
    maxNodes: request.limits?.maxNodes ?? 2_000_000,
    maxMillis: request.limits?.maxMillis ?? 30_000,
    progress, cancelled, lastProgressNode: 0
  };

  ledger?.append('PROBLEM_COMPILED', { problem: 'sat', variables: original.variables, clauses: original.clauses.length, proofMode: 'DRAT-RUP' });
  if (request.profile === 'hcc') {
    const reduced = removeSubsumedClauses(instance);
    instance = reduced.instance;
    ops.hccCollapses += reduced.removed;
    ledger?.append('HCC_SOUND_REDUCTION', { kind: 'tautology-dedup-subsumption', removedClauses: reduced.removed, remainingClauses: instance.clauses.length });
  }

  // Postorder RUP trace. A failed subtree under decisions A emits clause not(A).
  // Leaf clauses are RUP because unit propagation under A reaches conflict.
  // If both children fail, their clauses make the parent nogood RUP. The root
  // therefore terminates in the empty clause.
  const proofClauses: number[][] = [];
  let stopped = false;

  function emitNogood(decisions: number[], source: 'leaf-conflict' | 'resolved-subtree') {
    const clause = decisions.map(lit => -lit);
    proofClauses.push(clause);
    ops.proofClauses++;
    ops.learnedNogoods++;
    ledger?.append('SAT_RUP_CLAUSE', { source, clause, decisionDepth: decisions.length });
  }

  function dfs(assignment: Int8Array, decisions: number[], depth: number): Int8Array | null {
    if (shouldStop(ctx)) { stopped = true; return null; }
    ops.searchNodes++;
    const prop = unitPropagate(instance, assignment, ctx);
    if (prop.conflict) {
      emitNogood(decisions, 'leaf-conflict');
      ledger?.append('SAT_CONTRADICTION', { depth, decisions });
      return null;
    }
    if (prop.remainingClauses === 0) return assignment;

    if (augmented && (ops.searchNodes - ctx.lastProgressNode >= (controller?.directive.value.sat.propagationCadence ?? 64))) {
      ctx.lastProgressNode = ops.searchNodes;
      const assigned = Array.from(assignment).slice(1).filter(x => x !== 0).length;
      observe(ctx, {
        step: ops.searchNodes,
        normalizedWork: Math.min(1, ops.searchNodes / ctx.maxNodes),
        stagnation: Math.min(1, depth / Math.max(1, original.variables)),
        contradiction: Math.min(1, ops.contradictions / Math.max(1, ops.searchNodes)),
        progressSignal: assigned / Math.max(1, original.variables),
        propagation: Math.min(1, ops.propagations / Math.max(1, ops.searchNodes * 2)),
        boundPressure: 0,
        branchPressure: Math.min(1, ops.branches / Math.max(1, ops.searchNodes)),
        entropy: 1 - assigned / Math.max(1, original.variables)
      }, `SAT proof search · node ${ops.searchNodes.toLocaleString()} · depth ${depth}`, Math.min(0.98, assigned / Math.max(1, original.variables)));
    }

    const variable = chooseVariable(instance, assignment, ctx);
    if (!variable) return assignment;
    const pref = preferredPolarity(instance, variable, ctx);
    const order: Array<1 | -1> = [pref, pref === 1 ? -1 : 1];
    for (const value of order) {
      ops.branches++;
      const child = assignment.slice();
      child[variable] = value;
      const decisionLit = value * variable;
      ledger?.append('SAT_BRANCH', { depth, variable, value });
      const result = dfs(child, [...decisions, decisionLit], depth + 1);
      if (result) return result;
      if (stopped) return null;
    }

    emitNogood(decisions, 'resolved-subtree');
    if (request.profile === 'hcc') ops.hccCollapses++;
    return null;
  }

  const solution = dfs(new Int8Array(original.variables + 1), [], 0);
  const searchDurationMs = performance.now() - startedAt;
  let status: SolveResult['status'];
  let verified = false;
  let verificationNote = '';
  let checks = 0;
  let assignment: boolean[] | undefined;
  let proof: SolveResult['proof'];

  if (solution) {
    status = 'SAT';
    const verifiedResult = verifyAssignment(original, solution);
    verified = verifiedResult.ok;
    checks = verifiedResult.checks;
    verificationNote = verified ? 'Independent clause-by-clause SAT witness verification passed.' : 'Assignment failed independent verification.';
    assignment = Array.from(solution).slice(1).map(v => v === 1);
    ledger?.append('SAT_WITNESS_VERIFIED', { verified, checks });
  } else if (stopped) {
    status = 'UNKNOWN';
    verified = true;
    verificationNote = 'Stopping limit reached; the solver does not claim SAT or UNSAT and does not export a partial proof as a certificate.';
    ledger?.append('SEARCH_LIMIT_REACHED', { searchNodes: ops.searchNodes, durationMs: searchDurationMs });
  } else {
    status = 'UNSAT';
    const proofCheck = verifyRupProof(original, proofClauses);
    ops.proofChecks = proofCheck.checks;
    checks = proofCheck.checks;
    verified = proofCheck.ok;
    verificationNote = proofCheck.ok
      ? `Independent RUP checker accepted ${proofClauses.length.toLocaleString()} additions ending in the empty clause. The exported trace is DRAT-compatible RUP.`
      : `UNSAT search completed, but independent proof verification failed: ${proofCheck.reason ?? 'unknown proof error'}`;
    proof = {
      format: 'DRAT-RUP',
      text: proofToDrat(proofClauses),
      clauseCount: proofClauses.length,
      verified: proofCheck.ok,
      verifierChecks: proofCheck.checks,
      verifierPropagations: proofCheck.propagations,
      finalEmptyClause: proofClauses.length > 0 && proofClauses[proofClauses.length - 1].length === 0
    };
    ledger?.append('UNSAT_RUP_PROOF_VERIFIED', { verified, clauses: proofClauses.length, checks: proofCheck.checks, propagations: proofCheck.propagations });
  }

  const durationMs = performance.now() - startedAt;
  return {
    problem: 'sat', profile: request.profile, status, verified, verificationNote, durationMs,
    inputScale: original.variables, operations: ops, assignment, proof,
    certificate: {
      kind: status === 'SAT' ? 'SAT witness' : status === 'UNSAT' ? 'DRAT-compatible RUP refutation' : 'limit record',
      summary: verificationNote,
      checks
    },
    ledger: ledger?.snapshot(), finalHRM: controller?.state, directive: controller?.directive,
    reconstructionResidualMax: controller?.residualMax,
    notes: [
      'UNSAT results are proof-carrying in v0.2: failed DPLL subtrees emit RUP nogoods bottom-up and the root emits the empty clause.',
      'Pure-literal elimination is disabled in proof-carrying mode until a separately checkable preprocessing proof is implemented.',
      'HCC reductions remain limited to sound preprocessing, propagation, contradiction pruning, certified subtree collapse accounting, and deterministic search reordering.',
      'No polynomial-time complexity claim is made by the software.'
    ]
  };
}
