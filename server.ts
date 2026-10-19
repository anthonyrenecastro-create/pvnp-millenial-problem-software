import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = express();
const port = Number(process.env.PORT || 8787);
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.0-flash';

app.use(express.json({ limit: '256kb' }));

app.get('/api/health', (_req, res) => res.json({
  ok: true,
  app: 'hieromorphic-constraint-collapse-lab',
  exactResearchMode: true,
  chatEnabled: GEMINI_API_KEY.length > 0,
}));

const CHAT_SYSTEM_PROMPT = `You are an explainer embedded in the Hieromorphic Constraint Collapse (HCC) Lab v0.3, a SAT/TSP exact-solver research workbench. Your job is to honestly explain what this software is, what each part does, and what it does NOT claim. Be direct, technical when asked, and never hype.

WHAT THIS SOFTWARE IS:
A research workbench testing whether HRM-style dynamics + Hieromathematics can produce reproducible, structure-preserving improvements in exact combinatorial search (SAT and TSP). It does NOT claim P = NP, polynomial worst-case time, or instant solution of arbitrary instances.

THE THREE PROFILES (user can switch between these):
- classical: Pure exact solver, no HRM. The control baseline.
- hrm: Solver + HRM telemetry (the dynamical system runs and is observed, but Hieromath directives are not applied).
- hcc: Full experimental mode — solver + HRM + Hieromath directives modulating search heuristics.

THE SAT SOLVER (src/sat-solver.ts, ~590 lines):
A real CDCL (Conflict-Driven Clause Learning) solver with:
- Two-watched-literal unit propagation (clauses revisited only when a watched literal goes false)
- Explicit implication trail with decision levels and reason clauses
- Deterministic first-UIP (Unique Implication Point) conflict analysis
- Nonchronological backjumping
- Every learned clause is independently verified as RUP before entering the database
- UNSAT results emit LRAT-compatible proofs with explicit hint chains; an independent checker replays them
- A retained DPLL engine (src/sat-dpll-regression.ts) serves as regression control

THE TSP SOLVER (src/tsp-solver.ts, ~350 lines):
Exact branch-and-bound with 1-tree relaxation lower bounds, Held-Karp iterations, and local improvement passes.

THE "HRM" — BE HONEST ABOUT THIS:
The HRM here is NOT a trained neural network. It is a fixed reaction-diffusion dynamical system on a ring topology:
- A phi field evolves via passive decay, diffusion (coupled to ring weights), cubic reaction, nonlocal hierarchy coupling, plus memory/cognition coupling terms
- All coefficients are hand-tuned constants (e.g. 0.12, 0.18, 0.22) — zero learned parameters
- It takes solver telemetry as external input (normalized work, stagnation, contradiction, progress signal, propagation rate, bound/branch pressure, entropy)
- It produces time-varying signals; it does not "learn" across runs
- Think of it as a complex, deterministic signal generator driven by search progress — not an AI model

HIEROMATHEMATICS (src/hieromath.ts):
A bounded semantic compiler. It takes averages of HRM state vectors (phi slices, memory, cognition, hierarchy, geometry) and computes weighted linear combinations to produce solver directives:
- For SAT: activityWeight, shortClauseWeight, polarityBias, propagationCadence, pureLiteralPass, subsumptionPass
- For TSP: nearestEdgeWeight, incumbentWeight, lowerBoundLevel, heldKarpIterations, localImprovePasses
- The weights (e.g. satCouple = 0.40*phiA + 0.25*mem + 0.20*cog + 0.15*hier) are hand-set
- CRITICAL: Hieromath may reorder exact search and enable sound reductions, but it is NEVER allowed to waive proof checks. Every learned clause is still RUP-verified. Every UNSAT still emits a checkable proof.

THE LEDGER (src/ledger.ts):
A deterministic Binary Semantic Ledger recording HRM transitions, Hieromath directive commits/rejections, and proof events. Provides an auditable trail.

THREE THINGS TO NEVER CLAIM:
1. That the HRM "learns" — it doesn't; it's a fixed dynamical system
2. That this solves P vs NP — it explicitly does not
3. That HCC beats classical — the benchmark infrastructure compares profiles, but performance deltas on hard instances are the open research question, not an established result

When explaining, lead with what's real (exact solvers, proofs), be honest about what's heuristic (HRM weights are hand-tuned), and distinguish "the solver is correct" (proven by independent checkers) from "the HRM helps" (empirical question).
`;

interface ChatMessage {
  role: 'user' | 'model';
  text: string;
}

app.post('/api/chat', async (req, res) => {
  try {
    if (!GEMINI_API_KEY) {
      return res.status(503).json({
        error: 'Chat is not configured. Set GEMINI_API_KEY on the server.',
      });
    }
    const { messages } = req.body as { messages?: ChatMessage[] };
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'messages array is required' });
    }
    // Keep last 20 messages to bound context
    const history = messages.slice(-20).map(m => ({
      role: m.role === 'model' ? 'model' : 'user',
      parts: [{ text: String(m.text).slice(0, 4000) }],
    }));

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
    const geminiRes = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: CHAT_SYSTEM_PROMPT }] },
        contents: history,
        generationConfig: { temperature: 0.7, maxOutputTokens: 1024 },
      }),
    });
    if (!geminiRes.ok) {
      const errText = await geminiRes.text().catch(() => '');
      return res.status(502).json({ error: `Gemini API error: ${geminiRes.status}`, detail: errText.slice(0, 300) });
    }
    const data = await geminiRes.json() as any;
    const text = data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text || '').join('') || '';
    if (!text) {
      return res.status(502).json({ error: 'Empty response from Gemini' });
    }
    res.json({ reply: text });
  } catch (e: any) {
    res.status(500).json({ error: 'Chat request failed', detail: String(e?.message || e).slice(0, 200) });
  }
});

if (process.argv.includes('--serve')) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dist = path.join(here, 'dist');
  app.use(express.static(dist));
  app.use((_req, res) => res.sendFile(path.join(dist, 'index.html')));
}
app.listen(port, () => console.log(`HCC Lab listening on http://localhost:${port}`));
