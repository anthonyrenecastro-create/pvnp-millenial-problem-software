import { useEffect, useMemo, useRef, useState } from 'react';
import type { BenchmarkSeries, HRMState, HieroObject, ProblemKind, Profile, SolveResult, WorkerOut } from './types';
import { parseDimacs, parseTsp } from './problems';
import Chatbot from './Chatbot';

const SAT_SAMPLE = `c Small satisfiable example\np cnf 6 9\n1 2 -3 0\n-1 3 4 0\n2 -4 5 0\n-2 -5 6 0\n3 -5 -6 0\n-3 4 6 0\n1 -4 -6 0\n-1 -2 5 0\n2 3 6 0`;
const TSP_SAMPLE = `NAME: HCC-DEMO\nTYPE: TSP\nDIMENSION: 9\nEDGE_WEIGHT_TYPE: EUC_2D\nNODE_COORD_SECTION\n1 10 10\n2 25 8\n3 40 14\n4 48 30\n5 39 47\n6 22 52\n7 8 40\n8 5 24\n9 26 28\nEOF`;

const profileLabels: Record<Profile, string> = {
  classical: 'Classical exact control',
  hrm: 'HRM + Hieromath + Ledger',
  hcc: 'HCC experimental exact mode'
};

function Metric({ label, value }: { label: string; value: string | number }) {
  return <div className="metric"><span>{label}</span><strong>{value}</strong></div>;
}

function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

function FieldBars({ state }: { state?: HRMState }) {
  if (!state) return <div className="empty-mini">The HRM manifold is inactive in the classical control.</div>;
  return <div className="field-grid">{state.field.phi.map((v, i) => <div className="field-cell" key={i} title={`Φ${i + 1}: ${v.toFixed(4)}`}><div className="field-zero"/><div className={`field-bar ${v < 0 ? 'negative' : ''}`} style={{height: `${Math.max(2, Math.abs(v) * 47)}%`, bottom: v >= 0 ? '50%' : undefined, top: v < 0 ? '50%' : undefined}}/><span>{i + 1}</span></div>)}</div>;
}

function DirectivePanel({ directive, problem }: { directive?: HieroObject; problem: ProblemKind }) {
  if (!directive) return <div className="empty-mini">No semantic compiler directives in classical mode.</div>;
  const d = directive.value;
  if (problem === 'sat') return <div className="directive-grid">
    <div><span>Activity weight</span><strong>{d.sat.activityWeight.toFixed(3)}</strong></div>
    <div><span>Short clause</span><strong>{d.sat.shortClauseWeight.toFixed(3)}</strong></div>
    <div><span>Polarity bias</span><strong>{d.sat.polarityBias.toFixed(3)}</strong></div>
    <div><span>Propagate cadence</span><strong>{d.sat.propagationCadence}</strong></div>
    <div><span>Pure literal pass</span><strong>{d.sat.pureLiteralPass ? 'ON' : 'OFF'}</strong></div>
    <div><span>Subsumption pass</span><strong>{d.sat.subsumptionPass ? 'ON' : 'OFF'}</strong></div>
    <div><span>Collapse aggression</span><strong>{d.hcc.collapseAggression.toFixed(3)}</strong></div>
    <div><span>Certificate cadence</span><strong>{d.hcc.certificateCadence}</strong></div>
  </div>;
  return <div className="directive-grid">
    <div><span>Nearest-edge weight</span><strong>{d.tsp.nearestEdgeWeight.toFixed(3)}</strong></div>
    <div><span>Incumbent weight</span><strong>{d.tsp.incumbentWeight.toFixed(3)}</strong></div>
    <div><span>Lower bound</span><strong>L{d.tsp.lowerBoundLevel} · 1-tree</strong></div>
    <div><span>HK iterations</span><strong>{d.tsp.heldKarpIterations}</strong></div>
    <div><span>2-opt passes</span><strong>{d.tsp.localImprovePasses}</strong></div>
    <div><span>Collapse aggression</span><strong>{d.hcc.collapseAggression.toFixed(3)}</strong></div>
    <div><span>Certificate cadence</span><strong>{d.hcc.certificateCadence}</strong></div>
  </div>;
}

