import { detectFilters, tagFilterButton, extractData, settle, trackNetwork } from './extract.js';
import { compare } from './compare.js';

const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, '');

const rowsOf = (data) => {
  if (!data) return null;
  if (data.pagination != null) return data.pagination;
  return data.tables.reduce((m, t) => Math.max(m, t.rows.length), 0);
};

// Search box e dewar jonno page er prothom table row theke ekta shobdo nei
function sampleTerm(data) {
  for (const t of data?.tables || []) {
    for (const row of t.rows.slice(0, 3)) {
      for (const cell of row) {
        const c = cell.trim();
        if (/[a-zঀ-৿]{3,}/i.test(c)) return c.length <= 30 ? c : c.split(/\s+/)[0];
      }
    }
  }
  return null;
}

// ---- Date range ----
const isoOf = (d) => d.toISOString().slice(0, 10);

function dateRanges(fc) {
  const given = (fc.dateRanges || [])
    .map((r) => (typeof r === 'string' ? r.split(/\.\.|\s+to\s+/i).map((s) => s.trim()) : [r.from, r.to]))
    .filter(([a, b]) => /^\d{4}-\d{2}-\d{2}$/.test(a || '') && /^\d{4}-\d{2}-\d{2}$/.test(b || ''))
    .map(([from, to]) => ({ from, to }));
  if (given.length) return given;
  const today = new Date();
  const back = (n) => {
    const d = new Date(today);
    d.setDate(d.getDate() - n);
    return isoOf(d);
  };
  return [{ from: back(30), to: isoOf(today) }, { from: back(365), to: isoOf(today) }];
}

// ISO date ke control er nijer format e (dd/mm/yyyy, yyyy-mm-dd, type=date ityadi) convert kore
function fmtDate(iso, ctl, end) {
  const [y, m, d] = iso.split('-');
  switch (ctl.format) {
    case 'iso-local': return `${iso}T${end ? '23:59' : '00:00'}`;
    case 'dmy': return [d, m, y].join(ctl.sep || '/');
    case 'mdy': return [m, d, y].join(ctl.sep || '/');
    default: return [y, m, d].join(ctl.sep || '-');
  }
}

async function setValue(page, sel, val) {
  const loc = page.locator(sel).first();
  await loc.fill(val, { timeout: 3000 }).catch(() =>
    // readonly datepicker: value direct boshai
    loc.evaluate(
      (el, v) => {
        el.removeAttribute('readonly');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
      },
      val,
      { timeout: 3000 }
    )
  );
  await loc.evaluate((el) => ['input', 'change'].forEach((t) => el.dispatchEvent(new Event(t, { bubbles: true }))), undefined, { timeout: 3000 }).catch(() => {});
}

async function applyStep(page, side, step) {
  const ctl = side === 'l' ? step.c.l : step.c.n;
  const v = step.v;
  if (step.c.kind === 'select') {
    const opt = ctl.options.find((o) => norm(o.text) === norm(v.text));
    if (!opt) throw new Error('option not found');
    await page.locator(ctl.sel).first().selectOption({ value: opt.value }, { timeout: 5000 });
  } else if (step.c.kind === 'search') {
    await page.locator(ctl.sel).first().fill(v.text, { timeout: 5000 });
  } else if (ctl.mode === 'pair') {
    await setValue(page, ctl.fromSel, fmtDate(v.from, ctl, false));
    await setValue(page, ctl.toSel, fmtDate(v.to, ctl, true));
  } else if (ctl.mode === 'combined') {
    await setValue(page, ctl.sel, `${fmtDate(v.from, ctl, false)}${ctl.joiner || ' - '}${fmtDate(v.to, ctl, true)}`);
  } else {
    await setValue(page, ctl.sel, fmtDate(v.to, ctl, true)); // single date: "porjonto" date
  }
}

// Page fresh load kore ek ba ekadhik filter step apply kore, filter button click kore, table data nei
async function applyAndExtract(page, url, task, side, ignoreSelectors, loadMs) {
  trackNetwork(page);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await settle(page, { ignore: ignoreSelectors, loadMs });
    const since = Date.now(); // er porer request gulo filter er result er jonno
    for (const step of task.steps) {
      await applyStep(page, side, step);
      await page.waitForTimeout(300); // auto-submit hole reload hok, tarpor porer step
      await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
    }
    const first = task.steps[0];
    const ctl = side === 'l' ? first.c.l : first.c.n;
    if (await tagFilterButton(page, ctl.sel || ctl.fromSel)) {
      await page.locator('[data-dp-filter="1"]').first().click({ timeout: 4000 }).catch(() => {});
    } else {
      const s = task.steps.find((st) => st.c.kind === 'search');
      if (s) await page.locator((side === 'l' ? s.c.l : s.c.n).sel).first().press('Enter').catch(() => {});
    }
    // Search click er por ajax shuru hote deri hoy: request shuru ar shesh howa porjonto, tarpor data duibar mile gele pori
    const st = await settle(page, { ignore: ignoreSelectors, loadMs, since });
    return { data: await extractData(page, ignoreSelectors), finalUrl: page.url(), loaderVisible: st.loaderVisible };
  } catch (e) {
    // Majhkhane session expire hole page e login form thake: eta site bug noy, runner re-login kore page retry korbe
    const expired = await page.locator('input[type=password]').first().isVisible({ timeout: 1000 }).catch(() => false);
    return expired ? { error: 'session expired', expired: true } : { error: e.message.split('\n')[0] };
  }
}

