// Dev fixture: duita fake Laravel-moto site (legacy :5001, new :5002) with 2 roles, jate tool dry run kora jay.
// Run: node test/fake-sites.js
import express from 'express';

const USERS = { 'admin@test.com': 'admin', 'sales@test.com': 'sales' };
const ago = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear(); };
const ORDERS = [['1001', 'Rahim', '5,000', 'Paid', ago(5)], ['1002', 'Karim', '7,500', 'Due', ago(100)], ['1003', 'Salma', '3,200', 'Paid', ago(200)], ['1004', 'Nasir', '900', 'Due', ago(400)]];
const toDate = (dmy) => { const [d, m, y] = dmy.split('/').map(Number); return new Date(y, m - 1, d); };

function site(port, variant) {
  const app = express();
  app.use((req, _r, next) => {
    if (variant === 'new' && (req.url === '/welcome-sales' || req.url.startsWith('/welcome-sales/'))) req.url = req.url.slice('/welcome-sales'.length) || '/';
    next();
  });
  app.use(express.urlencoded({ extended: false }));
  // Benchmark test: legacy dhimo (300ms) ar beshi query (500, duplicate shoho), new druto (50ms) ar kom query (5)
  app.use((_q, _r, next) => setTimeout(next, variant === 'legacy' ? 300 : 50));
  const dbg = () => {
    const n = variant === 'legacy' ? 500 : 5;
    const statements = Array.from({ length: n }, (_, i) => ({ sql: variant === 'legacy' ? `select * from orders where id = ${i}` : `select * from orders where status = 'p${i}'`, duration: 0.0004 }));
    return JSON.stringify({ datasets: { x1: { queries: { nb_statements: n, accumulated_duration: n * 0.0004, statements }, time: { duration: variant === 'legacy' ? 0.28 : 0.04 }, memory: { peak_usage: 8 * 1048576 } } } });
  };
  let epoch = 1;
  let count = 0;
  app.use((_q, _r, next) => {
    if (variant === 'new' && ++count === 30) epoch++;
    next();
  });
  const roleOf = (req) => {
    const c = req.headers.cookie || '';
    return (c.match(/ep=(\d+)/)?.[1] || '') === String(epoch) ? c.match(/role=(\w+)/)?.[1] : undefined;
  };
  const layout = (role, body) => `<!doctype html><html><head><title>App</title></head><body class="${variant}">
    <aside class="sidebar"><a href="/dashboard">Dashboard</a><a href="/orders">Orders</a>${role === 'admin' ? '<a href="/users">Users</a>' : ''}<a href="/logout">Logout</a></aside><main>${body}</main>${variant === 'new' ? '<div id="phpdebugbar"><nav><a href="#">Queries</a><a href="#">Timeline</a></nav><table><thead><tr><th>SQL</th></tr></thead><tbody><tr><td>select 1</td></tr></tbody></table></div>' : ''}<script>window.phpdebugbar=${dbg()}</script></body></html>`;
  const guard = (roles) => (req, res, next) => {
    const r = roleOf(req);
    if (!r) return res.redirect('/login');
    if (roles && !roles.includes(r)) return res.status(403).send('Forbidden');
    req.role = r;
    next();
  };

  app.get('/login', (_q, res) => res.send('<form method="post" action="/login"><input name="userEmail" placeholder="User Email"><input name="pass" type="password"><button type="submit">Login</button></form>'));
  app.post('/login', (req, res) => {
    const role = USERS[req.body.userEmail];
    if (!role || req.body.pass !== 'secret') return res.status(401).send('<div class="alert-danger">Invalid credentials</div><form method="post"><input name="userEmail" placeholder="User Email"><input name="pass" type="password"><button type="submit">Login</button></form>');
    res.set('Set-Cookie', [`role=${role}; Path=/`, `ep=${epoch}; Path=/`]).redirect('/dashboard');
  });
  app.get('/logout', (_q, res) => res.set('Set-Cookie', 'role=; Path=/; Max-Age=0').redirect('/login'));
  app.get('/dashboard', guard(), (req, res) => res.send(layout(req.role, `<h1>Dashboard</h1><div class="stat-card">Total orders ${ORDERS.length}</div>`)));
  app.get('/orders', guard(), (req, res) => {
    let rows = ORDERS.map((o, i) => (variant === 'new' && i === 1 ? [o[0], o[1], '7,000', o[3], o[4]] : o));
    const { status, q, from_date, to_date } = req.query;
    // new site bug: status=Due filter ignored, ar from_date ignored
    if (status && !(variant === 'new' && status === 'Due')) rows = rows.filter((r) => r[3] === status);
    if (q) rows = rows.filter((r) => r[1].toLowerCase().includes(q.toLowerCase()));
    if (from_date && variant !== 'new' && /^\d{2}\/\d{2}\/\d{4}$/.test(from_date)) rows = rows.filter((r) => toDate(r[4]) >= toDate(from_date));
    if (to_date && /^\d{2}\/\d{2}\/\d{4}$/.test(to_date)) rows = rows.filter((r) => toDate(r[4]) <= toDate(to_date));
    const form = '<form method="get" action="/orders"><select name="status"><option value="">All</option><option>Paid</option><option>Due</option></select><input name="from_date" placeholder="dd/mm/yyyy"><input name="to_date" placeholder="dd/mm/yyyy"><input type="search" name="q" placeholder="Search customer"><button type="submit">Filter</button></form>';
    const trs = rows.map((r, i) => '<tr><td>' + (i + 1) + '</td><td>' + r[0] + '</td><td>' + r[1] + '</td><td>৳ ' + r[2] + '</td><td>' + r[3] + '</td><td>' + r[4] + '</td></tr>').join('');
    res.send(layout(req.role, '<h1>Orders</h1>' + form + '<table><thead><tr><th>#</th><th>Order</th><th>Customer</th><th>Amount</th><th>Status</th><th>Date</th></tr></thead><tbody>' + trs + '</tbody></table><p>Showing 1 to ' + rows.length + ' of ' + rows.length + ' entries</p><a href="/orders/create">New</a>'));
  });
  // new site bug: sales role forbidden on create
  app.get('/orders/create', guard(variant === 'new' ? ['admin'] : null), (req, res) =>
    res.send(layout(req.role, `<h1>Create order</h1><form method="post"><label for="c">Customer</label><input id="c" name="customer" required><select name="status"><option>Paid</option><option>Due</option>${variant === 'legacy' ? '<option>Partial</option>' : ''}</select><button type="submit">Save</button></form>`)));
  app.get('/users', guard(['admin']), (req, res) => res.send(layout(req.role, '<h1>Users</h1><table><thead><tr><th>Name</th></tr></thead><tbody><tr><td>Admin</td></tr></tbody></table>')));
  // 60 ta bulk page; new site e 10 ta te 1 ta cell bhul
  app.get('/bulk/:n', guard(), (req, res) => {
    const n = Number(req.params.n);
    const v = variant === 'new' && n % 10 === 0 ? 'X' + n : 'V' + n;
    res.send(layout(req.role, '<h1>Bulk ' + n + '</h1><table><thead><tr><th>Key</th><th>Value</th></tr></thead><tbody><tr><td>k1</td><td>' + v + '</td></tr><tr><td>k2</td><td>fixed</td></tr></tbody></table>'));
  });

  // ---- Smart decision test pages ----
  const tbl = (rows) => '<table><thead><tr><th>Name</th><th>Qty</th></tr></thead><tbody>' + rows + '</tbody></table>';
  const DATA = '<tr><td>Apple</td><td>5</td></tr><tr><td>Mango</td><td>7</td></tr>';
  const loaderPage = (role, ms, fillWith) =>
    layout(role, '<h1>Stock</h1><div class="spinner" id="sp" style="width:20px;height:20px">Loading...</div>' + tbl('') +
      (ms === Infinity ? '' : '<script>setTimeout(function(){document.getElementById("sp").style.display="none";document.querySelector("tbody").innerHTML=' + JSON.stringify(fillWith) + '},' + ms + ')</script>'));

  // 1) Legacy faka table, new "No record found": dutoi empty, PASS howa uchit
  app.get('/empty', guard(), (req, res) =>
    res.send(layout(req.role, '<h1>Empty</h1>' + (variant === 'legacy' ? tbl('') : tbl('<tr><td colspan="2">No record found</td></tr>') + '<p>No record found</p>'))));

  // 2) Legacy 4 second spinner tarpor data, new sathe sathe data: PASS (legacy er jonno opekkha kora uchit)
  app.get('/slow4', guard(), (req, res) => res.send(variant === 'legacy' ? loaderPage(req.role, 4000, DATA) : layout(req.role, '<h1>Stock</h1>' + tbl(DATA))));

  // 3) Legacy 10 second spinner tarpor data: prothom pass e giveup, recheck e patient wait kore PASS hobe
  app.get('/slow10', guard(), (req, res) => res.send(variant === 'legacy' ? loaderPage(req.role, 10000, DATA) : layout(req.role, '<h1>Stock</h1>' + tbl(DATA))));

  // 4) Legacy spinner kokhono jay na (hung), new e data: WARNING "still showing a loader", FAIL noy
  app.get('/hung', guard(), (req, res) => res.send(variant === 'legacy' ? loaderPage(req.role, Infinity, DATA) : layout(req.role, '<h1>Stock</h1>' + tbl(DATA))));

  // 5) Legacy e data ase, new "No record found": asol FAIL
  app.get('/realmiss', guard(), (req, res) => res.send(layout(req.role, '<h1>Stock</h1>' + (variant === 'legacy' ? tbl(DATA) : tbl('<tr><td colspan="2">No record found</td></tr>')))));

  // ---- Virtual table test: legacy 300 row normal table, new windowed (virtual) grid ----
  const N = 300;
  const nameOf = (i, bug) => (bug && i === 150 ? 'BUGGED' : 'Item ' + i);
  const legacyTable = () => '<table><thead><tr><th>ID</th><th>Name</th></tr></thead><tbody>' + Array.from({ length: N }, (_, i) => '<tr><td>' + (i + 1) + '</td><td>Item ' + (i + 1) + '</td></tr>').join('') + '</tbody></table>';
  const virtualGrid = (declared, bug) =>
    '<div role="grid" aria-rowcount="' + declared + '" id="g" style="height:300px;overflow:auto;position:relative;border:1px solid #ccc">' +
    '<div role="row" aria-rowindex="1" style="height:30px"><div role="columnheader">ID</div><div role="columnheader">Name</div></div>' +
    '<div id="sp" style="height:' + N * 30 + 'px;position:relative"></div></div>' +
    '<script>(function(){var g=document.getElementById("g"),sp=document.getElementById("sp"),H=30,N=' + N + ',bug=' + bug + ';' +
    'function r(){var st=Math.max(0,Math.floor(g.scrollTop/H)-2),en=Math.min(N,st+16);sp.innerHTML="";' +
    'for(var i=st;i<en;i++){var d=document.createElement("div");d.setAttribute("role","row");d.setAttribute("aria-rowindex",String(i+2));' +
    'd.style.cssText="position:absolute;left:0;right:0;height:30px;top:"+(i*H)+"px";' +
    'var n=(bug&&i+1===150)?"BUGGED":"Item "+(i+1);' +
    'd.innerHTML="<div role=gridcell aria-colindex=1>"+(i+1)+"</div><div role=gridcell aria-colindex=2>"+n+"</div>";sp.appendChild(d)}}' +
    'g.addEventListener("scroll",r);r()})()</script>';

  // Same data (300 row) legacy table vs new virtual grid: PASS (virtual grid scroll kore porte hobe)
  app.get('/vtable', guard(), (req, res) => res.send(layout(req.role, '<h1>Big list</h1>' + (variant === 'legacy' ? legacyTable() : virtualGrid(N + 1, false)))));
  // New e row 150 bhul: ekta row FAIL hobe
  app.get('/vbug', guard(), (req, res) => res.send(layout(req.role, '<h1>Big list</h1>' + (variant === 'legacy' ? legacyTable() : virtualGrid(N + 1, true)))));
  // New grid declares 401 kintu 300 ta render kore: incomplete, WARNING
  app.get('/vpartial', guard(), (req, res) => res.send(layout(req.role, '<h1>Big list</h1>' + (variant === 'legacy' ? legacyTable() : virtualGrid(N + 101, false)))));

  // ---- Ajax search report (screenshot er moto): Search click -> 600ms por fetch -> "About N results" ----
  const FO = Array.from({ length: 60 }, (_, i) => ({ id: 1000 + i, name: 'FO ' + i, channel: i % 3 === 0 ? 'Other' : 'Bright' }));
  const reportPage = (role, api) =>
    layout(role, '<h1>FO Performance Report</h1><div class="filters"><select name="channel"><option value="">Select Channel</option><option>Bright</option><option>Other</option></select>' +
      '<button type="button" id="go">Search</button><span id="dots" style="display:none"><i class="dot-anim" style="display:inline-block;width:8px;height:8px;background:pink;animation:blink 1s infinite"></i></span></div>' +
      '<style>@keyframes blink{50%{opacity:.2}}</style><div id="res"><p>About results</p></div>' +
      '<script>document.getElementById("go").onclick=function(){var c=document.querySelector("[name=channel]").value;setTimeout(function(){' +
      'document.getElementById("dots").style.display="inline";fetch("' + api + '?channel="+encodeURIComponent(c)).then(function(r){return r.json()}).then(function(rows){' +
      'document.getElementById("dots").style.display="none";document.getElementById("res").innerHTML="<p>About "+rows.length+" results</p><table><thead><tr><th>FO ID</th><th>FO Name</th><th>Channel</th></tr></thead><tbody>"+' +
      'rows.map(function(r){return "<tr><td>"+r.id+"</td><td>"+r.name+"</td><td>"+r.channel+"</td></tr>"}).join("")+"</tbody></table>"})},600)}</script>');
  const apiDelay = (slowLegacyMs) => (req, res) => {
    const rows = FO.filter((f) => !req.query.channel || f.channel === req.query.channel);
    setTimeout(() => res.json(rows), variant === 'legacy' ? slowLegacyMs : 1500);
  };
  app.get('/report', guard(), (req, res) => res.send(reportPage(req.role, '/api/report')));
  app.get('/api/report', guard(), apiDelay(6000));
  // Legacy er ajax 40 second: time limit (20s) er beshi, tai "still loading" Warning howa uchit, Passed noy
  app.get('/report-slow', guard(), (req, res) => res.send(reportPage(req.role, '/api/report-slow')));
  app.get('/api/report-slow', guard(), apiDelay(40000));
  app.listen(port, () => console.log(`${variant} site on http://localhost:${port}`));
}

site(5001, 'legacy');
site(5002, 'new');
