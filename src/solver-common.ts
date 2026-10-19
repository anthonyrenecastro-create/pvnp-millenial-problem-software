import { AugmentationController } from './augmentation';
import { BinarySemanticLedger } from './ledger';
import type { ConstraintTelemetry, HRMState, HieroObject, Profile, SolveOperations } from './types';

export type ProgressSink = (message: string, fraction: number, hrm?: HRMState, directive?: HieroObject) => void;

export interface RuntimeContext {
  profile: Profile;
  ops: SolveOperations;
  ledger?: BinarySemanticLedger;
  controller?: AugmentationController;
  startedAt: number;
  maxNodes: number;
  maxMillis: number;
  progress?: ProgressSink;
  cancelled?: () => boolean;
  lastProgressNode: number;
}

export function blankOps(): SolveOperations {
  return {
    searchNodes: 0, branches: 0, propagations: 0, contradictions: 0, learnedNogoods: 0,
    learnedLiterals: 0, conflictsAnalyzed: 0, backjumps: 0, maxBackjumpDistance: 0,
    watchedLiteralInspections: 0, implicationEdges: 0, lratHints: 0, hccCollapses: 0, boundEvaluations: 0, mstEvaluations: 0, oneTreeEvaluations: 0,
    proofClauses: 0, proofChecks: 0, tourImprovements: 0, primitiveOps: 0
  };
}

export function shouldStop(ctx: RuntimeContext): boolean {
  if (ctx.cancelled?.()) throw new Error('Cancelled');
  return ctx.ops.searchNodes >= ctx.maxNodes || performance.now() - ctx.startedAt >= ctx.maxMillis;
}

export function observe(ctx: RuntimeContext, telemetry: ConstraintTelemetry, message: string, fraction: number) {
  if (ctx.controller && ctx.ledger) {
    const report = ctx.controller.observe(telemetry);
    ctx.ledger.append('HRM_TRANSITION', {
      step: report.state.step,
      telemetry,
      contributions: report.contributions,
      correctionsL1: report.correctionsL1,
      reconstructionResidualMax: report.residualMax,
      state: report.state
    });
    ctx.ledger.append(report.state.step && ctx.controller.directive.state === 'valid' ? 'HIEROCODE_COMMIT' : 'HIEROCODE_REJECT', ctx.controller.directive);
  }
  ctx.progress?.(message, Math.max(0, Math.min(0.99, fraction)), ctx.controller?.state, ctx.controller?.directive);
}
