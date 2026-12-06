// Benchmark: page load time (browser theke) + query count/time (Laravel Debugbar theke, ba X-Query-Count header).
const median = (a) => {
  const s = a.filter((x) => x != null && !Number.isNaN(x)).sort((x, y) => x - y);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round = (n, d = 0) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);

// Page er bhitore chole: window.phpdebugbar theke prothom (main page) dataset pore
function readDebugbar() {
  const d = window.phpdebugbar;
  if (!d || !d.datasets) return null;
  const ids = Object.keys(d.datasets);
  if (!ids.length) return null;
  const ds = d.datasets[ids[0]] || {};
  const q = ds.queries || {};
  const st = Array.isArray(q.statements) ? q.statements : [];
  const sqlOf = (s) => String(s.sql || s.query || '');
  const key = (s) => sqlOf(s).replace(/'[^']*'/g, '?').replace(/\d+/g, '?').replace(/\s+/g, ' ').trim();
  const groups = {};
  st.forEach((s) => {
    const k = key(s);
    groups[k] = (groups[k] || 0) + 1;
  });
  const dup = Object.values(groups).reduce((a, c) => a + (c > 1 ? c - 1 : 0), 0);
  const top = [...st]
    .sort((a, b) => (b.duration || 0) - (a.duration || 0))
    .slice(0, 3)
    .map((s) => ({ sql: sqlOf(s).replace(/\s+/g, ' ').slice(0, 200), ms: Math.round((s.duration || 0) * 100000) / 100 }));
  return {
    queries: q.nb_statements != null ? q.nb_statements : st.length,
    queryMs: (q.accumulated_duration || 0) * 1000,
    serverMs: ds.time && ds.time.duration != null ? ds.time.duration * 1000 : null,
    memoryMB: ds.memory && ds.memory.peak_usage != null ? ds.memory.peak_usage / 1048576 : null,
    dup,
    top,
  };
}

// Protita sample alada fresh context e (cold cache), tai browser cache result bigray na
async function sample(browser, state, url) {
  const ctx = await browser.newContext({ storageState: state, ignoreHTTPSErrors: true, viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  try {
    const resp = await page.goto(url, { waitUntil: 'load', timeout: 45000 });
    await page.waitForTimeout(300); // debugbar init
    const nav = await page.evaluate(() => {
      const n = performance.getEntriesByType('navigation')[0];
      const r = performance.getEntriesByType('resource');
      return {
        ttfb: n ? n.responseStart : null,
        dcl: n ? n.domContentLoadedEventEnd : null,
        load: n && n.loadEventEnd > 0 ? n.loadEventEnd : null,
        bytes: (n ? n.transferSize : 0) + r.reduce((a, e) => a + (e.transferSize || 0), 0),
        requests: r.length + 1,
      };
    });
    const dbg = await page.evaluate(readDebugbar).catch(() => null);
    const h = resp ? resp.headers() : {};
    return { ...nav, dbg, headerQueries: h['x-query-count'] != null ? Number(h['x-query-count']) : null, headerQueryMs: h['x-query-time'] != null ? Number(h['x-query-time']) : null };
  } catch {
    return null;
  } finally {
    await ctx.close().catch(() => {});
  }
}

function aggregate(samples) {
  const ok = samples.filter(Boolean);
  if (!ok.length) return null;
  const dbgs = ok.map((s) => s.dbg).filter(Boolean);
  const last = dbgs[dbgs.length - 1];
  const hq = ok.map((s) => s.headerQueries).filter((x) => x != null);
  return {
    runs: ok.length,
    ttfbMs: round(median(ok.map((s) => s.ttfb))),
    domMs: round(median(ok.map((s) => s.dcl))),
    loadMs: round(median(ok.map((s) => s.load))),
    requests: round(median(ok.map((s) => s.requests))),
    sizeKB: round(median(ok.map((s) => s.bytes)) / 1024, 1),
    serverMs: round(median(dbgs.map((d) => d.serverMs))),
    queries: dbgs.length ? round(median(dbgs.map((d) => d.queries))) : hq.length ? round(median(hq)) : null,
    queryMs: dbgs.length ? round(median(dbgs.map((d) => d.queryMs)), 1) : round(median(ok.map((s) => s.headerQueryMs)), 1),
    dupQueries: dbgs.length ? round(median(dbgs.map((d) => d.dup))) : null,
    memoryMB: round(median(dbgs.map((d) => d.memoryMB)), 1),
    topQueries: last ? last.top : [],
    source: dbgs.length ? 'debugbar' : hq.length ? 'header' : null,
    loadSamples: ok.map((s) => round(s.load)),
  };
}

// Legacy ar New ek ek kore (interleaved, ek sathe na) naap, jate ek er load onno ke dhimo na kore
export async function benchPage(browser, lctx, nctx, lurl, nurl, cfg) {
  const b = cfg.benchmark || {};
  const runs = Math.max(1, Math.min(10, Number(b.runs) || 3));
  const [ls, ns] = await Promise.all([lctx.storageState(), nctx.storageState()]);
  const L = [];
  const N = [];
  for (let i = 0; i < runs; i++) {
    L.push(await sample(browser, ls, lurl));
    N.push(await sample(browser, ns, nurl));
  }
  const legacy = aggregate(L);
  const nw = aggregate(N);
  const issues = [];
  const pct = Number(b.slowerPct) || 20;
  const minMs = Number(b.minDeltaMs) || 150;
  if (legacy && nw) {
    if (legacy.loadMs != null && nw.loadMs != null && nw.loadMs > legacy.loadMs * (1 + pct / 100) && nw.loadMs - legacy.loadMs > minMs) {
      issues.push({ sev: 'warn', field: `Slower in new (+${Math.round(((nw.loadMs - legacy.loadMs) / legacy.loadMs) * 100)}%)`, legacy: `${legacy.loadMs} ms`, new: `${nw.loadMs} ms` });
    }
    if (legacy.queries != null && nw.queries != null && nw.queries > legacy.queries * (1 + pct / 100) && nw.queries - legacy.queries >= 5) {
      issues.push({ sev: 'warn', field: 'More queries in new', legacy: `${legacy.queries} queries`, new: `${nw.queries} queries` });
    }
  }
  return { bench: { legacy, new: nw, runs }, issues };
}
