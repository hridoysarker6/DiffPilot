import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = process.env.DIFFPILOT_CONFIG || path.join(ROOT, 'config.yaml');

export const DEFAULTS = {
  legacy: { baseUrl: '' },
  new: { baseUrl: '' },
  login: { path: '', emailSelector: '', passwordSelector: '', submitSelector: '' },
  users: [],
  routes: [],
  crawl: { maxPages: 60 },
  ignore: { paths: [], columns: [], text: [], selectors: [] },
  compare: { fieldKey: 'name' },
  filters: { enabled: true, maxOptions: 8, maxControls: 3, search: true, dates: true, dateRanges: [], combine: true, comboOptions: 2, maxCombos: 12 },
  benchmark: { enabled: true, runs: 3, slowerPct: 20, minDeltaMs: 150 },
  concurrency: 1, // 1-30 parallel worker (shob role mile)
  moduleDepth: 1, // module (batch) = route er prothom koyta segment: 1 hole /sc/fo-report -> /sc
  parallelRoles: true, // shob role ek sathe chole
  reuseSessions: true, // login cookie .sessions/ e save kore porer run e reuse
  screenshots: 'all', // all | failed | off
  maxRowsPerTable: 20000, // table e max koto row porbe (virtual table scroll shoho)
  virtualScrollSec: 90, // ekta virtual table scroll korte max koto second
  loadTimeoutMs: 30000, // spinner/loader na jawa porjonto max opekkha (ms)
  delayMs: 0, // protita page er por worker er opekkha (site er upor chap kom rakhte)
  headless: true,
};

export function loadConfig() {
  const c = fs.existsSync(FILE) ? YAML.parse(fs.readFileSync(FILE, 'utf8')) || {} : {};
  return {
    ...DEFAULTS,
    ...c,
    legacy: { ...DEFAULTS.legacy, ...c.legacy },
    new: { ...DEFAULTS.new, ...c.new },
    login: { ...DEFAULTS.login, ...c.login },
    crawl: { ...DEFAULTS.crawl, ...c.crawl },
    ignore: { ...DEFAULTS.ignore, ...c.ignore },
    compare: { ...DEFAULTS.compare, ...c.compare },
    filters: { ...DEFAULTS.filters, ...c.filters },
    benchmark: { ...DEFAULTS.benchmark, ...c.benchmark },
    users: c.users || [],
    routes: c.routes || [],
  };
}

export function saveConfig(cfg) {
  fs.writeFileSync(FILE, YAML.stringify(cfg));
}