// Duita open page (default state e) er filter gulo duita site e apply kore table/total compare kore.
// shoot(side, index, page): filter apply howar por page er screenshot nie relative path dey (ba null)
export async function runFilterTests(lp, np, lurl, nurl, cfg, shouldStop = () => false, shoot = null) {
  const mode = cfg.screenshots || 'all';
  const fc = cfg.filters || {};
  const out = { issues: [], tests: [] };
  const ign = cfg.ignore?.selectors || [];
  const wait = cfg.loadTimeoutMs ?? 30000;

  const [lc, nc] = await Promise.all([detectFilters(lp), detectFilters(np)]);
  if (!lc.selects.length && !lc.search && !lc.dates) return out;

  const keyOf = (c) => (cfg.compare?.fieldKey === 'label' ? norm(c.label) || c.key : c.key);
  const nmap = new Map(nc.selects.map((c) => [keyOf(c), c]));
  const controls = [];

  for (const l of lc.selects.slice(0, fc.maxControls ?? 3)) {
    const n = nmap.get(keyOf(l));
    const name = l.label || l.key;
    if (!n) {
      out.issues.push({ sev: 'warn', field: `Filter "${name}" missing in new`, legacy: l.options.map((o) => o.text).slice(0, 8).join(' | '), new: '' });
      continue;
    }
    const have = new Set(n.options.map((o) => norm(o.text)));
    const values = l.options.filter((o) => have.has(norm(o.text))).slice(0, fc.maxOptions ?? 8).map((o) => ({ text: o.text }));
    if (values.length) controls.push({ kind: 'select', name, l, n, values });
  }
  if (fc.dates !== false && lc.dates && nc.dates) {
    const values = dateRanges(fc).map((r) => ({ ...r, text: `${r.from} .. ${r.to}` }));
    controls.push({ kind: 'date', name: lc.dates.label || 'Date range', l: lc.dates, n: nc.dates, values });
  } else if (fc.dates !== false && lc.dates && !nc.dates) {
    out.issues.push({ sev: 'warn', field: `Date filter "${lc.dates.label}" missing in new`, legacy: lc.dates.mode, new: '' });
  }
  if (fc.search !== false && lc.search && nc.search) {
    const base = await extractData(lp, ign).catch(() => null);
    const term = sampleTerm(base);
    if (term) controls.push({ kind: 'search', name: lc.search.label || lc.search.key, l: lc.search, n: nc.search, values: [{ text: term }] });
  }

  // Ekta ekta kore (single) test
  const tasks = [];
  for (const c of controls) for (const v of c.values) tasks.push({ kind: c.kind, name: c.name, text: v.text, steps: [{ c, v }] });

  // Ek sathe duita filter (pair), proti control er prothom kyekta value niye, cap shoho
  if (fc.combine !== false) {
    const per = fc.comboOptions ?? 2;
    const cap = fc.maxCombos ?? 12;
    let n = 0;
    for (let i = 0; i < controls.length && n < cap; i++) {
      for (let j = i + 1; j < controls.length && n < cap; j++) {
        for (const a of controls[i].values.slice(0, per)) {
          for (const b of controls[j].values.slice(0, per)) {
            if (n >= cap) break;
            tasks.push({ kind: 'combo', name: `${controls[i].name} + ${controls[j].name}`, text: `${a.text} + ${b.text}`, steps: [{ c: controls[i], v: a }, { c: controls[j], v: b }] });
            n++;
          }
        }
      }
    }
  }

  for (const t of tasks) {
    if (shouldStop()) break;
    const [lr, nr] = await Promise.all([applyAndExtract(lp, lurl, t, 'l', ign, wait), applyAndExtract(np, nurl, t, 'n', ign, wait)]);
    if (lr.expired || nr.expired) {
      // Session expire: baki test thamai, runner re-login kore pura page ta abar chalabe
      out.expired = { legacy: !!lr.expired, new: !!nr.expired };
      out.tests = [];
      out.issues = [];
      return out;
    }
    const label = `Filter ${t.kind === 'search' ? 'search' : t.name} = "${t.text}"`;
    const test = { control: t.name, kind: t.kind, option: t.text, severity: 'ok', legacyRows: rowsOf(lr.data), newRows: rowsOf(nr.data), error: null };

    if (lr.error || nr.error) {
      // Tool apply korte parle na: site er bug noy, tai warning
      test.severity = 'warn';
      test.error = lr.error || nr.error;
      out.issues.push({ sev: 'warn', field: `${label}: could not apply (${lr.error ? 'legacy' : 'new'}: ${test.error})`, legacy: lr.error || '', new: nr.error || '' });
    } else {
      const pseudo = (r) => ({ status: 200, finalUrl: r.finalUrl, error: null, data: r.data, consoleErrors: [], failed: [], loaderVisible: r.loaderVisible });
      const res = compare(pseudo(lr), pseudo(nr), cfg, { dataOnly: true });
      test.severity = res.severity;
      for (const i of res.issues) out.issues.push({ ...i, field: `${label}: ${i.field}` });
    }
    // Page duita ekhon filter apply howa obosthay, tai ekhoni screenshot (all: shob filter, failed: shudhu failed/warning)
    if (shoot && (mode === 'all' || (mode === 'failed' && test.severity !== 'ok'))) {
      const idx = out.tests.length + 1;
      const [ls, ns] = await Promise.all([shoot('legacy', idx, lp), shoot('new', idx, np)]);
      test.shots = { legacy: ls, new: ns };
    }
    out.tests.push(test);
  }
  return out;
}
