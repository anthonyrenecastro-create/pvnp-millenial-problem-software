export type ProblemKind = 'sat' | 'tsp';
export type Profile = 'classical' | 'hrm' | 'hcc';

export interface ConstraintTelemetry {
  step: number;
  normalizedWork: number;
  stagnation: number;
  contradiction: number;
  progressSignal: number;
  propagation: number;
  boundPressure: number;
  branchPressure: number;
  entropy: number;
}

export interface HRMState {
  step: number;
  field: { phi: number[] };
  geometry: { ringWeights: number[]; stress: number };
  topology: { nodes: number; edges: [number, number][]; version: number };
  memory: { values: number[] };
  cognition: { values: number[]; residual: number };
  hierarchy: { regions: number[] };
  resources: { pressure: number; workUsed: number; budget: number };
}

export interface HRMTransitionReport {
  state: HRMState;
  residualMax: number;
  correctionsL1: number;
  contributions: Record<string, number>;
}

export interface ConstraintDirectiveValue {
  sat: {
    activityWeight: number;
    shortClauseWeight: number;
    polarityBias: number;
    propagationCadence: number;
    pureLiteralPass: boolean;
    subsumptionPass: boolean;
  };
  tsp: {
    nearestEdgeWeight: number;
    incumbentWeight: number;
    lowerBoundLevel: 1 | 2 | 3;
    heldKarpIterations: number;
    localImprovePasses: number;
  };
  hcc: {
    collapseAggression: number;
    certificateCadence: number;
  };
}

export interface HieroObject {
  identity: 'constraint-search-directive';
  value: ConstraintDirectiveValue;
  category: 'constraint_control';
  context: {
    problem: ProblemKind;
    scale: number;
    replaySeed: string;
  };
  behavior: Array<'COUPLE' | 'BIND' | 'INHIBIT' | 'PROJECT' | 'PROPAGATE' | 'COLLAPSE' | 'CERTIFY'>;
  state: 'valid' | 'invalid';
  representation: 'hierocode-json-v2';
  validationErrors: string[];
}

export interface LedgerEvent {
  index: number;
  type: string;
  timestampLogical: number;
  payload: unknown;
  prevHash: string;
  hash: string;
}

export interface LedgerSnapshot {
  replaySeed: string;
  head: string;
  events: LedgerEvent[];
}

export interface SATInstance {
  variables: number;
  clauses: number[][];
}

export interface TSPInstance {
  name: string;
  coordinates: Array<{ x: number; y: number }>;
  distances: number[][];
}

export interface SolveOperations {
  searchNodes: number;
  branches: number;
  propagations: number;
  contradictions: number;
  learnedNogoods: number;
  learnedLiterals: number;
  conflictsAnalyzed: number;
  backjumps: number;
  maxBackjumpDistance: number;
  watchedLiteralInspections: number;
  implicationEdges: number;
  lratHints: number;
  hccCollapses: number;
  boundEvaluations: number;
  mstEvaluations: number;
  oneTreeEvaluations: number;
  proofClauses: number;
  proofChecks: number;
  tourImprovements: number;
  primitiveOps: number;
}

export interface PortableProof {
  format: 'DRAT-RUP' | 'LRAT-RUP';
  text: string;
  dratText?: string;
  clauseCount: number;
  hintCount?: number;
  verified: boolean;
  verifierChecks: number;
  verifierPropagations: number;
  verifierHintChecks?: number;
  finalEmptyClause: boolean;
}

export interface SolveResult {
  problem: ProblemKind;
  profile: Profile;
  status: 'SAT' | 'UNSAT' | 'OPTIMAL' | 'UNKNOWN' | 'INVALID';
  verified: boolean;
  verificationNote: string;
  durationMs: number;
  inputScale: number;
  operations: SolveOperations;
  assignment?: boolean[];
  tour?: number[];
  tourCost?: number;
  certificate?: {
    kind: string;
    summary: string;
    checks: number;
  };
  proof?: PortableProof;
  ledger?: LedgerSnapshot;
  finalHRM?: HRMState;
  directive?: HieroObject;
  reconstructionResidualMax?: number;
  satDiagnostics?: {
    kernel: 'DPLL-RUP' | 'CDCL-FIRST-UIP';
    maxDecisionLevel: number;
    learnedClauses: number;
    learnedLiterals: number;
    backjumps: number;
    implicationEdges: number;
  };
  notes: string[];
}

export interface SolveRequest {
  problem: ProblemKind;
  profile: Profile;
  input: string;
  replaySeed: string;
  limits?: {
    maxNodes?: number;
    maxMillis?: number;
  };
}

export interface BenchmarkPoint {
  family: string;
  size: number;
  profile: Profile;
  primitiveOps: number;
  durationMs: number;
  status: string;
  verified: boolean;
}

export interface BenchmarkSeries {
  problem: ProblemKind;
  families: string[];
  points: BenchmarkPoint[];
  fits: Array<{
    family: string;
    profile: Profile;
    polynomialExponent: number | null;
    exponentialRate: number | null;
    samples: number;
  }>;
  caution: string;
}

export type WorkerIn =
  | { type: 'solve'; request: SolveRequest }
  | { type: 'benchmark'; problem: ProblemKind; replaySeed: string }
  | { type: 'cancel' };

export type WorkerOut =
  | { type: 'progress'; message: string; fraction: number; hrm?: HRMState; directive?: HieroObject }
  | { type: 'result'; result: SolveResult }
  | { type: 'benchmarkResult'; result: BenchmarkSeries }
  | { type: 'error'; error: string };
