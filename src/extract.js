// Browser er bhitore chole. Theme/colour na, shudhu data, form, access related info nei.
const DEV_SELECTORS = [
  '#phpdebugbar', '.phpdebugbar', '#debugbar', '.debugbar', '#clockwork-app', '#telescope', '#query-monitor',
  '.tracy-bar', '#tracy-debug', '#sf-toolbar', '.sf-toolbarreset', '#__vite_error_overlay', 'vite-error-overlay',
  '#livewire-error', '#ignition-container', '.laravel-debugbar', '#browser-sync-banner', '#__bs_notify__',
  // Django, Next.js, Webpack, ASP.NET, Rails, Angular ityadi
  '#djDebug', 'nextjs-portal', '#__next-build-watcher', '#webpack-dev-server-client-overlay', '#__browserLink_',
  '[id^=__browserLink]', '.mp-snapshots', '#rails-footer', 'ng-devtools', '#react-refresh-overlay',
];
// Dev tool er request/console noise (debugbar, vite hot reload ityadi) gona hobe na
const DEV_REQUEST = /_debugbar|_ignition|telescope|clockwork|horizon|browser-sync|__vite|@vite|\/@fs\/|hot-update|sockjs|\/livewire\/(?:livewire\.js\.map)/i;
const DEV_CONSOLE = /debugbar|\[vite\]|vite|browser-sync|webpack|hot[- ]update|sourcemap|source map|devtools/i;

// "No record found", "No data available in table", "কোন তথ্য নেই" ityadi: eta data noy, empty state
const EMPTY_SRC = /^(no\s+(\w+\s+){0,3}(found|available|data|records?|results?|entries|entry|items?|rows?|matching\b.*)(\s+in\s+(the\s+)?table)?|no\s+(\w+\s+){0,2}to\s+(show|display)|nothing\s+(found|to\s+(show|display))|empty|table\s+is\s+empty|.*(পাওয়া\s*যায়নি|তথ্য\s*নেই|ডাটা\s*নেই|রেকর্ড\s*নেই).*)[.!\s]*$/i.source;

// Table/row limit (runner config theke set hoy)
const limits = { maxRows: 20000, virtualMs: 90000, ignoreRequests: [] };
export const setLimits = (l) => Object.assign(limits, l);

