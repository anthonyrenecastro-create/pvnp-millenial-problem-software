import type { SATInstance, SolveResult, SolveRequest } from './types';
import { parseDimacs } from './problems';
import { AugmentationController } from './augmentation';
import { BinarySemanticLedger } from './ledger';
import { deriveRupHints, lratToDrat, lratToText, verifyLratProof, type LratStep } from './sat-proof';
import { blankOps, observe, shouldStop, type ProgressSink, type RuntimeContext } from './solver-common';

interface SolverClause {
  id: number;
  lits: number[];
  watchA: number;
  watchB: number;
  learned: boolean;
}

interface PreparedClause {
  id: number;
  lits: number[];
}

interface AnalysisResult {
  learned: number[];
  backjumpLevel: number;
  assertingLiteral: number;
  conflictClauseId: number;
}

function literalValue(lit: number, assignment: Int8Array): number {
  const v = assignment[Math.abs(lit)];
  if (v === 0) return 0;
  return (lit > 0 ? v === 1 : v === -1) ? 1 : -1;
}

function normalizeClause(clause: number[]): { lits: number[]; tautology: boolean } {
  const seen = new Set<number>();
  for (const lit of clause) {
    if (seen.has(-lit)) return { lits: [], tautology: true };
    seen.add(lit);
  }
  return {
    lits: [...seen].sort((a, b) => Math.abs(a) - Math.abs(b) || a - b),
    tautology: false
  };
}

