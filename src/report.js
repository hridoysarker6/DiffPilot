import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function counts(results) {
  const c = { total: results.length, ok: 0, warn: 0, fail: 0 };
  for (const r of results) c[r.severity]++;
  return c;
}

const LABEL = { ok: 'Passed', warn: 'Warning', fail: 'Failed' };
const COLOR = { ok: '#166534', warn: '#92400e', fail: '#991b1b' };
const BG = { ok: '#dcfce7', warn: '#fef3c7', fail: '#fee2e2' };

const chip = (arr, bg, fg) => arr.map((x) => `<span class="chip" style="background:${bg};color:${fg}">${esc(x)}</span>`).join('');

function issueHtml(i) {
  const d = i.detail;
  let body;
  if (!d) {
    body = `<table><tr><th>Legacy</th><th>New</th></tr><tr><td>${esc(i.legacy)}</td><td>${esc(i.new)}</td></tr></table>`;
  } else if (d.type === 'list') {
    body =
      (d.missing.length ? `<div><small style="color:#991b1b">In Legacy, missing in New:</small><br>${chip(d.missing, '#fee2e2', '#991b1b')}</div>` : '') +
      (d.extra.length ? `<div><small style="color:#166534">Extra in New:</small><br>${chip(d.extra, '#dcfce7', '#166534')}</div>` : '');
  } else {
    const cells = (row, bad, bg) => row.map((c, k) => `<td${bad && bad.includes(k) ? ` style="background:${bg};font-weight:600"` : ''}>${esc(c)}</td>`).join('');
    const rows =
      d.changed.map((c) => `<tr><td>Legacy</td>${cells(c.legacy, c.diff, '#fee2e2')}</tr><tr><td>New</td>${cells(c.new, c.diff, '#dcfce7')}</tr>`).join('') +
      d.missing.map((r) => `<tr style="background:#fee2e2"><td>Missing in New</td>${cells(r)}</tr>`).join('') +
      d.extra.map((r) => `<tr style="background:#dcfce7"><td>Extra in New</td>${cells(r)}</tr>`).join('');
    body = `<table><tr><th></th>${d.headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>${rows}</table>`;
  }
  return `<div class="iss"><b style="color:${COLOR[i.sev]}">${esc(i.field)}</b>${body}</div>`;
}

const METRICS = [
  ['TTFB (server response)', 'ttfbMs', 'ms'],
  ['DOM ready', 'domMs', 'ms'],
  ['Full load', 'loadMs', 'ms'],
  ['Server time (Debugbar)', 'serverMs', 'ms'],
  ['Queries', 'queries', ''],
  ['Query time', 'queryMs', 'ms'],
  ['Duplicate queries (N+1)', 'dupQueries', ''],
  ['Memory peak', 'memoryMB', 'MB'],
  ['Requests', 'requests', ''],
  ['Download size', 'sizeKB', 'KB'],
];
const changePct = (a, b) => (a && b != null ? Math.round(((b - a) / a) * 100) : null);
const changeHtml = (c) => (c == null ? '' : `<span style="color:${c <= 0 ? '#166534' : '#991b1b'}">${c <= 0 ? Math.abs(c) + '% less' : c + '% more'}</span>`);

function benchHtml(r) {
  const B = r.bench;
  if (!B || !B.legacy || !B.new) return '';
  const rows = METRICS.filter(([, k]) => B.legacy[k] != null || B.new[k] != null)
    .map(([l, k, u]) => `<tr><td>${l}</td><td>${B.legacy[k] ?? '-'} ${u}</td><td>${B.new[k] ?? '-'} ${u}</td><td>${changeHtml(changePct(B.legacy[k], B.new[k]))}</td></tr>`)
    .join('');
  const top = (s) => (s.topQueries || []).map((q) => `<div><code>${q.ms} ms</code> ${esc(q.sql)}</div>`).join('');
  return `<p><b>Benchmark</b> <small>median of ${B.runs} runs, cold cache${B.legacy.source ? ', via ' + B.legacy.source : ''}</small></p><table><tr><th>Metric</th><th>Legacy</th><th>New</th><th>Change</th></tr>${rows}</table>${
    top(B.legacy) || top(B.new) ? `<details><summary>Slowest queries</summary><div class="shots"><div style="flex:1"><small>Legacy</small>${top(B.legacy)}</div><div style="flex:1"><small>New</small>${top(B.new)}</div></div></details>` : ''
  }`;
}