function BenchmarkView({ data }: { data?: BenchmarkSeries }) {
  if (!data) return <div className="empty-result">Run the scaling sweep to compare matched classical, HRM, and HCC executions.</div>;
  return <>
    <div className="fit-grid">{data.fits.map(f => <div className="fit-card" key={`${f.family}:${f.profile}`}><span>{f.family} · {profileLabels[f.profile]}</span><strong>poly slope {f.polynomialExponent?.toFixed(2) ?? '—'}</strong><small>exp rate {f.exponentialRate?.toFixed(3) ?? '—'} · {f.samples} completed sizes</small></div>)}</div>
    <div className="table-wrap"><table><thead><tr><th>Family</th><th>Size</th><th>Profile</th><th>Primitive ops</th><th>Time</th><th>Status</th></tr></thead><tbody>{data.points.map((p, i) => <tr key={i}><td>{p.family}</td><td>{p.size}</td><td>{p.profile}</td><td>{p.primitiveOps.toLocaleString()}</td><td>{p.durationMs.toFixed(1)} ms</td><td>{p.status}{p.verified ? ' ✓' : ''}</td></tr>)}</tbody></table></div>
    <p className="caution">Families: {data.families.join(' · ')}</p>
    <p className="caution">{data.caution}</p>
  </>;
}