function prepareClauses(instance: SATInstance, hcc: boolean): { clauses: PreparedClause[]; removed: number; removedIds: number[] } {
  const normalized: PreparedClause[] = [];
  const removedIds: number[] = [];
  for (let i = 0; i < instance.clauses.length; i++) {
    const n = normalizeClause(instance.clauses[i]);
    if (n.tautology) { removedIds.push(i + 1); continue; }
    normalized.push({ id: i + 1, lits: n.lits });
  }
  if (!hcc) return { clauses: normalized, removed: removedIds.length, removedIds };

  const sorted = normalized.slice().sort((a, b) => a.lits.length - b.lits.length || a.id - b.id);
  const keep: PreparedClause[] = [];
  const exact = new Map<string, number>();
  for (const candidate of sorted) {
    const key = candidate.lits.join(',');
    if (exact.has(key)) { removedIds.push(candidate.id); continue; }
    exact.set(key, candidate.id);
    const set = new Set(candidate.lits);
    let subsumed = false;
    for (const smaller of keep) {
      if (smaller.lits.length > candidate.lits.length) break;
      let all = true;
      for (const lit of smaller.lits) if (!set.has(lit)) { all = false; break; }
      if (all) { subsumed = true; break; }
    }
    if (subsumed) removedIds.push(candidate.id);
    else keep.push(candidate);
  }
  keep.sort((a, b) => a.id - b.id);
  removedIds.sort((a, b) => a - b);
  return { clauses: keep, removed: removedIds.length, removedIds };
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

class CdclKernel {
  readonly assignment: Int8Array;
  readonly levels: Int32Array;
  readonly reasons: Int32Array;
  readonly trail: number[] = [];
  readonly trailLimits: number[] = [];
  readonly activity: Float64Array;
  readonly positiveCount: Int32Array;
  readonly negativeCount: Int32Array;
  readonly clauses = new Map<number, SolverClause>();
  readonly proofDatabase = new Map<number, number[]>();
  readonly lrat: LratStep[] = [];
  readonly watches: number[][];
  qhead = 0;
  nextClauseId: number;
  activityIncrement = 1;
  maxDecisionLevel = 0;
  rootConflict = 0;

  constructor(
    readonly original: SATInstance,
    prepared: PreparedClause[],
    readonly ctx: RuntimeContext
  ) {
    this.assignment = new Int8Array(original.variables + 1);
    this.levels = new Int32Array(original.variables + 1);
    this.reasons = new Int32Array(original.variables + 1);
    this.activity = new Float64Array(original.variables + 1);
    this.positiveCount = new Int32Array(original.variables + 1);
    this.negativeCount = new Int32Array(original.variables + 1);
    this.watches = Array.from({ length: (original.variables + 1) * 2 + 2 }, () => [] as number[]);
    this.nextClauseId = original.clauses.length + 1;

    for (let i = 0; i < original.clauses.length; i++) this.proofDatabase.set(i + 1, original.clauses[i].slice());

    for (const clause of prepared) {
      for (const lit of clause.lits) {
        const v = Math.abs(lit);
        this.activity[v] += 1 + 1 / Math.max(1, clause.lits.length);
        if (lit > 0) this.positiveCount[v]++; else this.negativeCount[v]++;
      }
      this.addClauseRecord(clause.id, clause.lits, false);
    }

    // Root units are enqueued after all clauses/watches exist.
    for (const clause of prepared) {
      if (clause.lits.length === 0) { this.rootConflict = clause.id; break; }
      if (clause.lits.length === 1 && !this.enqueue(clause.lits[0], clause.id)) {
        this.rootConflict = clause.id;
        break;
      }
    }
  }

  get decisionLevel(): number { return this.trailLimits.length; }

  private litIndex(lit: number): number {
    const v = Math.abs(lit);
    return lit > 0 ? v * 2 : v * 2 + 1;
  }

  private addClauseRecord(id: number, lits: number[], learned: boolean): SolverClause {
    const record: SolverClause = {
      id,
      lits: lits.slice(),
      watchA: 0,
      watchB: lits.length > 1 ? 1 : 0,
      learned
    };
    this.clauses.set(id, record);
    if (lits.length >= 2) {
      this.watches[this.litIndex(lits[record.watchA])].push(id);
      this.watches[this.litIndex(lits[record.watchB])].push(id);
    }
    return record;
  }

  private enqueue(lit: number, reason: number): boolean {
    const v = Math.abs(lit);
    const wanted = lit > 0 ? 1 : -1;
    const prior = this.assignment[v];
    if (prior !== 0) return prior === wanted;
    this.assignment[v] = wanted;
    this.levels[v] = this.decisionLevel;
    this.reasons[v] = reason;
    this.trail.push(lit);
    if (reason !== 0) {
      this.ctx.ops.propagations++;
      const clause = this.clauses.get(reason);
      if (clause) {
        let edges = 0;
        for (const antecedent of clause.lits) {
          if (Math.abs(antecedent) !== v && literalValue(antecedent, this.assignment) === -1) edges++;
        }
        this.ctx.ops.implicationEdges += edges;
        this.ctx.ledger?.append('SAT_IMPLICATION', {
          literal: lit,
          level: this.decisionLevel,
          reasonClauseId: reason,
          antecedents: clause.lits.filter(x => Math.abs(x) !== v && literalValue(x, this.assignment) === -1).map(x => -x)
        });
      }
    }
    return true;
  }

  propagate(): number {
    if (this.rootConflict) return this.rootConflict;
    while (this.qhead < this.trail.length) {
      const assignedTrue = this.trail[this.qhead++];
      const falseLit = -assignedTrue;
      const list = this.watches[this.litIndex(falseLit)];
      let i = 0;
      while (i < list.length) {
        const clauseId = list[i];
        const clause = this.clauses.get(clauseId);
        if (!clause) { list[i] = list[list.length - 1]; list.pop(); continue; }
        this.ctx.ops.watchedLiteralInspections++;
        this.ctx.ops.primitiveOps++;

        let falseWatch: 'A' | 'B' | null = null;
        if (clause.lits[clause.watchA] === falseLit) falseWatch = 'A';
        else if (clause.lits[clause.watchB] === falseLit) falseWatch = 'B';
        if (!falseWatch) { i++; continue; }

        const otherPos = falseWatch === 'A' ? clause.watchB : clause.watchA;
        const otherLit = clause.lits[otherPos];
        if (literalValue(otherLit, this.assignment) === 1) { i++; continue; }

        let replacement = -1;
        for (let pos = 0; pos < clause.lits.length; pos++) {
          if (pos === clause.watchA || pos === clause.watchB) continue;
          this.ctx.ops.watchedLiteralInspections++;
          this.ctx.ops.primitiveOps++;
          if (literalValue(clause.lits[pos], this.assignment) !== -1) { replacement = pos; break; }
        }

        if (replacement >= 0) {
          if (falseWatch === 'A') clause.watchA = replacement; else clause.watchB = replacement;
          list[i] = list[list.length - 1];
          list.pop();
          this.watches[this.litIndex(clause.lits[replacement])].push(clauseId);
          continue;
        }

        const otherValue = literalValue(otherLit, this.assignment);
        if (otherValue === -1) {
          this.ctx.ops.contradictions++;
          return clauseId;
        }
        if (!this.enqueue(otherLit, clauseId)) {
          this.ctx.ops.contradictions++;
          return clauseId;
        }
        i++;
      }
    }
    return 0;
  }

  decide(lit: number) {
    this.trailLimits.push(this.trail.length);
    this.maxDecisionLevel = Math.max(this.maxDecisionLevel, this.decisionLevel);
    this.ctx.ops.branches++;
    if (!this.enqueue(lit, 0)) throw new Error('Internal CDCL error: decision contradicts an existing assignment.');
    this.ctx.ledger?.append('SAT_DECISION', { literal: lit, level: this.decisionLevel, trailIndex: this.trail.length - 1 });
  }

  backtrack(targetLevel: number) {
    const from = this.decisionLevel;
    if (targetLevel >= from) return;
    while (this.decisionLevel > targetLevel) {
      const cutoff = this.trailLimits.pop();
      if (cutoff === undefined) break;
      for (let i = this.trail.length - 1; i >= cutoff; i--) {
        const v = Math.abs(this.trail[i]);
        this.assignment[v] = 0;
        this.levels[v] = 0;
        this.reasons[v] = 0;
      }
      this.trail.length = cutoff;
    }
    this.qhead = Math.min(this.qhead, this.trail.length);
    const distance = from - targetLevel;
    this.ctx.ops.backjumps++;
    this.ctx.ops.maxBackjumpDistance = Math.max(this.ctx.ops.maxBackjumpDistance, distance);
    this.ctx.ledger?.append('SAT_BACKJUMP', { fromLevel: from, toLevel: targetLevel, distance, trailLength: this.trail.length });
  }

  analyzeConflict(conflictClauseId: number): AnalysisResult {
    const currentLevel = this.decisionLevel;
    if (currentLevel === 0) throw new Error('Root conflict must not be passed to first-UIP analysis.');
    const seen = new Uint8Array(this.original.variables + 1);
    const learned: number[] = [0];
    let pathCount = 0;
    let trailIndex = this.trail.length - 1;
    let clause = this.clauses.get(conflictClauseId);
    if (!clause) throw new Error(`Missing conflict clause ${conflictClauseId}.`);
    let skipVariable = 0;
    let pivot = 0;

    this.ctx.ops.conflictsAnalyzed++;
    while (true) {
      for (const lit of clause.lits) {
        const v = Math.abs(lit);
        if (v === skipVariable || seen[v] || this.levels[v] === 0) continue;
        seen[v] = 1;
        this.bumpActivity(v);
        if (this.levels[v] === currentLevel) pathCount++;
        else learned.push(lit);
      }

      while (trailIndex >= 0) {
        pivot = this.trail[trailIndex--];
        if (seen[Math.abs(pivot)]) break;
      }
      if (!pivot || !seen[Math.abs(pivot)]) throw new Error('First-UIP analysis lost the current-level implication path.');

      const pivotVar = Math.abs(pivot);
      seen[pivotVar] = 0;
      pathCount--;
      if (pathCount <= 0) break;

      const reasonId = this.reasons[pivotVar];
      if (!reasonId) throw new Error('First-UIP analysis reached a decision before the UIP condition was satisfied.');
      const reason = this.clauses.get(reasonId);
      if (!reason) throw new Error(`Missing reason clause ${reasonId}.`);
      clause = reason;
      skipVariable = pivotVar;
    }

    learned[0] = -pivot;
    const dedup = new Map<number, number>();
    for (const lit of learned) {
      const v = Math.abs(lit);
      const existing = dedup.get(v);
      if (existing === undefined) dedup.set(v, lit);
      else if (existing !== lit) throw new Error('Conflict analysis produced a tautological learned clause.');
    }
    const asserting = learned[0];
    const tail = [...dedup.values()].filter(l => l !== asserting);
    tail.sort((a, b) => this.levels[Math.abs(b)] - this.levels[Math.abs(a)] || Math.abs(a) - Math.abs(b) || a - b);
    const normalizedLearned = [asserting, ...tail];

    let backjumpLevel = 0;
    for (let i = 1; i < normalizedLearned.length; i++) backjumpLevel = Math.max(backjumpLevel, this.levels[Math.abs(normalizedLearned[i])]);
    this.activityIncrement /= 0.95;
    if (this.activityIncrement > 1e100) this.rescaleActivity();

    return { learned: normalizedLearned, backjumpLevel, assertingLiteral: asserting, conflictClauseId };
  }

  private bumpActivity(variable: number) {
    this.activity[variable] += this.activityIncrement;
    if (this.activity[variable] > 1e100) this.rescaleActivity();
  }

  private rescaleActivity() {
    for (let v = 1; v <= this.original.variables; v++) this.activity[v] *= 1e-100;
    this.activityIncrement *= 1e-100;
  }

  learn(analysis: AnalysisResult): number {
    const proofDerivation = deriveRupHints(this.proofDatabase, analysis.learned, this.original.variables);
    if (!proofDerivation.ok) {
      throw new Error(`First-UIP clause failed independent RUP validation before insertion: ${proofDerivation.reason ?? 'unknown error'}`);
    }

    const id = this.nextClauseId++;
    const step: LratStep = { id, clause: analysis.learned.slice(), hints: proofDerivation.hints.slice() };
    this.lrat.push(step);
    this.proofDatabase.set(id, analysis.learned.slice());
    this.addClauseRecord(id, analysis.learned, true);
    this.ctx.ops.learnedNogoods++;
    this.ctx.ops.learnedLiterals += analysis.learned.length;
    this.ctx.ops.proofClauses++;
    this.ctx.ops.lratHints += proofDerivation.hints.length;

    this.ctx.ledger?.append('SAT_FIRST_UIP_LEARN', {
      clauseId: id,
      conflictClauseId: analysis.conflictClauseId,
      clause: analysis.learned,
      assertingLiteral: analysis.assertingLiteral,
      fromLevel: this.decisionLevel,
      backjumpLevel: analysis.backjumpLevel,
      lratHints: proofDerivation.hints
    });
    return id;
  }

  appendEmptyProof(): LratStep {
    const derivation = deriveRupHints(this.proofDatabase, [], this.original.variables);
    if (!derivation.ok) throw new Error(`Root UNSAT conflict did not produce a RUP empty clause: ${derivation.reason ?? 'unknown error'}`);
    const step: LratStep = { id: this.nextClauseId++, clause: [], hints: derivation.hints.slice() };
    this.lrat.push(step);
    this.proofDatabase.set(step.id, []);
    this.ctx.ops.proofClauses++;
    this.ctx.ops.lratHints += derivation.hints.length;
    this.ctx.ledger?.append('SAT_LRAT_EMPTY_CLAUSE', { clauseId: step.id, lratHints: step.hints });
    return step;
  }

  enqueueLearned(assertingLiteral: number, reasonId: number) {
    if (!this.enqueue(assertingLiteral, reasonId)) throw new Error('Learned asserting literal contradicts the backjumped assignment.');
  }

  chooseDecisionLiteral(): number {
    const directive = this.ctx.controller?.directive.value.sat;
    const activityWeight = directive?.activityWeight ?? 0.65;
    const shortWeight = directive?.shortClauseWeight ?? 0.55;
    let bestVariable = 0;
    let bestScore = -Infinity;
    for (let v = 1; v <= this.original.variables; v++) {
      if (this.assignment[v] !== 0) continue;
      const occurrences = this.positiveCount[v] + this.negativeCount[v];
      const score = activityWeight * this.activity[v] + shortWeight * Math.log1p(occurrences);
      if (score > bestScore || (score === bestScore && v < bestVariable)) {
        bestScore = score;
        bestVariable = v;
      }
    }
    if (!bestVariable) return 0;
    const bias = directive?.polarityBias ?? 0.5;
    const signed = this.positiveCount[bestVariable] - this.negativeCount[bestVariable] + (bias - 0.5) * Math.max(1, this.positiveCount[bestVariable] + this.negativeCount[bestVariable]);
    return signed >= 0 ? bestVariable : -bestVariable;
  }

  assignedCount(): number {
    let count = 0;
    for (let v = 1; v <= this.original.variables; v++) if (this.assignment[v] !== 0) count++;
    return count;
  }
}

export function solveSAT(request: SolveRequest, progress?: ProgressSink, cancelled?: () => boolean): SolveResult {
  const original = parseDimacs(request.input);
  const startedAt = performance.now();
  const ops = blankOps();
  const augmented = request.profile !== 'classical';
  const ledger = augmented ? new BinarySemanticLedger(request.replaySeed) : undefined;
  const controller = augmented ? new AugmentationController('sat', original.variables, request.replaySeed) : undefined;
  const ctx: RuntimeContext = {
    profile: request.profile,
    ops,
    ledger,
    controller,
    startedAt,
    maxNodes: request.limits?.maxNodes ?? 2_000_000,
    maxMillis: request.limits?.maxMillis ?? 30_000,
    progress,
    cancelled,
    lastProgressNode: 0
  };

  const prepared = prepareClauses(original, request.profile === 'hcc');
  if (request.profile === 'hcc') ops.hccCollapses += prepared.removed;
  ledger?.append('PROBLEM_COMPILED', {
    problem: 'sat', variables: original.variables, clauses: original.clauses.length,
    kernel: 'CDCL-FIRST-UIP', propagation: 'TWO-WATCHED-LITERALS', proofMode: 'LRAT-RUP'
  });
  if (request.profile === 'hcc') {
    ledger?.append('HCC_SOUND_REDUCTION', {
      kind: 'tautology-dedup-subsumption', removedClauses: prepared.removed,
      removedOriginalClauseIds: prepared.removedIds, remainingClauses: prepared.clauses.length
    });
  }

  const kernel = new CdclKernel(original, prepared.clauses, ctx);
  let stopped = false;
  let solution: Int8Array | undefined;
  let unsat = false;

  while (true) {
    if (shouldStop(ctx)) { stopped = true; break; }
    ops.searchNodes++;
    const conflict = kernel.propagate();
    if (conflict) {
      ledger?.append('SAT_CONFLICT', { clauseId: conflict, level: kernel.decisionLevel, trailLength: kernel.trail.length });
      if (kernel.decisionLevel === 0) {
        kernel.appendEmptyProof();
        unsat = true;
        break;
      }
      const analysis = kernel.analyzeConflict(conflict);
      const learnedId = kernel.learn(analysis);
      const fromLevel = kernel.decisionLevel;
      kernel.backtrack(analysis.backjumpLevel);
      if (request.profile === 'hcc' && fromLevel - analysis.backjumpLevel > 1) ops.hccCollapses++;
      kernel.enqueueLearned(analysis.assertingLiteral, learnedId);
    } else {
      const decisionLit = kernel.chooseDecisionLiteral();
      if (!decisionLit) { solution = kernel.assignment.slice(); break; }
      kernel.decide(decisionLit);
    }

    if (augmented && ops.searchNodes - ctx.lastProgressNode >= (controller?.directive.value.sat.propagationCadence ?? 64)) {
      ctx.lastProgressNode = ops.searchNodes;
      const assigned = kernel.assignedCount();
      observe(ctx, {
        step: ops.searchNodes,
        normalizedWork: Math.min(1, ops.searchNodes / ctx.maxNodes),
        stagnation: Math.min(1, kernel.decisionLevel / Math.max(1, original.variables)),
        contradiction: Math.min(1, ops.contradictions / Math.max(1, ops.searchNodes)),
        progressSignal: assigned / Math.max(1, original.variables),
        propagation: Math.min(1, ops.propagations / Math.max(1, ops.searchNodes * 3)),
        boundPressure: Math.min(1, ops.learnedNogoods / Math.max(1, original.clauses.length)),
        branchPressure: Math.min(1, ops.branches / Math.max(1, ops.searchNodes)),
        entropy: 1 - assigned / Math.max(1, original.variables)
      }, `SAT CDCL · node ${ops.searchNodes.toLocaleString()} · level ${kernel.decisionLevel} · learned ${ops.learnedNogoods.toLocaleString()}`, Math.min(0.98, assigned / Math.max(1, original.variables)));
    }
  }

  let status: SolveResult['status'];
  let verified = false;
  let verificationNote = '';
  let checks = 0;
  let assignment: boolean[] | undefined;
  let proof: SolveResult['proof'];

  if (solution) {
    status = 'SAT';
    const check = verifyAssignment(original, solution);
    verified = check.ok;
    checks = check.checks;
    verificationNote = verified ? 'Independent clause-by-clause SAT witness verification passed.' : 'Assignment failed independent verification.';
    assignment = Array.from(solution).slice(1).map(v => v === 1);
    ledger?.append('SAT_WITNESS_VERIFIED', { verified, checks });
  } else if (stopped) {
    status = 'UNKNOWN';
    verified = true;
    verificationNote = 'Stopping limit reached; no SAT/UNSAT claim is made and no partial LRAT trace is presented as a refutation.';
    ledger?.append('SEARCH_LIMIT_REACHED', { searchNodes: ops.searchNodes, durationMs: performance.now() - startedAt });
  } else if (unsat) {
    status = 'UNSAT';
    const proofCheck = verifyLratProof(original, kernel.lrat);
    ops.proofChecks = proofCheck.checks;
    checks = proofCheck.checks;
    verified = proofCheck.ok;
    verificationNote = proofCheck.ok
      ? `Independent LRAT-RUP checker accepted ${kernel.lrat.length.toLocaleString()} additions with ${proofCheck.hintChecks.toLocaleString()} explicit clause-id hints, ending in the empty clause.`
      : `UNSAT search completed, but independent LRAT verification failed: ${proofCheck.reason ?? 'unknown proof error'}`;
    proof = {
      format: 'LRAT-RUP',
      text: lratToText(kernel.lrat),
      dratText: lratToDrat(kernel.lrat),
      clauseCount: kernel.lrat.length,
      hintCount: kernel.lrat.reduce((sum, step) => sum + step.hints.length, 0),
      verified: proofCheck.ok,
      verifierChecks: proofCheck.checks,
      verifierPropagations: proofCheck.propagations,
      verifierHintChecks: proofCheck.hintChecks,
      finalEmptyClause: kernel.lrat.length > 0 && kernel.lrat[kernel.lrat.length - 1].clause.length === 0
    };
    ledger?.append('UNSAT_LRAT_PROOF_VERIFIED', {
      verified, clauses: kernel.lrat.length, hints: proofCheck.hintChecks,
      checks: proofCheck.checks, propagations: proofCheck.propagations
    });
  } else {
    status = 'INVALID';
    verificationNote = 'Internal SAT kernel terminated without a solution, limit, or root conflict.';
  }

  const durationMs = performance.now() - startedAt;
  return {
    problem: 'sat',
    profile: request.profile,
    status,
    verified,
    verificationNote,
    durationMs,
    inputScale: original.variables,
    operations: ops,
    assignment,
    proof,
    certificate: {
      kind: status === 'SAT' ? 'SAT witness' : status === 'UNSAT' ? 'LRAT-RUP refutation' : 'limit record',
      summary: verificationNote,
      checks
    },
    ledger: ledger?.snapshot(),
    finalHRM: controller?.state,
    directive: controller?.directive,
    reconstructionResidualMax: controller?.residualMax,
    satDiagnostics: {
      kernel: 'CDCL-FIRST-UIP',
      maxDecisionLevel: kernel.maxDecisionLevel,
      learnedClauses: ops.learnedNogoods,
      learnedLiterals: ops.learnedLiterals,
      backjumps: ops.backjumps,
      implicationEdges: ops.implicationEdges
    },
    notes: [
      'v0.3 SAT uses deterministic CDCL with two-watched-literal propagation, an explicit assignment trail/reason graph, first-UIP learning, and nonchronological backjumping.',
      'Every learned first-UIP clause is independently RUP-checked before it is inserted into the live solver database.',
      'Completed UNSAT runs emit LRAT-RUP with explicit positive clause-id hints; the same additions can also be exported as a DRAT-RUP trace.',
      'HCC may alter sound preprocessing, branch priorities, and collapse accounting, but it cannot bypass witness/proof verification.',
      'No polynomial-time complexity claim is made by the software.'
    ]
  };
}
