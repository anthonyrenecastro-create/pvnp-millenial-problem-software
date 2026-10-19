import type { SATInstance } from './types';

export interface RupVerification {
  ok: boolean;
  checks: number;
  propagations: number;
  failedClauseIndex?: number;
  reason?: string;
}

export interface LratStep {
  id: number;
  clause: number[];
  hints: number[];
}

export interface LratVerification {
  ok: boolean;
  checks: number;
  propagations: number;
  hintChecks: number;
  failedStepIndex?: number;
  reason?: string;
}

export interface RupHintDerivation {
  ok: boolean;
  hints: number[];
  checks: number;
  propagations: number;
  reason?: string;
}

function assignLiteral(lit: number, assignment: Int8Array): boolean {
  const variable = Math.abs(lit);
  const value = lit > 0 ? 1 : -1;
  const prior = assignment[variable];
  if (prior !== 0 && prior !== value) return false;
  assignment[variable] = value;
  return true;
}

function literalValue(lit: number, assignment: Int8Array): number {
  const v = assignment[Math.abs(lit)];
  if (v === 0) return 0;
  return (lit > 0 ? v === 1 : v === -1) ? 1 : -1;
}

function evaluateClause(clause: number[], assignment: Int8Array): { satisfied: boolean; unassigned: number; last: number; checks: number } {
  let unassigned = 0;
  let last = 0;
  let checks = 0;
  const unique = new Set<number>();
  for (const lit of clause) {
    if (unique.has(lit)) continue;
    unique.add(lit);
    checks++;
    const value = literalValue(lit, assignment);
    if (value === 1) return { satisfied: true, unassigned: 0, last: 0, checks };
    if (value === 0) { unassigned++; last = lit; }
  }
  return { satisfied: false, unassigned, last, checks };
}

/**
 * RUP check: F |- C when unit propagation on F under negated C reaches conflict.
 * This checker intentionally shares no state with the SAT search implementation.
 */
function rupConflict(clauses: number[][], candidate: number[], variables: number): { conflict: boolean; checks: number; propagations: number } {
  const assignment = new Int8Array(variables + 1);
  let checks = 0;
  let propagations = 0;

  for (const lit of candidate) {
    if (!assignLiteral(-lit, assignment)) return { conflict: true, checks: checks + 1, propagations };
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const clause of clauses) {
      const evaluated = evaluateClause(clause, assignment);
      checks += evaluated.checks;
      if (evaluated.satisfied) continue;
      if (evaluated.unassigned === 0) return { conflict: true, checks, propagations };
      if (evaluated.unassigned === 1) {
        if (!assignLiteral(evaluated.last, assignment)) return { conflict: true, checks, propagations };
        propagations++;
        changed = true;
      }
    }
  }
  return { conflict: false, checks, propagations };
}

export function verifyRupProof(instance: SATInstance, proof: number[][]): RupVerification {
  const database = instance.clauses.map(c => c.slice());
  let checks = 0;
  let propagations = 0;
  for (let i = 0; i < proof.length; i++) {
    const clause = proof[i];
    const check = rupConflict(database, clause, instance.variables);
    checks += check.checks;
    propagations += check.propagations;
    if (!check.conflict) {
      return { ok: false, checks, propagations, failedClauseIndex: i, reason: `Clause ${i + 1} is not RUP.` };
    }
    database.push(clause.slice());
  }
  const finalEmptyClause = proof.length > 0 && proof[proof.length - 1].length === 0;
  if (!finalEmptyClause) return { ok: false, checks, propagations, reason: 'Proof does not terminate with the empty clause.' };
  return { ok: true, checks, propagations };
}

/**
 * Derive an LRAT-compatible RUP hint chain by deterministic full-database unit
 * propagation. The returned clause ids are ordered exactly as the checker must
 * replay them: zero or more unit clauses followed by a conflicting clause.
 */
export function deriveRupHints(
  database: ReadonlyMap<number, readonly number[]>,
  candidate: number[],
  variables: number
): RupHintDerivation {
  const assignment = new Int8Array(variables + 1);
  let checks = 0;
  let propagations = 0;
  const hints: number[] = [];

  for (const lit of candidate) {
    if (!assignLiteral(-lit, assignment)) {
      return { ok: false, hints, checks, propagations, reason: 'Candidate assumptions are internally contradictory; tautological learned clauses are not emitted.' };
    }
  }

  const entries = [...database.entries()].sort((a, b) => a[0] - b[0]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [id, clause] of entries) {
      const evaluated = evaluateClause([...clause], assignment);
      checks += evaluated.checks;
      if (evaluated.satisfied) continue;
      if (evaluated.unassigned === 0) {
        hints.push(id);
        return { ok: true, hints, checks, propagations };
      }
      if (evaluated.unassigned === 1) {
        if (!assignLiteral(evaluated.last, assignment)) {
          hints.push(id);
          return { ok: true, hints, checks, propagations };
        }
        hints.push(id);
        propagations++;
        changed = true;
      }
    }
  }

  return { ok: false, hints, checks, propagations, reason: 'Full unit propagation did not derive a conflict.' };
}

/**
 * Independent LRAT-RUP checker. It does not trust solver trail/reason state.
 * Each addition is verified using only the original clauses, previous proof
 * additions, and the explicit positive clause-id hint sequence on that line.
 */