export default function App() {
  const [problem, setProblem] = useState<ProblemKind>('sat');
  const [input, setInput] = useState(SAT_SAMPLE);
  const [profile, setProfile] = useState<Profile>('hcc');
  const [seed, setSeed] = useState('axiom-zeta-hcc-001');
  const [running, setRunning] = useState(false);
  const [benchmarking, setBenchmarking] = useState(false);
  const [status, setStatus] = useState('Ready.');
  const [fraction, setFraction] = useState(0);
  const [liveHrm, setLiveHrm] = useState<HRMState>();
  const [liveDirective, setLiveDirective] = useState<HieroObject>();
  const [result, setResult] = useState<SolveResult>();
  const [benchmark, setBenchmark] = useState<BenchmarkSeries>();
  const [error, setError] = useState('');
  const workerRef = useRef<Worker>();

  const meta = useMemo(() => {
    try {
      if (problem === 'sat') {
        const x = parseDimacs(input);
        return { valid: true, primary: `${x.variables} variables`, secondary: `${x.clauses.length} clauses` };
      }
      const x = parseTsp(input);
      return { valid: true, primary: `${x.coordinates.length} cities`, secondary: x.name };
    } catch (e) {
      return { valid: false, primary: 'Invalid input', secondary: e instanceof Error ? e.message : String(e) };
    }
  }, [problem, input]);

  useEffect(() => () => workerRef.current?.terminate(), []);

  const switchProblem = (next: ProblemKind) => {
    if (running || benchmarking) return;
    setProblem(next);
    setInput(next === 'sat' ? SAT_SAMPLE : TSP_SAMPLE);
    setResult(undefined); setBenchmark(undefined); setLiveHrm(undefined); setLiveDirective(undefined); setError(''); setStatus('Ready.');
  };

  const stop = () => {
    workerRef.current?.postMessage({ type: 'cancel' });
    workerRef.current?.terminate(); workerRef.current = undefined;
    setRunning(false); setBenchmarking(false); setStatus('Cancelled.');
  };

  const attachWorker = (worker: Worker) => {
    workerRef.current = worker;
    worker.onmessage = (event: MessageEvent<WorkerOut>) => {
      const msg = event.data;
      if (msg.type === 'progress') {
        setStatus(msg.message); setFraction(msg.fraction);
        if (msg.hrm) setLiveHrm(msg.hrm); if (msg.directive) setLiveDirective(msg.directive);
      } else if (msg.type === 'result') {
        setResult(msg.result); setLiveHrm(msg.result.finalHRM); setLiveDirective(msg.result.directive); setFraction(1);
        setStatus(`${msg.result.status}${msg.result.verified ? ' · verification passed' : ''}`); setRunning(false); worker.terminate(); workerRef.current = undefined;
      } else if (msg.type === 'benchmarkResult') {
        setBenchmark(msg.result); setFraction(1); setStatus('Scaling sweep complete.'); setBenchmarking(false); worker.terminate(); workerRef.current = undefined;
      } else if (msg.type === 'error') {
        setError(msg.error); setStatus('Run failed.'); setRunning(false); setBenchmarking(false); worker.terminate(); workerRef.current = undefined;
      }
    };
    worker.onerror = e => { setError(e.message || 'Worker failed.'); setRunning(false); setBenchmarking(false); worker.terminate(); workerRef.current = undefined; };
  };

  const run = () => {
    if (!meta.valid || running || benchmarking) return;
    setRunning(true); setResult(undefined); setError(''); setFraction(0); setLiveHrm(undefined); setLiveDirective(undefined); setStatus('Compiling constraint manifold…');
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }); attachWorker(worker);
    worker.postMessage({ type: 'solve', request: { problem, profile, input, replaySeed: seed.trim() || 'default-seed', limits: { maxMillis: 30000 } } });
  };

  const runBenchmark = () => {
    if (running || benchmarking) return;
    setBenchmarking(true); setBenchmark(undefined); setError(''); setFraction(0); setStatus('Preparing adversarial matched suite…');
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }); attachWorker(worker);
    worker.postMessage({ type: 'benchmark', problem, replaySeed: seed.trim() || 'default-seed' });
  };

  const opTotal = result ? result.operations.primitiveOps + result.operations.searchNodes : 0;

  return <main className="app-shell">
    <header className="hero">
      <div><div className="eyebrow">Axiom Zeta · Complexity Research Workbench</div><h1>Hieromorphic Constraint Collapse Lab</h1><p>One exact constraint-manifold engine for SAT and TSP, built to test—not assume—the hypothesis that HRM + Hieromathematics can change practical scaling.</p></div>
      <div className="hero-badge"><span>HCC v0.3</span> CDCL + LRAT exact mode</div>
    </header>

    <section className="truth-banner"><strong>Research boundary:</strong> this software does not claim P = NP or guaranteed polynomial time. Every solved witness is checked, every exact prune must be logically or mathematically admissible, and incomplete runs return <code>UNKNOWN</code>.</section>

    <section className="control-card">
      <div className="tabs"><button className={problem === 'sat' ? 'active' : ''} onClick={() => switchProblem('sat')}>SAT · DIMACS CNF</button><button className={problem === 'tsp' ? 'active' : ''} onClick={() => switchProblem('tsp')}>TSP · coordinates / TSPLIB</button></div>
      <div className="input-block wide"><label htmlFor="problem-input">Problem instance</label><textarea id="problem-input" value={input} onChange={(e: { target: { value: string } }) => setInput(e.target.value)} rows={12} spellCheck={false} disabled={running || benchmarking}/><div className={`input-meta ${!meta.valid ? 'bad' : ''}`}><span>{meta.primary}</span><span>{meta.secondary}</span></div></div>
      <div className="select-row"><div className="input-block"><label>Execution profile</label><select value={profile} onChange={(e: { target: { value: string } }) => setProfile(e.target.value as Profile)} disabled={running || benchmarking}>{Object.entries(profileLabels).map(([k,v]) => <option key={k} value={k}>{v}</option>)}</select></div><div className="input-block"><label>Replay seed</label><input value={seed} onChange={(e: { target: { value: string } }) => setSeed(e.target.value)} disabled={running || benchmarking}/></div></div>
      <div className="run-row"><button className="primary" onClick={run} disabled={!meta.valid || running || benchmarking}>{running ? 'Solving…' : `Solve ${problem.toUpperCase()} exactly`}</button><button className="secondary" onClick={runBenchmark} disabled={running || benchmarking}>{benchmarking ? 'Benchmarking…' : 'Run adversarial suite'}</button>{(running || benchmarking) && <button className="secondary danger-button" onClick={stop}>Cancel</button>}<div className="progress-wrap"><div className="progress-track"><div className="progress-bar" style={{width: `${Math.round(fraction*100)}%`}}/></div><span>{status}</span></div></div>
      {error && <div className="error-box">{error}</div>}
    </section>

    <section className="dashboard-grid">
      <article className="panel"><div className="panel-title"><div><span className="kicker">Dynamical computer</span><h2>HRM state</h2></div><span className="state-pill">step {liveHrm?.step ?? 0}</span></div><FieldBars state={liveHrm}/><div className="mini-metrics"><Metric label="Geometry stress" value={liveHrm?.geometry.stress.toFixed(4) ?? '—'}/><Metric label="Cognitive residual" value={liveHrm?.cognition.residual.toFixed(4) ?? '—'}/><Metric label="Resource pressure" value={liveHrm?.resources.pressure.toFixed(4) ?? '—'}/></div></article>
      <article className="panel"><div className="panel-title"><div><span className="kicker">Semantic compiler</span><h2>Hieromathematics</h2></div><span className={`state-pill ${liveDirective?.state === 'invalid' ? 'danger' : ''}`}>{liveDirective?.state ?? 'inactive'}</span></div><DirectivePanel directive={liveDirective} problem={problem}/><p className="panel-note">COUPLE · BIND · INHIBIT · PROJECT · PROPAGATE · COLLAPSE · CERTIFY. HCC may remove a state only when the reduction is sound or the lower bound is admissible.</p></article>
    </section>

    <section className="panel results-panel"><div className="panel-title"><div><span className="kicker">Exact execution + verification</span><h2>Run result</h2></div>{result && <span className={`state-pill ${result.status === 'UNKNOWN' ? 'warning' : result.verified ? 'success' : 'danger'}`}>{result.status}</span>}</div>{!result ? <div className="empty-result">Solve an instance to populate the exact result, operation counts, certificate summary, and Binary Semantic Ledger head.</div> : <>
      <div className="result-metrics"><Metric label="Wall time" value={`${result.durationMs.toFixed(2)} ms`}/><Metric label="Search nodes" value={result.operations.searchNodes.toLocaleString()}/><Metric label="Primitive work" value={opTotal.toLocaleString()}/><Metric label="Branches" value={result.operations.branches.toLocaleString()}/><Metric label="Propagations" value={result.operations.propagations.toLocaleString()}/><Metric label="Conflicts analyzed" value={result.operations.conflictsAnalyzed.toLocaleString()}/><Metric label="Learned clauses" value={result.operations.learnedNogoods.toLocaleString()}/><Metric label="Backjumps" value={result.operations.backjumps.toLocaleString()}/><Metric label="Max jump" value={result.operations.maxBackjumpDistance.toLocaleString()}/><Metric label="Watch inspections" value={result.operations.watchedLiteralInspections.toLocaleString()}/><Metric label="Implication edges" value={result.operations.implicationEdges.toLocaleString()}/><Metric label="HCC collapses" value={result.operations.hccCollapses.toLocaleString()}/><Metric label="Bound evals" value={result.operations.boundEvaluations.toLocaleString()}/><Metric label="1-tree evals" value={result.operations.oneTreeEvaluations.toLocaleString()}/><Metric label="Proof clauses" value={result.operations.proofClauses.toLocaleString()}/></div>
      {result.problem === 'sat' && result.assignment && <div className="solution-box"><span>SAT witness</span><code>{result.assignment.map((v,i) => `${v ? '' : '-'}${i+1}`).join(' ')}</code></div>}
      {result.problem === 'tsp' && result.tour && <div className="solution-box"><span>Best tour · cost {result.tourCost?.toFixed(6)}</span><code>{result.tour.map(x => x + 1).join(' → ')} → {result.tour[0] + 1}</code></div>}
      <div className="certificate"><span>{result.certificate?.kind ?? 'Verification'}</span><p>{result.verificationNote}</p>{result.proof && <><p><strong>{result.proof.format}</strong> · {result.proof.clauseCount.toLocaleString()} clauses · {(result.proof.hintCount ?? 0).toLocaleString()} hints · {result.proof.verifierChecks.toLocaleString()} independent literal checks</p><div className="proof-actions"><button className="secondary" onClick={() => downloadText('hcc-unsat-proof.lrat', result.proof!.text)}>Export .lrat proof</button>{result.proof.dratText && <button className="secondary" onClick={() => downloadText('hcc-unsat-proof.drat', result.proof!.dratText!)}>Export .drat projection</button>}</div></>}</div>
      {result.ledger && <div className="ledger-head"><span>Binary Semantic Ledger head</span><code>{result.ledger.head}</code><small>{result.ledger.events.length.toLocaleString()} deterministic events · FNV-1a replay checksum, not cryptographic authentication.</small></div>}
      <div className="notes">{result.notes.map((n,i) => <p key={i}>• {n}</p>)}</div>
    </>}</section>

    <section className="panel benchmark-panel"><div className="panel-title"><div><span className="kicker">Complexity laboratory</span><h2>Adversarial scaling suite</h2></div><span className="state-pill">empirical only</span></div><BenchmarkView data={benchmark}/></section>
    <footer>Goal: discover and formalize genuinely structure-preserving reductions. Success is measured by exactness, replayability, adversarial scaling, and eventually proof—not by a fast demo instance.</footer>
    <Chatbot />
  </main>;
}
