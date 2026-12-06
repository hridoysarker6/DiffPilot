import { loadConfig } from './config.js';
import { Runner, RUNS_DIR } from './runner.js';

const roleArg = process.argv.find((a) => a.startsWith('--role='));
const roles = roleArg ? roleArg.slice(7).split(',') : [];

const runner = new Runner();
runner.on('event', (e) => {
  if (e.type === 'log') console.log(e.msg);
  if (e.type === 'done') {
    console.log(`Report: ${RUNS_DIR}\\${e.runId}\\report.html`);
    process.exit(0);
  }
});
const resumeArg = process.argv.find((a) => a.startsWith('--resume='));
// --mode=quick|deep --from=<quick run id> --modules=/sc,/report
const arg = (k) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || null;
// Git Bash "/report" ke "C:/Program Files/Git/report" banay; ar "report" (slash chara) o chole
const fixModule = (m) => {
  let x = m.trim().replace(/^[A-Za-z]:\/.*?\/Git(?=\/)/i, '');
  if (!x.startsWith('/')) x = `/${x}`;
  return x;
};
const opts = { mode: arg('mode') || 'full', fromRun: arg('from'), modules: arg('modules') ? arg('modules').split(',').filter(Boolean).map(fixModule) : [] };
runner.start(loadConfig(), roles, resumeArg ? resumeArg.slice(9) : null, opts);
