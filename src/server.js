import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadConfig, saveConfig } from './config.js';
import { Runner, RUNS_DIR, SESSIONS_DIR, MAX_WORKERS } from './runner.js';
import { joinUrl, moduleOf } from './url.js';
import { buildXlsx, counts, loadRun, readMeta } from './report.js';

const PORT = Number(process.env.PORT) || 4000;
const HOST = process.env.HOST || '127.0.0.1';

const app = express();
const runner = new Runner();
const clients = new Set();

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(ROOT, 'public')));
app.use('/runs', express.static(RUNS_DIR));

runner.on('event', (e) => {
  const data = `data: ${JSON.stringify(e)}\n\n`;
  for (const res of clients) res.write(data);
});

const publicConfig = (cfg) => ({ ...cfg, users: cfg.users.map(({ password, ...u }) => ({ ...u, hasPassword: !!password })) });

app.get('/api/config', (_req, res) => res.json(publicConfig(loadConfig())));

app.put('/api/config', (req, res) => {
  const old = loadConfig();
  const b = req.body || {};
  const users = (b.users || []).map((u) => {
    const prev = old.users.find((o) => o.email === u.email && o.role === u.role);
    return { role: String(u.role || '').trim(), email: String(u.email || '').trim(), password: u.password || prev?.password || '' };
  });
  const next = {
    ...old,
    legacy: { baseUrl: String(b.legacy?.baseUrl || '').trim().replace(/\/+$/, '') },
    new: { baseUrl: String(b.new?.baseUrl || '').trim().replace(/\/+$/, '') },
    login: { ...old.login, ...b.login },
    users,
    routes: Array.isArray(b.routes) ? b.routes.map(String).filter(Boolean) : old.routes,
    crawl: { maxPages: Number(b.crawl?.maxPages) || old.crawl.maxPages },
    ignore: { ...old.ignore, ...b.ignore },
    compare: { fieldKey: b.compare?.fieldKey === 'label' ? 'label' : 'name' },
    concurrency: Math.max(1, Math.min(MAX_WORKERS, Number(b.concurrency) || 1)),
    parallelRoles: b.parallelRoles !== false,
    reuseSessions: b.reuseSessions !== false,
    moduleDepth: Math.max(1, Math.min(4, Number(b.moduleDepth) || old.moduleDepth || 1)),
    screenshots: ['all', 'failed', 'off'].includes(b.screenshots) ? b.screenshots : 'all',
    delayMs: Math.max(0, Number(b.delayMs) || 0),
    loadTimeoutMs: Math.min(180, Math.max(5, Number(b.loadTimeoutSec) || old.loadTimeoutMs / 1000)) * 1000,
    benchmark: {
      enabled: b.benchmark?.enabled !== false,
      runs: Math.min(10, Number(b.benchmark?.runs) || old.benchmark.runs),
      slowerPct: Number(b.benchmark?.slowerPct) || old.benchmark.slowerPct,
      minDeltaMs: Number(b.benchmark?.minDeltaMs) || old.benchmark.minDeltaMs,
    },
    filters: {
      enabled: b.filters?.enabled !== false,
      maxOptions: Math.min(40, Number(b.filters?.maxOptions) || old.filters.maxOptions),
      maxControls: Math.min(10, Number(b.filters?.maxControls) || old.filters.maxControls),
      search: b.filters?.search !== false,
      dates: b.filters?.dates !== false,
      dateRanges: Array.isArray(b.filters?.dateRanges) ? b.filters.dateRanges.map(String).filter((s) => /^\d{4}-\d{2}-\d{2}\s*(\.\.|to)\s*\d{4}-\d{2}-\d{2}$/i.test(s.trim())) : old.filters.dateRanges,
      combine: b.filters?.combine !== false,
      comboOptions: Math.min(5, Number(b.filters?.comboOptions) || old.filters.comboOptions),
      maxCombos: Math.min(50, Number(b.filters?.maxCombos) || old.filters.maxCombos),
    },
  };
  saveConfig(next);
  res.json(publicConfig(next));
});