function benchSummaryHtml(run) {
  const w = run.results.filter((r) => r.bench?.legacy?.loadMs && r.bench?.new?.loadMs);
  if (!w.length) return '';
  const avg = (k, s) => Math.round(w.reduce((a, r) => a + (r.bench[s][k] || 0), 0) / w.length);
  const tot = (k, s) => Math.round(w.reduce((a, r) => a + (r.bench[s][k] || 0), 0));
  const lt = avg('loadMs', 'legacy');
  const nt = avg('loadMs', 'new');
  const hasQ = w.some((r) => r.bench.legacy.queries != null && r.bench.new.queries != null);
  const slow = [...w].sort((a, b) => b.bench.new.loadMs - a.bench.new.loadMs).slice(0, 5);
  return `<h2>Benchmark summary <small>${w.length} pages</small></h2><div class="cards"><div>Avg load time<b>${lt} → ${nt} ms</b>${changeHtml(changePct(lt, nt))}</div>${
    hasQ ? `<div>Total queries<b>${tot('queries', 'legacy')} → ${tot('queries', 'new')}</b>${changeHtml(changePct(tot('queries', 'legacy'), tot('queries', 'new')))}</div>` : ''
  }</div><p>Slowest in New: ${slow.map((r) => `<code>${esc(r.path)}</code> ${r.bench.new.loadMs} ms`).join(', ')}</p>`;
}