function extractInPage(arg) {
  const extra = arg.extra;
  const MAXR = arg.maxRows;
  document.querySelectorAll(extra.join(',')).forEach((e) => (e.style.display = 'none'));
  const txt = (e) => (e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim();
  const vis = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  const uniq = (a) => [...new Set(a)];
  const EMPTY_RE = new RegExp(arg.emptySrc, 'i');
  let tcount = 0;
  // Virtual (windowed) table: shudhu dekha jay emon row DOM e thake. Scroller khuje (ba aria-rowcount e bujhe) flag kori.
  const vInfo = (el, rendered, tid) => {
    const KNOWN = /ag-body-viewport|MuiDataGrid-virtualScroller|vue-recycle-scroller|p-virtualscroller|cdk-virtual-scroll-viewport|tabulator-tableholder|ReactVirtualized|react-window|rc-table-body|ant-table-body|dx-scrollable|e-virtual|virtual/i;
    const scrollable = (e) => /(auto|scroll|overlay)/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 40;
    let sc = null;
    for (let e = el, i = 0; e && i < 7 && !sc; e = e.parentElement, i++) if (scrollable(e)) sc = e;
    if (!sc) sc = [...el.querySelectorAll('*')].find(scrollable) || null;
    const holder = el.closest('[aria-rowcount]') || el.querySelector('[aria-rowcount]');
    const declared = holder ? Number(holder.getAttribute('aria-rowcount')) : null;
    const hdrRows = el.querySelectorAll('thead tr, [role=row]:has([role=columnheader])').length || 1;
    const expected = declared > 0 ? Math.max(0, declared - hdrRows) : null;
    const rowsH = [...el.querySelectorAll('tbody tr, [role=row]')].reduce((a, r) => a + r.getBoundingClientRect().height, 0);
    const cls = `${sc ? sc.className : ''} ${el.className || ''} ${sc && sc.parentElement ? sc.parentElement.className : ''}`;
    const virt = KNOWN.test(String(cls)) || (expected != null && expected > rendered + 2) || (sc && rowsH < sc.scrollHeight * 0.6);
    if (!virt || !sc) return null;
    sc.setAttribute('data-dp-sc', String(tid));
    return { expected };
  };
  const isPlaceholder = (cells) => {
    const filled = cells.filter((c) => c !== '');
    return filled.length === 1 && filled[0].length <= 80 && EMPTY_RE.test(filled[0]);
  };

  const headings = [...document.querySelectorAll('h1,h2')].filter(vis).map(txt).filter(Boolean).slice(0, 10);

  const tables = [...document.querySelectorAll('table')]
    .filter(vis)
    .map((t) => {
      let headers = [...t.querySelectorAll('thead th, thead td')].map(txt);
      let rowEls = [...t.querySelectorAll('tbody tr')];
      if (!headers.length) {
        const first = t.querySelector('tr');
        if (first && first.querySelector('th')) {
          headers = [...first.children].map(txt);
          if (!rowEls.length) rowEls = [...t.querySelectorAll('tr')].slice(1);
        }
      }
      if (!rowEls.length) rowEls = [...t.querySelectorAll('tr')].filter((r) => !r.querySelector('th'));
      const rows = rowEls
        .map((r) => [...r.children].map(txt))
        .filter((r) => r.length && r.join('') !== '' && !isPlaceholder(r))
        .slice(0, MAXR);
      const tid = tcount++;
      t.setAttribute('data-dp-t', String(tid));
      return { headers, rows, tid, virtual: vInfo(t, rows.length, tid) };
    })
    .filter((t) => t.headers.length || t.rows.length);

  // div-based grid (React/Vue/Angular, ag-grid, MUI etc): ARIA role diye
  [...document.querySelectorAll('[role=table],[role=grid],[role=treegrid]')]
    .filter((t) => vis(t) && !t.closest('table'))
    .forEach((t) => {
      const headers = [...t.querySelectorAll('[role=columnheader]')].map(txt);
      const rows = [...t.querySelectorAll('[role=row]')]
        .map((r) => [...r.querySelectorAll('[role=cell],[role=gridcell],[role=rowheader]')].map(txt))
        .filter((r) => r.length && r.join('') !== '' && !isPlaceholder(r))
        .slice(0, MAXR);
      if (headers.length || rows.length) {
        const tid = tcount++;
        t.setAttribute('data-dp-t', String(tid));
        tables.push({ headers, rows, tid, virtual: vInfo(t, rows.length, tid) });
      }
    });

  const labelOf = (el) => {
    if (el.id) {
      const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (l) return txt(l);
    }
    const wrap = el.closest('label');
    if (wrap) return txt(wrap);
    return el.getAttribute('aria-label') || el.getAttribute('placeholder') || '';
  };

  const forms = [...document.querySelectorAll('form')]
    .filter((f) => !/logout|signout/i.test(f.getAttribute('action') || ''))
    .map((f) => {
      const fields = [...f.querySelectorAll('input, select, textarea')]
        .filter((el) => el.type !== 'hidden' && el.type !== 'submit' && el.type !== 'button' && (el.name || el.id) && !/^(_token|_method|csrfmiddlewaretoken|authenticity_token|__RequestVerificationToken)$/.test(el.name || el.id))
        .map((el) => ({
          name: (el.name || el.id).replace(/\[\d*\]$/, '[]'),
          type: el.tagName === 'SELECT' ? 'select' : el.tagName === 'TEXTAREA' ? 'textarea' : el.type || 'text',
          label: labelOf(el).slice(0, 80),
          required: !!el.required,
          options: el.tagName === 'SELECT' ? [...el.options].map((o) => txt(o)).slice(0, 300) : undefined,
        }));
      const buttons = uniq([...f.querySelectorAll('button, input[type=submit]')].map((b) => txt(b) || b.value || '').filter(Boolean));
      return { method: (f.getAttribute('method') || 'get').toLowerCase(), fields, buttons };
    })
    .filter((f) => f.fields.length);

  const buttons = uniq(
    [...document.querySelectorAll('main a.btn, main button, .content a.btn, .content button, a.btn, button.btn')]
      .filter(vis)
      .map(txt)
      .filter((s) => s && s.length <= 40)
  ).slice(0, 40);

  const nav = uniq(
    [...document.querySelectorAll('nav a, aside a, header a, [class*=sidebar] a, [class*=navbar] a, [class*=menu] a, [role=navigation] a, [role=menuitem]')].filter(vis).map(txt).filter((s) => s && s.length <= 60)
  ).slice(0, 80);

  const stats = uniq(
    [...document.querySelectorAll('[class*=stat],[class*=count],[class*=total],[class*=widget],[class*=metric],[class*=kpi],[class*=summary]')]
      .filter(vis)
      .map(txt)
      .filter((s) => s.length <= 60 && /\d/.test(s))
  ).slice(0, 40);

  const body = document.body ? document.body.innerText || '' : '';
  const emptyLine = body.split('\n').map((s) => s.trim()).find((s) => s && s.length <= 80 && EMPTY_RE.test(s));
  // Result count: "of 396 entries", "About 396 results", "Total records: 396", "396 results found", "Found 396 records"
  const COUNT_RES = [
    /\bof\s+([\d,]+)\s*(?:entries|results|records|items|rows)/i,
    /\babout\s+([\d,]+)\s+(?:results|records|entries|items|rows)/i,
    /\btotal\s+(?:records?|results?|entries|items|rows)\s*[:=]?\s*([\d,]+)/i,
    /\bfound\s+([\d,]+)\s+(?:results|records|entries|items|rows)/i,
    /\b([\d,]+)\s+(?:results|records|entries|items|rows)\s+(?:found|total)/i,
    /\btotal\s*:?\s*([\d,]+)\s*(?:entries|results|records|items|rows)/i,
  ];
  let pagination = null;
  for (const re of COUNT_RES) {
    const m = body.match(re);
    if (m) {
      pagination = Number(m[1].replace(/,/g, ''));
      break;
    }
  }
  const errMatch = body.match(
    new RegExp(
      [
        // PHP / Laravel / Symfony / WordPress
        'SQLSTATE', 'Whoops', 'ErrorException', 'Undefined (?:variable|array key|index|property|offset)', 'Call to (?:undefined|a member)',
        'Trying to access array offset', 'Class ".*" not found', 'Method .* does not exist', 'Fatal error:', 'Stack trace:', 'There has been a critical error',
        // Django / Python
        'Traceback \\(most recent call last\\)', 'Server Error \\(500\\)', 'OperationalError', 'TemplateDoesNotExist', 'DoesNotExist at',
        // Rails / Ruby
        'ActionController::', 'ActiveRecord::', "We're sorry, but something went wrong",
        // ASP.NET / Java / Node
        "Server Error in '.*' Application", 'Unhandled Exception', 'Runtime Error', 'Whitelabel Error Page', 'java\\.lang\\.\\w+Exception',
        'Cannot (?:GET|POST) /', 'TypeError: ', 'ReferenceError: ', 'Application error: a client-side exception',
        'Internal Server Error', 'Server Error',
      ].join('|'),
      'i'
    )
  );

  return {
    title: document.title,
    loginForm: [...document.querySelectorAll('input[type=password]')].some(vis),
    headings,
    tables,
    forms,
    buttons,
    nav,
    stats,
    pagination,
    emptyMsg: emptyLine || null,
    errorText: errMatch ? errMatch[0] : null,
  };
}

export async function visit(context, url, timeout = 30000, ignoreSelectors = [], loadMs = 30000) {
  const page = await context.newPage();
  trackNetwork(page);
  const origin = new URL(url).origin;
  const consoleErrors = [];
  const failed = [];

  page.on('console', (m) => {
    if (m.type() === 'error' && !DEV_CONSOLE.test(m.text())) consoleErrors.push(m.text().slice(0, 200));
  });
  page.on('response', (r) => {
    try {
      const u = new URL(r.url());
      if (r.status() >= 400 && u.origin === origin && !DEV_REQUEST.test(u.pathname + u.search)) failed.push(`${r.status()} ${u.pathname}`);
    } catch {
      // ignore
    }
  });

  let status = 0;
  let error = null;
  let data = null;
  let extractError = null;
  let loaderVisible = false;
  try {
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
    status = resp ? resp.status() : 0;
    loaderVisible = (await settle(page, { ignore: ignoreSelectors, loadMs })).loaderVisible;
  } catch (e) {
    error = e.message.split('\n')[0];
  }
  if (!error) {
    try {
      data = await extractData(page, ignoreSelectors);
    } catch (e) {
      extractError = e.message.split('\n')[0];
    }
  }
  return { page, status, error, data, extractError, consoleErrors, failed, finalUrl: page.url(), loaderVisible };
}

// Virtual table er ekhon DOM e thaka row gulo (tid = data-dp-t). Row key: aria-rowindex ityadi, na thakle scroll content er absolute Y.
function snapshotInPage({ tid, emptySrc }) {
  const sc = document.querySelector(`[data-dp-sc="${tid}"]`);
  const tbl = document.querySelector(`[data-dp-t="${tid}"]`);
  if (!sc || !tbl) return null;
  const EMPTY = new RegExp(emptySrc, 'i');
  const txt = (e) => (e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim();
  const isHeader = (r) => r.closest('thead') || r.querySelector('th, [role=columnheader]') || r.closest('.ag-header') || r.matches('.ag-header-row');
  const idxOf = (r) => {
    for (const a of ['aria-rowindex', 'row-index', 'data-rowindex', 'data-index', 'data-row-index']) {
      const v = r.getAttribute(a);
      if (v != null && v !== '' && !Number.isNaN(Number(v))) return Number(v);
    }
    return null;
  };
  const rowEls = [...new Set([...tbl.querySelectorAll('tbody tr, [role=row]')])].filter((r) => !isHeader(r));
  const useIdx = rowEls.length > 0 && rowEls.every((r) => idxOf(r) != null);
  const top0 = sc.getBoundingClientRect().top;
  const groups = new Map();
  for (const r of rowEls) {
    const key = useIdx ? idxOf(r) : Math.round(r.getBoundingClientRect().top - top0 + sc.scrollTop);
    let cs = [...r.querySelectorAll('[role=gridcell],[role=cell],[role=rowheader]')];
    if (!cs.length && r.tagName === 'TR') cs = [...r.children];
    if (!cs.length) cs = [...r.querySelectorAll('.ag-cell')];
    if (!cs.length) cs = [...r.children];
    const cells = cs.map((c) => ({ i: Number(c.getAttribute('aria-colindex')) || null, t: txt(c) }));
    groups.set(key, (groups.get(key) || []).concat(cells)); // ag-grid pinned/center container er row ek sathe jore
  }
  const rows = [];
  for (const [key, cells] of groups) {
    const ordered = cells.every((c) => c.i != null) ? [...cells].sort((a, b) => a.i - b.i) : cells;
    const vals = ordered.map((c) => c.t);
    const filled = vals.filter((v) => v !== '');
    if (!filled.length || (filled.length === 1 && filled[0].length <= 80 && EMPTY.test(filled[0]))) continue;
    rows.push({ key, cells: vals });
  }
  return { rows, useIdx, scrollTop: sc.scrollTop, scrollHeight: sc.scrollHeight, clientHeight: sc.clientHeight };
}

// Scroll kore virtual table er shob row jomai (dedupe shoho). Infinite scroll hole height barle chaliye jay.
async function collectVirtual(page, tid) {
  const t0 = Date.now();
  const found = []; // {key, cells, sig}
  const seen = new Map(); // key -> [sig]
  let capped = false;
  let stuck = 0;
  let lastTop = -1;
  const scroll = (arg) =>
    page.evaluate(({ tid: id, mode }) => {
      const sc = document.querySelector(`[data-dp-sc="${id}"]`);
      if (!sc) return null;
      if (mode === 'top') sc.scrollTop = 0;
      else sc.scrollTop = sc.scrollTop + sc.clientHeight * 0.8;
      return { top: sc.scrollTop, h: sc.scrollHeight };
    }, arg);

  await scroll({ tid, mode: 'top' });
  await page.waitForTimeout(200);
  for (let step = 0; step < 20000; step++) {
    const snap = await page.evaluate(snapshotInPage, { tid, emptySrc: EMPTY_SRC }).catch(() => null);
    if (!snap) break;
    for (const r of snap.rows) {
      const sig = r.cells.join('¦');
      // absolute-Y key e 1-2px jitter hote pare, tai kachakachi key + same content = same row
      const near = snap.useIdx ? [r.key] : [r.key - 2, r.key - 1, r.key, r.key + 1, r.key + 2];
      if (near.some((k) => (seen.get(k) || []).includes(sig))) continue;
      seen.set(r.key, [...(seen.get(r.key) || []), sig]);
      found.push({ key: r.key, cells: r.cells });
    }
    if (found.length >= limits.maxRows || Date.now() - t0 > limits.virtualMs) {
      capped = true;
      break;
    }
    const atBottom = snap.scrollTop + snap.clientHeight >= snap.scrollHeight - 2;
    if (atBottom) {
      await page.waitForTimeout(350); // infinite scroll: notun row ashte pare
      const again = await page.evaluate(({ tid: id }) => { const sc = document.querySelector(`[data-dp-sc="${id}"]`); return sc ? sc.scrollHeight : 0; }, { tid }).catch(() => 0);
      if (again <= snap.scrollHeight + 1) break;
    }
    const pos = await scroll({ tid, mode: 'down' });
    await page.waitForTimeout(90);
    if (pos && pos.top === lastTop) {
      if (++stuck > 3) break;
    } else stuck = 0;
    lastTop = pos ? pos.top : lastTop;
  }
  await scroll({ tid, mode: 'top' }).catch(() => {});
  found.sort((a, b) => a.key - b.key);
  return { rows: found.map((r) => r.cells), capped };
}

export async function extractData(page, ignoreSelectors = []) {
  const data = await page.evaluate(extractInPage, { extra: [...DEV_SELECTORS, ...(ignoreSelectors || [])], maxRows: limits.maxRows, emptySrc: EMPTY_SRC });
  for (const t of data.tables) {
    if (!t.virtual) continue;
    try {
      const res = await collectVirtual(page, t.tid);
      if (res.rows.length >= t.rows.length) t.rows = res.rows;
      const expected = t.virtual.expected;
      t.virtual = { expected, collected: t.rows.length, capped: res.capped, complete: !res.capped && (expected == null || t.rows.length >= expected) };
    } catch {
      t.virtual = { expected: t.virtual.expected, collected: t.rows.length, capped: false, complete: false };
    }
  }
  // "of N entries" lekha na thakle virtual table er declared row count e total dhori
  if (data.pagination == null) {
    const v = data.tables.find((t) => t.virtual && t.virtual.expected != null);
    if (v) data.pagination = v.virtual.expected;
  }
  return data;
}

// Spinner/skeleton/"Loading..." ekhono dekha jachche kina (visible element, body/html bad, user er ignore selector bad)
const loaderVisibleInPage = (ignore) => {
  const SEL = '.loading,.loader,.spinner,.spin,.fa-spin,.fa-spinner,[class*=loading],[class*=spinner],[class*=skeleton],[class*=preloader],[class*=loader],.dataTables_processing,.blockUI,.blockOverlay,.swal2-loading,.ajax-loader,[aria-busy=true],[role=progressbar],#preloader,#loader,.lds-ring,.sk-spinner';
  const vis = (el) => {
    if (el === document.body || el === document.documentElement) return false;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && parseFloat(s.opacity || '1') > 0.05;
  };
  const ignored = (el) => ignore.some((sel) => { try { return el.matches(sel) || el.closest(sel); } catch { return false; } });
  if ([...document.querySelectorAll(SEL)].some((el) => vis(el) && !ignored(el))) return true;
  return (document.body ? document.body.innerText || '' : '').split('\n').some((l) => /^\s*(loading|please wait|processing|fetching|লোড হচ্ছে)[\s.…]*$/i.test(l));
};

// Page load/filter er por content ready howar opekkha (SPA te content JS diye ase: text stable na howa porjonto).
// Spinner dekha gele oita na jawa porjonto (loadMs porjonto) opekkha kore. Return: { loaderVisible } = shesh porjonto spinner ase kina.
// patient:true hole spinner-e stable text dekhe giveup kore na (slow page recheck er jonno).
// opts.since: filter/search click er shomoy (ms). Er por request shuru howar jonno ektu grace dei,
// karon onek site click er 300-1000ms por ajax pathay; tar age chup dekhe "load shesh" dhora bhul.
export async function settle(page, opts = {}) {
  const ignore = opts.ignore || [];
  const loadMs = opts.loadMs ?? 30000;
  const deadline = Date.now() + loadMs;
  const net = page.__dpNet;

  if (opts.since && net) {
    const graceEnd = Math.min(deadline, Date.now() + 2000);
    while (Date.now() < graceEnd && net.last <= opts.since && net.pending.size === 0) await page.waitForTimeout(100);
  }
  await settleBasic(page);

  let loaderVisible = false;
  let pending = false;
  let stable = 0;
  let last = -1;
  while (Date.now() < deadline) {
    // Ajax/fetch/page request cholche (ba ekhuni shesh hoyeche) = ekhono load hocche
    pending = !!net && (net.pending.size > 0 || Date.now() - net.last < 500);
    loaderVisible = await page.evaluate(loaderVisibleInPage, [...DEV_SELECTORS, ...ignore]).catch(() => false);
    if (!pending && !loaderVisible) break;
    if (!pending) {
      const len = await page.evaluate(() => (document.body ? document.body.innerText.length : 0)).catch(() => 0);
      if (len === last) stable++;
      else { stable = 0; last = len; }
      // Request nai, 6 second text na bodlay + spinner dekha jay: sombhoboto decorative spinner
      if (!opts.patient && stable >= 12) break;
    }
    await page.waitForTimeout(400);
  }

  // Shesh check: duibar (700ms fake) row count + text length mile gele tobei data pori
  let sig = await page.evaluate(quickSigInPage).catch(() => '');
  while (Date.now() < deadline) {
    await page.waitForTimeout(700);
    const s2 = await page.evaluate(quickSigInPage).catch(() => '');
    if (s2 === sig) break;
    sig = s2;
  }
  pending = !!net && net.pending.size > 0;
  return { loaderVisible: loaderVisible || pending, pending };
}

const quickSigInPage = () => `${document.querySelectorAll('tr, [role=row]').length}|${document.body ? document.body.innerText.length : 0}`;

// Analytics, websocket/broadcast, dev tool request gulo "load hocche" hishebe gona hobe na
const IGNORE_NET = /google-analytics|googletagmanager|gtag\/|hotjar|clarity\.ms|facebook|doubleclick|sentry|newrelic|nr-data|pusher|socket\.io|\/broadcasting\/|sockjs|livereload|_debugbar|telescope|horizon|__vite|hot-update|\/livewire\/message|\/sse|event-stream/i;

// Page er ajax/fetch/page request gulo track kori (pending set + shesh request er shomoy)
export function trackNetwork(page) {
  if (page.__dpNet) return page.__dpNet;
  const net = { pending: new Set(), last: 0 };
  const extra = (limits.ignoreRequests || []).map((r) => new RegExp(r, 'i'));
  const relevant = (req) => ['xhr', 'fetch', 'document'].includes(req.resourceType()) && !IGNORE_NET.test(req.url()) && !extra.some((r) => r.test(req.url()));
  page.on('request', (r) => {
    if (relevant(r)) {
      net.pending.add(r);
      net.last = Date.now();
    }
  });
  const done = (r) => {
    if (net.pending.delete(r)) net.last = Date.now();
  };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  page.__dpNet = net;
  return net;
}

async function settleBasic(page) {
  await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await page
    .evaluate(
      () =>
        new Promise((res) => {
          let last = -1;
          let same = 0;
          const t = setInterval(() => {
            const n = document.body ? document.body.innerText.length : 0;
            if (n === last) {
              if (++same >= 3) { clearInterval(t); res(); }
            } else { same = 0; last = n; }
          }, 300);
          setTimeout(() => { clearInterval(t); res(); }, 4000);
        })
    )
    .catch(() => {});
}

// Filter control (select, search box) khuje. Shudhu data-filter form; create/edit (Save button) form bad.
function detectFiltersInPage() {
  const FILTER_BTN = /filter|search|apply|show|find|\bgo\b|view|report/i;
  const txt = (e) => (e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim();
  const vis = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  const isDataForm = (el) => {
    const f = el.closest('form');
    if (!f) return false;
    if ((f.getAttribute('method') || 'get').toLowerCase() === 'get') return false;
    const labels = [...f.querySelectorAll('button, input[type=submit]')].map((b) => `${b.innerText || ''} ${b.value || ''}`);
    return !labels.some((t) => FILTER_BTN.test(t));
  };
  const labelOf = (el) => {
    if (el.id) {
      const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (l) return txt(l);
    }
    const wrap = el.closest('label');
    return wrap ? txt(wrap) : el.getAttribute('aria-label') || el.getAttribute('placeholder') || '';
  };
  const selOf = (el) => {
    if (el.name) return `${el.tagName.toLowerCase()}[name="${el.name.replace(/"/g, '\\"')}"]`;
    if (el.id) return `#${CSS.escape(el.id)}`;
    return null;
  };

  const selects = [...document.querySelectorAll('select')]
    .filter((el) => vis(el) && !el.closest('table') && !isDataForm(el) && !/length|per.?page|page.?size|limit|rows/i.test(`${el.name} ${el.id}`))
    .map((el) => {
      const sel = selOf(el);
      if (!sel) return null;
      const options = [...el.options]
        .map((o) => ({ text: txt(o), value: o.value }))
        .filter((o) => o.value !== '' && o.text && !/^(select|choose|--|all\b|please)/i.test(o.text))
        .slice(0, 40);
      return options.length ? { key: el.name || el.id, sel, label: labelOf(el).slice(0, 60), options } : null;
    })
    .filter(Boolean);

  // Date input: type=date, ba date moto dekhte text input (datepicker), ba "01/01/2026 - 31/01/2026" range picker
  const DATE_VAL = /^\d{1,4}[-\/.]\d{1,2}[-\/.]\d{1,4}$/;
  const isDateLike = (el) =>
    el.type === 'date' ||
    el.type === 'datetime-local' ||
    DATE_VAL.test((el.value || '').trim()) ||
    /dd.mm.yyyy|yyyy.mm.dd|mm.dd.yyyy/i.test(el.placeholder || '') ||
    /date|datepicker|daterange|calendar/i.test(`${el.name} ${el.id} ${el.className}`);
  const rangeParts = (v) => {
    const parts = (v || '').trim().split(/\s+(?:-|–|to)\s+/i);
    return parts.length === 2 && DATE_VAL.test(parts[0].trim()) && DATE_VAL.test(parts[1].trim()) ? parts : null;
  };
  const fmtOf = (el) => {
    if (el.type === 'date') return { format: 'iso', sep: '-' };
    if (el.type === 'datetime-local') return { format: 'iso-local', sep: '-' };
    const s = ((rangeParts(el.value) || [el.value || ''])[0] || '').trim() || el.placeholder || '';
    if (/^\d{4}[-\/.]\d{2}[-\/.]\d{2}/.test(s)) return { format: 'iso', sep: s[4] };
    const m = s.match(/^(\d{1,2})([-\/.])(\d{1,2})\2(\d{4})/);
    if (m) return { format: +m[3] > 12 ? 'mdy' : 'dmy', sep: m[2] };
    const ph = el.placeholder || '';
    const sepc = (ph.match(/[-\/.]/) || ['/'])[0];
    if (/mm.dd.yyyy/i.test(ph)) return { format: 'mdy', sep: sepc };
    if (/dd.mm.yyyy/i.test(ph)) return { format: 'dmy', sep: sepc };
    return { format: 'iso', sep: '-' };
  };
  const SKIP_TYPES = ['hidden', 'checkbox', 'radio', 'submit', 'button', 'password', 'file', 'image', 'reset'];
  const dateEls = [...document.querySelectorAll('input')].filter((el) => !SKIP_TYPES.includes(el.type) && vis(el) && !el.closest('table') && !isDataForm(el) && isDateLike(el) && selOf(el));
  let dates = null;
  const combined = dateEls.find((el) => rangeParts(el.value));
  if (combined) {
    const j = combined.value.match(/\s+(?:-|–|to)\s+/i);
    dates = { mode: 'combined', sel: selOf(combined), joiner: j ? j[0] : ' - ', ...fmtOf(combined), label: labelOf(combined).slice(0, 60) || 'Date range' };
  } else if (dateEls.length >= 2) {
    const from = dateEls.find((e) => /from|start|begin|min|after/i.test(`${e.name} ${e.id}`)) || dateEls[0];
    const to = dateEls.find((e) => e !== from && /\bto\b|_to|to_|end|until|max|before/i.test(`${e.name} ${e.id}`)) || dateEls.find((e) => e !== from);
    dates = { mode: 'pair', fromSel: selOf(from), toSel: selOf(to), sel: selOf(from), ...fmtOf(from), label: 'Date range' };
  } else if (dateEls.length === 1) {
    dates = { mode: 'single', sel: selOf(dateEls[0]), ...fmtOf(dateEls[0]), label: labelOf(dateEls[0]).slice(0, 60) || 'Date' };
  }

  const sEl = [...document.querySelectorAll('input[type=search], input[type=text], input:not([type])')].find(
    (el) =>
      vis(el) &&
      !el.closest('table') &&
      !isDataForm(el) &&
      !isDateLike(el) &&
      (el.type === 'search' || /search|keyword|query|term|\bq\b|filter/i.test(`${el.name} ${el.id} ${el.placeholder} ${el.getAttribute('aria-label') || ''}`))
  );
  const searchSel = sEl ? selOf(sEl) : null;
  const search = searchSel ? { key: sEl.name || sEl.id, sel: searchSel, label: labelOf(sEl).slice(0, 60) } : null;
  return { selects, search, dates };
}

export const detectFilters = (page) => page.evaluate(detectFiltersInPage).catch(() => ({ selects: [], search: null, dates: null }));

// Filter control er form er filter/search button ke tag kore (data-dp-filter)
export const tagFilterButton = (page, sel) =>
  page
    .evaluate((s) => {
      const el = document.querySelector(s);
      if (!el) return false;
      const scope = el.closest('form') || document;
      const t = (b) => `${b.innerText || ''} ${b.value || ''}`;
      const bad = /reset|clear|cancel|export|print|download|save|delete|remove|add|create/i;
      const btns = [...scope.querySelectorAll('button, input[type=submit], input[type=button], a.btn')].filter((b) => !b.disabled && (b.offsetWidth || b.offsetHeight));
      const good =
        btns.find((b) => /filter|search|apply|show|find|\bgo\b|view|report/i.test(t(b)) && !bad.test(t(b))) ||
        btns.find((b) => b.type === 'submit' && !bad.test(t(b)));
      if (!good) return false;
      good.setAttribute('data-dp-filter', '1');
      return true;
    }, sel)
    .catch(() => false);