app.post('/api/check', async (_req, res) => {
  const cfg = loadConfig();
  const probe = async (base) => {
    if (!base) return { ok: false, msg: 'URL not set' };
    try {
      const r = await fetch(joinUrl(base, cfg.login.path || '/'), { redirect: 'follow', signal: AbortSignal.timeout(10000) });
      return { ok: r.status < 500, msg: `HTTP ${r.status}` };
    } catch (e) {
      return { ok: false, msg: e.cause?.code || e.message };
    }
  };
  const [legacy, nw] = await Promise.all([probe(cfg.legacy.baseUrl), probe(cfg.new.baseUrl)]);
  res.json({ legacy, new: nw });
});

app.post('/api/run', (req, res) => {
  try {
    const b = req.body || {};
    const opts = {
      mode: ['quick', 'deep'].includes(b.mode) ? b.mode : 'full',
      fromRun: b.fromRun || null,
      modules: Array.isArray(b.modules) ? b.modules.map(String).filter(Boolean) : [],
    };
    if (opts.mode === 'deep' && !opts.fromRun) return res.status(400).json({ error: 'Deep pass er jonno ekta quick run bachai korun' });
    const runId = runner.start(loadConfig(), b.roles || [], b.resume || null, opts);
    res.json({ runId });
  } catch (e) {
    res.status(409).json({ error: e.message });
  }
});

// Save kora login (cookie) muche fela: porer run e abar notun login hobe
app.delete('/api/sessions', (_req, res) => {
  if (runner.state.running) return res.status(409).json({ error: 'Run cholche, shesh hole muchen' });
  let n = 0;
  if (fs.existsSync(SESSIONS_DIR)) {
    for (const f of fs.readdirSync(SESSIONS_DIR)) {
      if (f.endsWith('.json')) {
        fs.unlinkSync(path.join(SESSIONS_DIR, f));
        n++;
      }
    }
  }
  res.json({ cleared: n });
});

app.get('/api/sessions', (_req, res) => {
  const n = fs.existsSync(SESSIONS_DIR) ? fs.readdirSync(SESSIONS_DIR).filter((f) => f.endsWith('.json')).length : 0;
  res.json({ saved: n });
});

app.get('/api/modules', (_req, res) => {
  const cfg = loadConfig();
  const depth = Number(cfg.moduleDepth) || 1;
  const map = new Map();
  for (const p of cfg.routes || []) {
    if (typeof p !== 'string' || p.includes('{')) continue;
    const m = moduleOf(p, depth);
    map.set(m, (map.get(m) || 0) + 1);
  }
  res.json([...map.entries()].map(([module, count]) => ({ module, count })).sort((a, b) => a.module.localeCompare(b.module)));
});

app.post('/api/stop', (_req, res) => {
  runner.stop();
  res.json({ ok: true });
});

app.get('/api/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  res.write(`data: ${JSON.stringify({ type: 'state', state: runner.state })}\n\n`);
  clients.add(res);
  req.on('close', () => clients.delete(res));
});

const readRun = (id) => loadRun(path.join(RUNS_DIR, path.basename(id)));

app.get('/api/runs', (_req, res) => {
  if (!fs.existsSync(RUNS_DIR)) return res.json([]);
  const list = fs
    .readdirSync(RUNS_DIR)
    .sort()
    .reverse()
    .map((id) => {
      const dir = path.join(RUNS_DIR, id);
      const meta = readMeta(dir);
      // Chhoto list e shudhu meta (counts) pori, boro result file na
      if (meta?.counts) return { id, startedAt: meta.startedAt, running: runner.state.running && runner.state.runId === id, stopped: !!meta.stopped, mode: meta.mode || "full", ...meta.counts };
      const r = loadRun(dir);
      return r ? { id, startedAt: r.startedAt, ...counts(r.results) } : null;
    })
    .filter(Boolean);
  res.json(list);
});

app.get('/api/runs/:id', (req, res) => {
  const r = readRun(req.params.id);
  r ? res.json(r) : res.status(404).json({ error: 'Run not found' });
});

app.get('/api/runs/:id/export.xlsx', async (req, res) => {
  const r = readRun(req.params.id);
  if (!r) return res.status(404).json({ error: 'Run not found' });
  const file = path.join(RUNS_DIR, path.basename(req.params.id), 'report.xlsx');
  await buildXlsx(r, file);
  res.download(file, `diffpilot-${r.id}.xlsx`);
});

app.listen(PORT, HOST, () => console.log(`DiffPilot running at http://${HOST === '127.0.0.1' ? 'localhost' : HOST}:${PORT}`));
