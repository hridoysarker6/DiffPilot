import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { ROOT } from './config.js';
import { createSession } from './auth.js';
import { crawl } from './discover.js';
import crypto from 'node:crypto';
import { joinUrl, relPath, moduleOf } from './url.js';
import { visit, settle, extractData, setLimits, detectFilters } from './extract.js';
import { compare, isEmptyData } from './compare.js';
import { runFilterTests } from './filter.js';
import { benchPage } from './bench.js';
import { counts, writeReport, writeMeta, appendResult, saveResults, loadRun } from './report.js';

export const RUNS_DIR = path.join(ROOT, 'runs');

const slug = (p) => (p === '/' ? 'home' : p.replace(/^\/+/, '').replace(/[^a-z0-9]+/gi, '_')).slice(0, 80);
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_RELOGIN = 15;
export const MAX_WORKERS = 30;

// Login session (cookie) disk e: .sessions/<site+user hash>.json. Git e jay na. Setup > "Clear saved logins" diye muche fela jay.
export const SESSIONS_DIR = path.join(ROOT, '.sessions');
const sessionFile = (base, user) => path.join(SESSIONS_DIR, `${crypto.createHash('sha1').update(`${base}|${user.email}`).digest('hex').slice(0, 16)}.json`);

// Save kora session ekhono valid kina: login page khulle password field dekha gele valid na. Valid hole home path dey.
async function checkSession(ctx, base, login) {
  const page = await ctx.newPage();
  try {
    await page.goto(joinUrl(base, login.path || '/'), { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    const pw = await page.$$('input[type=password]');
    for (const el of pw) if (await el.isVisible().catch(() => false)) return null;
    return relPath(base, new URL(page.url()).pathname) || '/';
  } catch {
    return null;
  } finally {
    await page.close().catch(() => {});
  }
}

// Shob role er worker ekta pool share kore: ek sathe max N ta page test hoy
class Semaphore {
  constructor(n) {
    this.n = n;
    this.queue = [];
  }
  async acquire() {
    if (this.n > 0) {
      this.n--;
      return;
    }
    await new Promise((r) => this.queue.push(r));
  }
  release() {
    const next = this.queue.shift();
    if (next) next();
    else this.n++;
  }
}

// Ekta user er duita site er session. Session expire hole shudhu oi side abar login kore.
class Session {
  ctx = { legacy: null, new: null };
  homePath = { legacy: '/', new: '/' };
  pending = {};
  relogins = { legacy: 0, new: 0 };
  reused = { legacy: false, new: false };
  oldContexts = [];

  constructor(browser, cfg, user) {
    this.browser = browser;
    this.cfg = cfg;
    this.user = user;
  }

  baseOf(side) {
    return side === 'legacy' ? this.cfg.legacy.baseUrl : this.cfg.new.baseUrl;
  }

  swap(side, context, homePath) {
    // Purano context ekhni bondho kori na, onno worker oi context e page chalate pare
    if (this.ctx[side]) this.oldContexts.push(this.ctx[side]);
    this.ctx[side] = context;
    this.homePath[side] = homePath;
  }

  // fresh:false hole ager run er save kora login (cookie) reuse kore; sheta kaj na korle notun login kore save kore
  async login(side, { fresh = false } = {}) {
    const base = this.baseOf(side);
    const reuse = this.cfg.reuseSessions !== false;
    const file = sessionFile(base, this.user);
    if (reuse && !fresh && fs.existsSync(file)) {
      const ctx = await this.browser.newContext({ storageState: file, ignoreHTTPSErrors: true, viewport: { width: 1366, height: 900 } });
      const home = await checkSession(ctx, base, this.cfg.login);
      if (home) {
        this.swap(side, ctx, home);
        this.reused[side] = true;
        return;
      }
      await ctx.close().catch(() => {});
    }
    const s = await createSession(this.browser, base, this.user, this.cfg.login);
    if (reuse) {
      fs.mkdirSync(SESSIONS_DIR, { recursive: true });
      await s.context.storageState({ path: file }).catch(() => {});
    }
    this.reused[side] = false;
    this.swap(side, s.context, s.homePath);
  }

  async loginBoth() {
    const [a, b] = await Promise.allSettled([this.login('legacy'), this.login('new')]);
    if (a.status === 'rejected' || b.status === 'rejected') {
      await this.closeAll();
      const bad = a.status === 'rejected' ? ['legacy', a.reason] : ['new', b.reason];
      throw new Error(`${bad[0]} site: ${bad[1].message}`);
    }
  }

  async relogin(side, stale) {
    if (this.ctx[side] !== stale) return; // onno worker already kore felse
    if (this.relogins[side] >= MAX_RELOGIN) throw new Error(`too many re-logins on ${side} site`);
    if (!this.pending[side]) {
      this.relogins[side]++;
      this.pending[side] = this.login(side, { fresh: true }).finally(() => {
        this.pending[side] = null;
      });
    }
    await this.pending[side];
  }

  async closeAll() {
    await Promise.all([this.ctx.legacy, this.ctx.new, ...this.oldContexts].map((c) => (c ? c.close().catch(() => {}) : null)));
  }
}

export class Runner extends EventEmitter {
  state = { running: false, runId: null, progress: { done: 0, total: 0 }, logs: [] };
  stopFlag = false;

  emitEvent(e) {
    this.emit('event', e);
  }

  log(level, msg) {
    const e = { type: 'log', level, msg, t: Date.now() };
    this.state.logs.push(e);
    if (this.state.logs.length > 300) this.state.logs.shift();
    this.emitEvent(e);
  }

  progress(done, total) {
    this.state.progress = { done, total };
    this.emitEvent({ type: 'progress', done, total });
  }

  stop() {
    this.stopFlag = true;
    this.log('warn', 'Stop requested, finishing current pages…');
  }

  // opts: { mode: 'full' | 'quick' | 'deep', fromRun (deep er jonno quick run id), modules: ['/sc', ...] (order = priority) }
  start(cfg, roles = [], resumeId = null, opts = {}) {
    if (this.state.running) throw new Error('A run is already in progress');
    let runId;
    if (resumeId) {
      runId = path.basename(String(resumeId));
      if (!fs.existsSync(path.join(RUNS_DIR, runId))) throw new Error('Run not found to resume');
    } else runId = stamp();
    this.stopFlag = false;
    this.state = { running: true, runId, progress: { done: 0, total: 0 }, logs: [] };
    this.emitEvent({ type: 'started', runId });
    this.execute(cfg, roles, runId, !!resumeId, opts)
      .catch((e) => this.log('error', `Run crashed: ${e.message}`))
      .finally(() => {
        this.state.running = false;
        this.emitEvent({ type: 'done', runId });
      });
    return runId;
  }

  async execute(cfg, roles, runId, resume, opts = {}) {
    const dir = path.join(RUNS_DIR, runId);
    fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });

    let run;
    if (resume) {
      const prev = loadRun(dir);
      if (!prev) throw new Error('Nothing to resume (run data not found)');
      // Purano login failure gulo bad, abar try hobe
      const kept = prev.results.filter((r) => r.path !== '(login)');
      if (kept.length !== prev.results.length) saveResults(dir, kept);
      run = { ...prev, results: kept, finishedAt: null, stopped: false, resumedAt: Date.now() };
      // Resume e ager run er mode/module/role e chole
      if (prev.opts) opts = prev.opts;
      if (prev.roles?.length) roles = prev.roles;
      this.log('info', `Resuming ${runId}: ${kept.length} pages already done`);
    } else {
      run = { id: runId, startedAt: Date.now(), legacyUrl: cfg.legacy.baseUrl, newUrl: cfg.new.baseUrl, results: [], mode: opts.mode || 'full', opts, roles };
    }
    writeMeta(run, dir);

    const users = cfg.users.filter((u) => !roles.length || roles.includes(u.role));
    if (!users.length) {
      this.log('error', 'No users selected. Add a test user in Setup.');
      return;
    }
    if (!cfg.legacy.baseUrl || !cfg.new.baseUrl) {
      this.log('error', 'Legacy and New URL are required.');
      return;
    }

    // Two-pass: quick = shob page e shudhu data/access (filter, benchmark off); deep = quick e problem ba filter wala page e filter + screenshot
    const mode = opts.mode || 'full';
    if (mode === 'quick') cfg = { ...cfg, filters: { ...cfg.filters, enabled: false }, benchmark: { ...cfg.benchmark, enabled: false } };
    if (mode === 'deep') cfg = { ...cfg, filters: { ...cfg.filters, enabled: true }, screenshots: cfg.screenshots === 'off' ? 'off' : 'all' };
    const depth = Number(cfg.moduleDepth) || 1;

    const conc = Math.max(1, Math.min(MAX_WORKERS, Number(cfg.concurrency) || 1));
    if (conc > 1 && cfg.benchmark?.enabled !== false) {
      this.log('warn', 'Parallel run e benchmark off kora holo (timing noise hoy). Benchmark alada run e concurrency 1 diye chalan.');
      cfg = { ...cfg, benchmark: { ...cfg.benchmark, enabled: false } };
    }
    const parallelRoles = cfg.parallelRoles !== false;
    this.log('info', `Workers: ${conc} (shared by ${parallelRoles ? 'all roles at once' : 'one role at a time'}) · saved logins: ${cfg.reuseSessions !== false ? 'reuse' : 'off'} · screenshots: ${cfg.screenshots || 'all'} · filters: ${cfg.filters?.enabled !== false ? 'on' : 'off'} · benchmark: ${cfg.benchmark?.enabled !== false ? 'on' : 'off'}`);

    setLimits({ maxRows: Math.max(100, Number(cfg.maxRowsPerTable) || 20000), virtualMs: Math.max(5, Number(cfg.virtualScrollSec) || 90) * 1000, ignoreRequests: cfg.ignore?.requests || [] });
    const doneIds = new Set(run.results.map((r) => r.id));
    let done = 0;
    let total = 0;

    // Deep pass: quick run theke kon page abar (gobhir bhabe) test hobe; baki (Passed + filter nai) result copy kore final report puro rakhi
    let deepPaths = null;
    if (mode === 'deep') {
      const parent = opts.fromRun ? loadRun(path.join(RUNS_DIR, path.basename(String(opts.fromRun)))) : null;
      if (!parent) {
        this.log('error', 'Deep pass: quick run ta pawa jayni. Results theke ekta quick run select korun.');
        return;
      }
      deepPaths = new Map();
      let copied = 0;
      for (const r of parent.results) {
        if (r.path === '(login)') continue;
        if (roles.length && !roles.includes(r.role)) continue;
        const need = r.severity !== 'ok' || (r.hasFilters || 0) > 0 || (r.filters || []).length > 0;
        if (need) {
          if (!deepPaths.has(r.role)) deepPaths.set(r.role, []);
          deepPaths.get(r.role).push(r.path);
        } else if (!doneIds.has(r.id)) {
          const copy = { ...r, fromRun: parent.id };
          run.results.push(copy);
          appendResult(dir, copy);
          doneIds.add(r.id);
          copied++;
        }
      }
      const n = [...deepPaths.values()].reduce((a, l) => a + l.length, 0);
      this.log('info', `Deep pass from ${parent.id}: ${n} pages to re-test (failed, warning ba filter ache), ${copied} passed pages copied`);
      total += run.results.length;
      done += run.results.length;
      this.progress(done, total);
    }
    const ignorePaths = (cfg.ignore.paths || []).map((r) => new RegExp(r));
    const browser = await chromium.launch({ headless: cfg.headless !== false });

    // Shob role er jonno ekta shared pool: ek sathe max `conc` ta page test hoy, role jotoi thakuk
    const pool = new Semaphore(conc);

    const runUser = async (user) => {
        if (this.stopFlag) return;
        if (deepPaths && !deepPaths.has(user.role)) {
          this.log('info', `[${user.role}] deep pass e kono page nai, skip`);
          return;
        }
        this.log('info', `[${user.role}] logging in to both sites…`);
        const sess = new Session(browser, cfg, user);
        try {
          await sess.loginBoth();
          const reused = ['legacy', 'new'].filter((s) => sess.reused[s]);
          if (reused.length) this.log('info', `[${user.role}] saved login reused (${reused.join(' + ')}), no new login needed`);
        } catch (e) {
          this.log('error', `[${user.role}] ${e.message}`);
          const r = this.loginFailure(user.role, e.message);
          run.results.push(r);
          appendResult(dir, r);
          total++;
          done++;
          this.progress(done, total);
          return;
        }

        try {
          let paths = deepPaths ? [...deepPaths.get(user.role)] : (cfg.routes || []).filter((p) => typeof p === 'string' && !p.includes('{'));
          if (!paths.length && !deepPaths) {
            this.log('info', `[${user.role}] no route list, crawling both sites…`);
            const max = cfg.crawl.maxPages;
            const a = await crawl(sess.ctx.legacy, cfg.legacy.baseUrl, sess.homePath.legacy, { maxPages: max }, () => this.stopFlag);
            const b = await crawl(sess.ctx.new, cfg.new.baseUrl, sess.homePath.new, { maxPages: max }, () => this.stopFlag);
            paths = [...new Set([...a, ...b])];
            this.log('info', `[${user.role}] found ${paths.length} pages (legacy ${a.length}, new ${b.length})`);
          }
          paths = [...new Set(paths)].filter((p) => !ignorePaths.some((r) => r.test(p)));
          // Module batch: shudhu bachai kora module, ar module er order = priority
          if (opts.modules?.length) {
            const order = new Map(opts.modules.map((m, i) => [m, i]));
            paths = paths.filter((p) => order.has(moduleOf(p, depth))).sort((a, b) => order.get(moduleOf(a, depth)) - order.get(moduleOf(b, depth)));
            this.log('info', `[${user.role}] modules ${opts.modules.join(', ')}: ${paths.length} pages`);
          }
          const todo = paths.filter((p) => !doneIds.has(`${user.role}:${p}`));
          total += paths.length;
          done += paths.length - todo.length;
          this.progress(done, total);

          const queue = [...todo];
          const worker = async () => {
            while (!this.stopFlag) {
              const p = queue.shift();
              if (p === undefined) break;
              await pool.acquire();
              let result;
              try {
                result = await this.testWithRetry(cfg, user.role, p, sess, runId, browser);
              } finally {
                pool.release();
              }
              run.results.push(result);
              appendResult(dir, result);
              done++;
              this.progress(done, total);
              this.emitEvent({ type: 'result', result: { role: result.role, path: result.path, severity: result.severity, summary: result.summary } });
              const tag = { ok: 'PASS', warn: 'WARN', fail: 'FAIL' }[result.severity];
              this.log(result.severity === 'ok' ? 'ok' : result.severity, `${tag} ${user.role} ${p}${result.severity === 'ok' ? '' : ' — ' + result.summary}`);
              if (cfg.delayMs) await sleep(Number(cfg.delayMs));
            }
          };
          await Promise.all(Array.from({ length: Math.min(conc, Math.max(todo.length, 1)) }, worker));
        } finally {
          await sess.closeAll();
        }
    };

    try {
      if (parallelRoles) await Promise.all(users.map(runUser));
      else for (const user of users) await runUser(user);
    } finally {
      await browser.close().catch(() => {});
      run.finishedAt = Date.now();
      run.stopped = this.stopFlag;
      writeReport(run, dir);
      const c = counts(run.results);
      this.log('info', `Done. ${c.total} pages: ${c.ok} passed, ${c.warn} warning, ${c.fail} failed${this.stopFlag ? ' (stopped, Resume diye baki ta cholte pare)' : ''}`);
    }
  }

  loginFailure(role, message) {
    const empty = { status: 0, finalUrl: '', error: message };
    return {
      id: `${role}-login`, role, path: '(login)', module: '(login)', severity: 'fail', summary: message,
      issues: [{ sev: 'fail', field: 'Login', legacy: '', new: message }], filters: [], legacy: empty, new: empty, shots: {},
    };
  }

  // Session expire hole (page e login form dekha gele) oi side abar login kore page ta ekbar retry kore
  async testWithRetry(cfg, role, p, sess, runId, browser) {
    let r = await this.testPage(cfg, role, p, sess, runId, browser);
    const sides = ['legacy', 'new'].filter((s) => r.expired?.[s]);
    if (sides.length) {
      this.log('warn', `[${role}] session expired on ${sides.join(' + ')}, logging in again…`);
      try {
        await Promise.all(sides.map((s) => sess.relogin(s, r.ctxUsed[s])));
        r = await this.testPage(cfg, role, p, sess, runId, browser);
      } catch (e) {
        this.log('error', `[${role}] re-login failed: ${e.message}`);
      }
    }
    delete r.expired;
    delete r.ctxUsed;
    return r;
  }

  // Notun issue gulo result e jog kore severity/summary abar hishab kore
  addIssues(result, issues) {
    if (!issues.length) return;
    const rank = { ok: 0, warn: 1, fail: 2 };
    result.issues = [...result.issues, ...issues];
    for (const i of issues) if (rank[i.sev] > rank[result.severity]) result.severity = i.sev;
    const top = result.issues.find((i) => i.sev === result.severity);
    result.summary = top ? top.field : 'Same on both';
  }

  async shoot(page, runId, role, p, key) {
    const rel = `shots/${role}/${slug(p)}-${key}.png`;
    const file = path.join(RUNS_DIR, runId, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const ok = await page.screenshot({ path: file, fullPage: true, timeout: 15000 }).then(() => true, () => false);
    return ok ? rel : null;
  }

  async testPage(cfg, role, p, sess, runId, browser) {
    const lctx = sess.ctx.legacy;
    const nctx = sess.ctx.new;
    const sel = cfg.ignore.selectors || [];
    const mode = cfg.screenshots || 'all';
    const lurl = joinUrl(cfg.legacy.baseUrl, p);
    const nurl = joinUrl(cfg.new.baseUrl, p);
    const loadMs = cfg.loadTimeoutMs ?? 30000;
    const [lv, nv] = await Promise.all([visit(lctx, lurl, 30000, sel, loadMs), visit(nctx, nurl, 30000, sel, loadMs)]);

    const loginish = /login|signin|sign-in|auth/i.test(p);
    const expired = { legacy: !loginish && !!lv.data?.loginForm, new: !loginish && !!nv.data?.loginForm };

    // Smart recheck: ekta side faka, onno side e data thakle faka side ta slow load hoyeche kina dekhte
    // page reload kore (spinner na jawa porjonto) patient bhabe opekkha kore abar data nei
    const notes = [];
    let cmp = compare(lv, nv, cfg);
    if (!expired.legacy && !expired.new && cmp.severity !== 'ok' && lv.data && nv.data && isEmptyData(lv.data) !== isEmptyData(nv.data)) {
      const [name, v] = isEmptyData(lv.data) ? ['Legacy', lv] : ['New', nv];
      try {
        await v.page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
        const st = await settle(v.page, { ignore: sel, loadMs, patient: true });
        v.data = await extractData(v.page, sel);
        v.loaderVisible = st.loaderVisible;
        v.finalUrl = v.page.url();
        notes.push(`${name} page looked empty, re-checked after waiting for it to finish loading${st.loaderVisible ? ' (loader still visible after ' + Math.round(loadMs / 1000) + 's)' : ''}`);
        cmp = compare(lv, nv, cfg);
      } catch (e) {
        notes.push(`${name} re-check failed: ${e.message.split('\n')[0]}`);
      }
    }

    // Virtual table hole kototuku row scroll kore pelo seta note e dekhai (confidence er jonno)
    for (const [name, v] of [['Legacy', lv], ['New', nv]]) {
      for (const t of v.data?.tables || []) {
        if (t.virtual) {
          const ex = t.virtual.expected != null ? ` (table declares ${t.virtual.expected})` : '';
          notes.push(`${name} virtual table: read ${t.virtual.collected} rows by scrolling${ex}${t.virtual.complete ? '' : ', INCOMPLETE'}`);
        }
      }
    }

    const shots = {};
    const shootBoth = async () => {
      for (const [key, v] of [['legacy', lv], ['new', nv]]) {
        const rel = await this.shoot(v.page, runId, role, p, key);
        if (rel) shots[key] = rel;
      }
    };

    const side = (v) => ({ status: v.status, finalUrl: v.finalUrl, error: v.error || v.extractError, loaderVisible: !!v.loaderVisible });
    // data/table rows result e rakhi na: 5k page hole file boro hoye jay
    const result = { id: `${role}:${p}`, role, path: p, module: moduleOf(p, Number(cfg.moduleDepth) || 1), severity: cmp.severity, summary: cmp.summary, issues: cmp.issues, filters: [], notes, legacy: side(lv), new: side(nv), shots, expired, ctxUsed: { legacy: lctx, new: nctx } };

    const bail = expired.legacy || expired.new;
    // Filter off (quick pass): page e filter ache kina gune rakhi, jate deep pass e oi page filter shoho abar test hoy
    if (!bail && cfg.filters?.enabled === false && !lv.error && lv.data) {
      const fc = await detectFilters(lv.page);
      result.hasFilters = fc.selects.length + (fc.search ? 1 : 0) + (fc.dates ? 1 : 0);
    }
    if (!bail && (mode === 'all' || (mode === 'failed' && cmp.severity !== 'ok'))) await shootBoth();

    // Filter test: duita page ekhono default state e khola, tai ekhane chalai
    if (!bail && cfg.filters?.enabled !== false && !lv.error && !nv.error && lv.status < 400 && nv.status < 400 && lv.data && nv.data) {
      try {
        const f = await runFilterTests(lv.page, nv.page, lv.finalUrl, nv.finalUrl, cfg, () => this.stopFlag, (key, idx, pg) => this.shoot(pg, runId, role, p, `filter-${idx}-${key}`));
        if (f.expired) {
          expired.legacy = expired.legacy || f.expired.legacy;
          expired.new = expired.new || f.expired.new;
        }
        result.filters = f.tests;
        this.addIssues(result, f.issues);
      } catch (e) {
        this.log('warn', `[${role}] ${p} filter test error: ${e.message.split('\n')[0]}`);
      }
      // Filter e fail holeo screenshot chai (filter test er por page state bodle jay, tai abar load kori)
      if (mode === 'failed' && result.severity !== 'ok' && !shots.legacy && !shots.new && !expired.legacy && !expired.new) {
        await Promise.all([lv.page, nv.page].map((pg, i) => pg.goto(i ? nv.finalUrl : lv.finalUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).then(() => settle(pg)).catch(() => {})));
        await shootBoth();
      }
    }
    await Promise.all([lv.page.close().catch(() => {}), nv.page.close().catch(() => {})]);

    // Benchmark: load time + query count (page gulo bondho howar por, ek ek kore naap)
    if (!bail && !expired.legacy && !expired.new && cfg.benchmark?.enabled !== false && !lv.error && !nv.error && lv.status < 400 && nv.status < 400 && !this.stopFlag) {
      try {
        const b = await benchPage(browser, lctx, nctx, lv.finalUrl, nv.finalUrl, cfg);
        result.bench = b.bench;
        this.addIssues(result, b.issues);
      } catch (e) {
        this.log('warn', `[${role}] ${p} benchmark error: ${e.message.split('\n')[0]}`);
      }
    }
    return result;
  }
}
