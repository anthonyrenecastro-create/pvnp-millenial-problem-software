import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = express();
const port = Number(process.env.PORT || 8787);
app.get('/api/health', (_req, res) => res.json({ ok: true, app: 'hieromorphic-constraint-collapse-lab', exactResearchMode: true }));
if (process.argv.includes('--serve')) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dist = path.join(here, 'dist');
  app.use(express.static(dist));
  app.use((_req, res) => res.sendFile(path.join(dist, 'index.html')));
}
app.listen(port, () => console.log(`HCC Lab listening on http://localhost:${port}`));