const modOf = (r) => r.module || (r.path === '(login)' ? '(login)' : '/' + (String(r.path).split(/[?#]/)[0].split('/').filter(Boolean)[0] || ''));

function moduleCounts(results) {
  const by = new Map();
  for (const r of results) {
    const m = modOf(r);
    const c = by.get(m) || { module: m, total: 0, ok: 0, warn: 0, fail: 0 };
    c.total++;
    c[r.severity]++;
    by.set(m, c);
  }
  return [...by.values()].sort((a, b) => b.fail - a.fail || b.warn - a.warn || a.module.localeCompare(b.module));
}

function moduleSummaryHtml(run) {
  const mc = moduleCounts(run.results);
  if (mc.length < 2) return '';
  return `<h2>Modules <small>${mc.length} modules</small></h2><table><tr><th>Module</th><th>Pages</th><th>Passed</th><th>Warning</th><th>Failed</th></tr>${mc
    .map((c) => `<tr><td><code>${esc(c.module)}</code></td><td>${c.total}</td><td style="color:#166534">${c.ok}</td><td style="color:#92400e">${c.warn}</td><td style="color:#991b1b">${c.fail}</td></tr>`)
    .join('')}</table>`;
}

export function buildHtml(run) {
  const c = counts(run.results);
  const roles = [...new Set(run.results.map((r) => r.role))];
  const body = roles
    .map((role) => {
      const items = run.results.filter((r) => r.role === role);
      const rc = counts(items);
      const render = (r) => {
          const notes = (r.notes || []).map((n) => `<p style="background:#eff6ff;color:#1e40af;padding:4px 8px;border-radius:6px;font-size:12px">${esc(n)}</p>`).join('');
          const issues = notes + (r.issues.length ? r.issues.map(issueHtml).join('') : '<p>No differences.</p>');
          const shots =
            r.shots && (r.shots.legacy || r.shots.new)
              ? `<div class="shots">${['legacy', 'new']
                  .map((k) => (r.shots[k] ? `<figure><figcaption>${k}</figcaption><a href="${esc(r.shots[k])}"><img loading="lazy" src="${esc(r.shots[k])}"></a></figure>` : ''))
                  .join('')}</div>`
              : '';
          const ft = (r.filters || []).length
            ? `<p><b>Filter tests</b></p><table><tr><th>Filter</th><th>Value</th><th>Legacy rows</th><th>New rows</th><th>Result</th></tr>${r.filters
                .map((f) => `<tr><td>${esc(f.control)}</td><td>${esc(f.option)}</td><td>${f.legacyRows ?? '-'}</td><td>${f.newRows ?? '-'}</td><td style="color:${COLOR[f.severity]}">${LABEL[f.severity]}</td></tr>`)
                .join('')}</table>${r.filters
                .filter((f) => f.shots && (f.shots.legacy || f.shots.new))
                .map(
                  (f) =>
                    `<details><summary>Screenshot: ${esc(f.control)} = ${esc(f.option)} <span class="m">(legacy ${f.legacyRows ?? '-'} rows, new ${f.newRows ?? '-'} rows)</span></summary><div class="shots">${['legacy', 'new']
                      .map((k) => (f.shots[k] ? `<figure><figcaption>${k}</figcaption><a href="${esc(f.shots[k])}"><img loading="lazy" src="${esc(f.shots[k])}"></a></figure>` : ''))
                      .join('')}</div></details>`
                )
                .join('')}`
            : '';
          return `<details><summary><span class="b" style="background:${BG[r.severity]};color:${COLOR[r.severity]}">${LABEL[r.severity]}</span> <code>${esc(r.path)}</code> <span class="m">${esc(r.summary)} (legacy ${r.legacy.status}, new ${r.new.status})</span></summary>${issues}${ft}${benchHtml(r)}${shots}</details>`;
      };
      // Failed/warning age, passed page gulo ekta collapsed box e (5k page hole report halka thakbe)
      const bad = items.filter((r) => r.severity !== 'ok').sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'fail' ? -1 : 1)).map(render).join('');
      const good = items.filter((r) => r.severity === 'ok');
      const goodHtml = good.length ? `<details class="okbox"><summary><b>${good.length} passed pages</b></summary>${good.map(render).join('')}</details>` : '';
      return `<h2>${esc(role)} <small>${rc.ok} passed, ${rc.warn} warning, ${rc.fail} failed</small></h2>${bad}${goodHtml}`;
    })
    .join('');

  return `<!doctype html><html><head><meta charset="utf-8"><title>DiffPilot report ${esc(run.id)}</title>
<style>body{font:14px system-ui,sans-serif;max-width:1100px;margin:24px auto;padding:0 16px;color:#111}
.cards{display:flex;gap:12px}.cards div{flex:1;background:#f4f4f5;border-radius:8px;padding:12px}.cards b{display:block;font-size:24px}
details{border-bottom:1px solid #e4e4e7;padding:6px 0}summary{cursor:pointer}.b{padding:2px 8px;border-radius:6px;font-size:12px}.m{color:#71717a}
table{border-collapse:collapse;width:100%;margin:8px 0}th,td{border:1px solid #e4e4e7;padding:4px 8px;text-align:left;vertical-align:top;word-break:break-word}
.shots{display:flex;gap:12px}.shots figure{flex:1;margin:0}.shots img{width:100%;border:1px solid #e4e4e7}small{font-weight:400;color:#71717a;font-size:13px}.iss{border:1px solid #e4e4e7;border-radius:8px;padding:8px 10px;margin:8px 0}.okbox{border-bottom:none}.okbox>summary{color:#166534}.chip{display:inline-block;padding:2px 8px;border-radius:4px;margin:2px 4px 2px 0}</style></head><body>
<h1>DiffPilot report</h1>
<p>Run ${esc(run.id)} · Legacy: ${esc(run.legacyUrl)} · New: ${esc(run.newUrl)} · ${esc(new Date(run.startedAt).toLocaleString())}</p>
<div class="cards"><div>Total<b>${c.total}</b></div><div>Passed<b style="color:#166534">${c.ok}</b></div><div>Warning<b style="color:#92400e">${c.warn}</b></div><div>Failed<b style="color:#991b1b">${c.fail}</b></div></div>
${run.mode && run.mode !== 'full' ? `<p>Mode: <b>${esc(run.mode)}</b>${run.opts?.fromRun ? ` (from ${esc(run.opts.fromRun)})` : ''}${run.opts?.modules?.length ? ` · modules: ${esc(run.opts.modules.join(', '))}` : ''}</p>` : ''}
${moduleSummaryHtml(run)}
${benchSummaryHtml(run)}
${body}</body></html>`;
}

export async function buildXlsx(run, file) {
  const wb = new ExcelJS.Workbook();
  const sum = wb.addWorksheet('Summary');
  sum.columns = [
    { header: 'Role', key: 'role', width: 20 },
    { header: 'Total', key: 'total', width: 10 },
    { header: 'Passed', key: 'ok', width: 10 },
    { header: 'Warning', key: 'warn', width: 10 },
    { header: 'Failed', key: 'fail', width: 10 },
  ];
  for (const role of [...new Set(run.results.map((r) => r.role))]) {
    sum.addRow({ role, ...counts(run.results.filter((r) => r.role === role)) });
  }
  sum.addRow({ role: 'ALL', ...counts(run.results) });

  const res = wb.addWorksheet('Results');
  res.columns = [
    { header: 'Role', key: 'role', width: 16 },
    { header: 'Module', key: 'module', width: 18 },
    { header: 'Page', key: 'path', width: 40 },
    { header: 'Result', key: 'severity', width: 10 },
    { header: 'Summary', key: 'summary', width: 50 },
    { header: 'Legacy status', key: 'ls', width: 14 },
    { header: 'New status', key: 'ns', width: 12 },
    { header: 'Legacy screenshot', key: 'lshot', width: 40 },
    { header: 'New screenshot', key: 'nshot', width: 40 },
  ];
  for (const r of run.results) {
    res.addRow({
      role: r.role,
      module: modOf(r),
      path: r.path,
      severity: LABEL[r.severity],
      summary: r.summary,
      ls: r.legacy.status,
      ns: r.new.status,
      lshot: r.shots?.legacy || '',
      nshot: r.shots?.new || '',
    });
  }

  const ms = wb.addWorksheet('Modules');
  ms.columns = [
    { header: 'Module', key: 'module', width: 24 },
    { header: 'Pages', key: 'total', width: 10 },
    { header: 'Passed', key: 'ok', width: 10 },
    { header: 'Warning', key: 'warn', width: 10 },
    { header: 'Failed', key: 'fail', width: 10 },
  ];
  for (const c of moduleCounts(run.results)) ms.addRow(c);
  ms.getRow(1).font = { bold: true };

  const iss = wb.addWorksheet('Issues');
  iss.columns = [
    { header: 'Role', key: 'role', width: 16 },
    { header: 'Page', key: 'path', width: 36 },
    { header: 'Severity', key: 'sev', width: 10 },
    { header: 'Field', key: 'field', width: 44 },
    { header: 'Legacy', key: 'legacy', width: 50 },
    { header: 'New', key: 'new', width: 50 },
  ];
  for (const r of run.results) for (const i of r.issues) iss.addRow({ role: r.role, path: r.path, sev: LABEL[i.sev], field: i.field, legacy: i.legacy, new: i.new });
  const fl = wb.addWorksheet('Filters');
  fl.columns = [
    { header: 'Role', key: 'role', width: 16 },
    { header: 'Page', key: 'path', width: 36 },
    { header: 'Filter', key: 'control', width: 28 },
    { header: 'Value', key: 'option', width: 40 },
    { header: 'Legacy rows', key: 'lr', width: 12 },
    { header: 'New rows', key: 'nr', width: 12 },
    { header: 'Result', key: 'sev', width: 10 },
    { header: 'Legacy screenshot', key: 'ls', width: 50 },
    { header: 'New screenshot', key: 'ns', width: 50 },
  ];
  for (const r of run.results) {
    for (const f of r.filters || []) {
      fl.addRow({ role: r.role, path: r.path, control: f.control, option: f.option, lr: f.legacyRows, nr: f.newRows, sev: LABEL[f.severity], ls: f.shots?.legacy || '', ns: f.shots?.new || '' });
    }
  }
  const bn = wb.addWorksheet('Benchmark');
  bn.columns = [
    { header: 'Role', key: 'role', width: 16 },
    { header: 'Page', key: 'path', width: 36 },
    ...['TTFB', 'Load', 'Queries', 'Query time', 'Duplicate queries', 'Server time'].flatMap((h) => [
      { header: `${h} Legacy`, key: `${h}L`, width: 14 },
      { header: `${h} New`, key: `${h}N`, width: 12 },
    ]),
    { header: 'Load change %', key: 'loadChg', width: 14 },
    { header: 'Query change %', key: 'qChg', width: 14 },
  ];
  const keyMap = { TTFB: 'ttfbMs', Load: 'loadMs', Queries: 'queries', 'Query time': 'queryMs', 'Duplicate queries': 'dupQueries', 'Server time': 'serverMs' };
  for (const r of run.results) {
    if (!r.bench?.legacy || !r.bench?.new) continue;
    const row = { role: r.role, path: r.path, loadChg: changePct(r.bench.legacy.loadMs, r.bench.new.loadMs), qChg: changePct(r.bench.legacy.queries, r.bench.new.queries) };
    for (const [h, k] of Object.entries(keyMap)) {
      row[`${h}L`] = r.bench.legacy[k];
      row[`${h}N`] = r.bench.new[k];
    }
    bn.addRow(row);
  }
  for (const ws of [sum, res, iss, fl, bn]) ws.getRow(1).font = { bold: true };

  await wb.xlsx.writeFile(file);
}

// Result gulo results.jsonl e ek line ek result (append-only), tai 5k page hole-o file bare na ar crash hole harai na.
export function appendResult(dir, result) {
  fs.appendFileSync(path.join(dir, 'results.jsonl'), JSON.stringify(result) + '\n');
}

export function saveResults(dir, results) {
  fs.writeFileSync(path.join(dir, 'results.jsonl'), results.map((r) => JSON.stringify(r) + '\n').join(''));
}

export function writeMeta(run, dir) {
  const { results, ...meta } = run;
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ ...meta, counts: counts(results) }));
}

export function readMeta(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  } catch {
    return null;
  }
}

export function loadRun(dir) {
  const meta = readMeta(dir);
  if (!meta) {
    // Purano run (results.json)
    const old = path.join(dir, 'results.json');
    return fs.existsSync(old) ? JSON.parse(fs.readFileSync(old, 'utf8')) : null;
  }
  const byId = new Map();
  const file = path.join(dir, 'results.jsonl');
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line);
        byId.set(r.id, r);
      } catch {
        // adha lekha line (crash), skip
      }
    }
  }
  return { ...meta, results: [...byId.values()] };
}

export function writeReport(run, dir) {
  writeMeta(run, dir);
  fs.writeFileSync(path.join(dir, 'report.html'), buildHtml(run));
}