export function verifyLratProof(instance: SATInstance, proof: LratStep[]): LratVerification {
  const database = new Map<number, number[]>();
  for (let i = 0; i < instance.clauses.length; i++) database.set(i + 1, instance.clauses[i].slice());

  let checks = 0;
  let propagations = 0;
  let hintChecks = 0;
  let previousId = instance.clauses.length;

  for (let stepIndex = 0; stepIndex < proof.length; stepIndex++) {
    const step = proof[stepIndex];
    if (!Number.isInteger(step.id) || step.id <= previousId || database.has(step.id)) {
      return { ok: false, checks, propagations, hintChecks, failedStepIndex: stepIndex, reason: `LRAT clause id ${step.id} is not strictly increasing and fresh.` };
    }

    const assignment = new Int8Array(instance.variables + 1);
    for (const lit of step.clause) {
      if (!assignLiteral(-lit, assignment)) {
        return { ok: false, checks, propagations, hintChecks, failedStepIndex: stepIndex, reason: `LRAT step ${step.id} is tautological; this proof format intentionally emits only non-tautological RUP additions.` };
      }
    }

    let conflicted = false;
    for (let h = 0; h < step.hints.length; h++) {
      const hintId = step.hints[h];
      hintChecks++;
      const clause = database.get(hintId);
      if (!clause) {
        return { ok: false, checks, propagations, hintChecks, failedStepIndex: stepIndex, reason: `LRAT step ${step.id} references missing hint clause ${hintId}.` };
      }
      const evaluated = evaluateClause(clause, assignment);
      checks += evaluated.checks;
      if (evaluated.satisfied) {
        return { ok: false, checks, propagations, hintChecks, failedStepIndex: stepIndex, reason: `Hint ${hintId} is satisfied rather than unit/conflicting at LRAT step ${step.id}.` };
      }
      if (evaluated.unassigned === 0) {
        if (h !== step.hints.length - 1) {
          return { ok: false, checks, propagations, hintChecks, failedStepIndex: stepIndex, reason: `Conflict occurred before the end of the hint chain at LRAT step ${step.id}.` };
        }
        conflicted = true;
        break;
      }
      if (evaluated.unassigned !== 1) {
        return { ok: false, checks, propagations, hintChecks, failedStepIndex: stepIndex, reason: `Hint ${hintId} is not unit at LRAT step ${step.id}.` };
      }
      if (!assignLiteral(evaluated.last, assignment)) {
        if (h !== step.hints.length - 1) {
          return { ok: false, checks, propagations, hintChecks, failedStepIndex: stepIndex, reason: `Propagation conflict occurred before the end of the hint chain at LRAT step ${step.id}.` };
        }
        conflicted = true;
        break;
      }
      propagations++;
    }

    if (!conflicted) {
      return { ok: false, checks, propagations, hintChecks, failedStepIndex: stepIndex, reason: `LRAT step ${step.id} did not finish in a conflict.` };
    }

    database.set(step.id, step.clause.slice());
    previousId = step.id;
  }

  const finalEmptyClause = proof.length > 0 && proof[proof.length - 1].clause.length === 0;
  if (!finalEmptyClause) return { ok: false, checks, propagations, hintChecks, reason: 'LRAT proof does not terminate with the empty clause.' };
  return { ok: true, checks, propagations, hintChecks };
}

export function proofToDrat(proof: number[][]): string {
  return proof.map(clause => `${clause.join(' ')}${clause.length ? ' ' : ''}0`).join('\n') + (proof.length ? '\n' : '');
}

export function lratToText(proof: LratStep[]): string {
  return proof.map(step => {
    const clausePart = step.clause.length ? `${step.clause.join(' ')} ` : '';
    const hintPart = step.hints.length ? `${step.hints.join(' ')} ` : '';
    return `${step.id} ${clausePart}0 ${hintPart}0`;
  }).join('\n') + (proof.length ? '\n' : '');
}

export function lratToDrat(proof: LratStep[]): string {
  return proofToDrat(proof.map(step => step.clause));
}

export function parseLratText(text: string): LratStep[] {
  const steps: LratStep[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('c')) continue;
    const tokens = line.split(/\s+/).map(Number);
    if (tokens.some(x => !Number.isInteger(x))) throw new Error(`Invalid LRAT line: ${line}`);
    const id = tokens[0];
    if (!id || id < 1) throw new Error(`Invalid LRAT clause id: ${tokens[0]}`);
    const firstZero = tokens.indexOf(0, 1);
    if (firstZero < 0) throw new Error(`LRAT line ${id} is missing the clause terminator.`);
    const secondZero = tokens.indexOf(0, firstZero + 1);
    if (secondZero < 0) throw new Error(`LRAT line ${id} is missing the hint terminator.`);
    if (secondZero !== tokens.length - 1) throw new Error(`LRAT line ${id} has trailing tokens after the hint terminator.`);
    const clause = tokens.slice(1, firstZero);
    const hints = tokens.slice(firstZero + 1, secondZero);
    if (hints.some(h => h <= 0)) throw new Error(`LRAT-RUP line ${id} contains a non-positive hint id.`);
    steps.push({ id, clause, hints });
  }
  return steps;
}
