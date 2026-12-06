# DiffPilot

Legacy (Laravel 8) vs new (Laravel 13) site parity tester. Role-wise login kore duita site er protita page compare kore: access (HTTP status), table data, form field, pagination total, error, menu. Theme, colour ba pixel compare kore na. Screenshot shudhu proof.

## Run (local)
Node 20+ lagbe.

```
start.bat            # first run e npm install + chromium install, tarpor http://localhost:4000
```
ba:
```
npm run setup
npm start
```
CLI: `npm run cli -- --role=admin,sales` (report `runs/<id>/report.html` e).

## Use
1. **Setup**: Legacy ar New URL, test user (role, email, password) add korun. Route list optional, na dile login er por menu/link crawl kore page khuje nibe.
2. **Run**: role select kore Start.
3. **Results**: filter, row click kore Legacy vs New diff ar screenshot. **Role matrix**: role x page grid.
4. Export: Excel ba HTML report (`runs/<id>/`).

## Config
`config.yaml`. Login field auto-detect hoy (password field, tar age-r input, submit button). Auto-detect fail korle `login.*` e selector din. `ignore.text` (regex) diye timestamp/format noise cell compare theke bad din, `ignore.columns` diye column, `ignore.paths` diye page.

## Notes
- Normal page shudhu GET kore dekhe, create/edit form submit kore na (same DB te data pollute hobe na).
- Parallel ar login reuse: Setup > Parallel workers (max 30) shob role mile ekta shared pool; "All roles at once" on thakle shob role ek sathe chole (role ek-ek kore na). Protita worker ~300 MB RAM nite pare, tai machine er RAM bujhe barate hobe (8 GB e ~10-15). "Reuse saved logins" on thakle login er por cookie `.sessions/` folder e save hoy (git e jay na), porer run e login page na khule seta diye shuru kore; session expire hole nijei notun login kore abar save kore. "Clear saved logins" diye muche fela jay (password bodlale ba onno user e gele).
- Two-pass ar module batch (boro site, 4-5k route): Run tab > Mode. (1) **Quick pass**: shob page e shudhu access + table data (filter, benchmark off), page e filter ache kina mone rakhe. (2) **Deep pass**: ekta quick run bachai korun; shudhu oi run er Failed/Warning ar filter-wala page e filter + screenshot chole, baki Passed page copy hoy, tai deep run er report-i final puro report. **Modules (batch)**: route list theke prothom path segment (`/sc`, `/report`) diye module; bachai kora module gulo-i chole, CLI te deya order e (priority). Results ar HTML/Excel report e module summary (pages/passed/warning/failed) ar module filter ache. `moduleDepth: 2` dile `/sc/report` level e bhag hoy. CLI: `npm run cli -- --mode=quick --modules=sc,report` tarpor `npm run cli -- --mode=deep --from=<quick run id>`.
- Bulk mode (boro route list, jemon 5k): Setup > "Bulk preset" (5 parallel worker, screenshot shudhu failed/warning, filter ar benchmark off) tarpor Save. Route list-e `php artisan route:list --json` file load korun (shudhu GET, `{param}` chara, debugbar/telescope/logout route nei). Result `runs/<id>/results.jsonl` e ek line ek page (append-only, 5k page-e ~2 MB), tai crash/Stop hole Results > "Resume run" diye baki page gulo cholbe (CLI: `npm run cli -- --resume=<id>`). Session expire hole (page e login form dekha gele) oi site e auto re-login kore page retry kore. Site er upor chap kom rakhte "Delay per page" din. Parallel run e benchmark auto off hoy (timing noise); benchmark alada run e 1 worker diye chalan. 60 page, 4 worker fake site e ~50 second lagse, real site er speed er upor nirbhor.
- Benchmark: protita page Legacy ar New alternate kore (cold cache, default 3 bar, median) khule load time, TTFB, request/size naape. Query count, query time, duplicate (N+1) query, server time ar memory Laravel Debugbar (`window.phpdebugbar`) theke pay; Debugbar na thakle `X-Query-Count` / `X-Query-Time` response header porbe. Production e Debugbar off thakle query column `-` dekhabe. Debugbar nijeo ektu overhead dey, tai duita site-e same obostha (on) rakhun. New site `slowerPct` (default 20%) beshi dhimo ba query beshi hole Warning.
- Filter test: page-er dropdown (<select>), search box, date range (type=date, datepicker text, ba "01/01/2026 - 31/01/2026" range picker, format nijei bujhe) duita site-e apply kore table row (cell por cell), row count ar total milay. Ek sathe duita filter (jemon status + date) o test hoy (default max 12 combo per page). Date range Setup-e dite paren (`2026-01-01..2026-01-31`), khali rakhle last 30 ar last 365 din. Shudhu "Filter/Search/Apply/Show/View/Report" button click kore, Save/Delete type button kokhono na. Test cholar majhkhane session expire hole auto re-login kore page abar chalay. Custom widget (select2, daterangepicker er internal state) shob somoy dhora jay na, tokhon Warning (Failed noy).
- Smart decision (empty ar slow page): (1) Legacy faka/blank ar New "No record found" (ba "No data available in table", Bangla "তথ্য নেই") dutoi empty dhora hoy, tai Failed noy, Passed. Legacy-te data ase ar New "No record found" hole ta asol Failed. (2) Page load-er por spinner/skeleton/"Loading..." dekha gele (visible loader) oita na jawa porjonto opekkha kore (Setup > Max loader wait, default 30 sec), tarpor screenshot ar data nei. Spinner 6 second text na bodlale decorative dhore age chole; decorative loader hole Setup-er "Ignore CSS selectors" e dile opekkha kore na. (3) Ekta side faka ar onno side e data thakle faka page reload kore patient bhabe (max loader wait porjonto) abar check kore; tokhon o loader ghurle Failed noy, Warning "still showing a loader (slow or stuck), data not compared". Re-check holo result-e blue note hishebe dekhay. (4) "of N entries" total New te na thakle ar table faka hole legacy 0 -er sathe mile dhore.
- Ajax search/filter wait: filter ba Search click er por ajax/fetch request shuru howar jonno 2 second grace dey, tarpor shob request shesh na howa porjonto (max loader wait) opekkha kore, ar data duibar (700ms fake) pore mile gele tobei pore ar screenshot ney. Analytics, websocket/broadcast, debugbar request gona hoy na; onno kono background/polling request bad dite `ignore.requests` (regex) e din. Trust rule: page nije "About 396 results" / "of N entries" / "Total records: N" bole kintu 0 row pora gele, ba duita faka kintu kono side ekhono load hocche, tahole kokhono Passed na, Warning ("data not compared" / "empty result not trusted").
- Virtual (windowed) table: shudhu dekha jay emon row DOM e thake, baki scroll korle ase. Tool eta nijei dhore (scroll container + aria-rowcount, ba ag-grid/MUI DataGrid/vue-virtual-scroller/cdk-virtual-scroll/Tabulator/react-window er class) ar container ta scroll kore shob row jomai (aria-rowindex ba position diye dedupe, infinite scroll hole height barle chaliye jay). Row count ar cell por cell compare tarpor hoy, "of N entries" na thakle table er declared aria-rowcount ta total hishebe dhore. Result e note thake: "New virtual table: read 5000 rows by scrolling (table declares 5000)". Puro porte na parle (limit/time/declared kom) row mismatch Failed na hoye Warning ("could not be fully read"). Config: `maxRowsPerTable` (default 20000), `virtualScrollSec` (ekta table e max 90 second). Shimabodhdhota: row ARIA role (role=row) ba <tr> chara shudhu <div> diye banano virtual list dhora jay na.
- Base path: New/Legacy URL e path thakle (`https://host/welcome-sales`) route (`/orders`) er age oi prefix boshe, ar crawl shudhu oi prefix er bhitorer link ney.
- Password `config.yaml` e plain text e thake; dashboard default e shudhu localhost e khola. `HOST=0.0.0.0` diye onno PC theke khola jay, kintu tokhon auth nai.
- Dynamic page (`/orders/123`) crawl e pattern-pro ekta sample nei. Beshi coverage er jonno `routes` dian.
- CAPTCHA/2FA support nai; test user der jonno eta bondho rakhun.
