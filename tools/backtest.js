/* Scout — does the draft score predict real games? Reads the games in
   cache/matches, scores each draft with web/draft.js and compares with the winner.

     node tools/backtest.js                 every 5v5 game on the Rift
     node tools/backtest.js --queue 0,700   only customs and Clash (closer to real drafts)
     node tools/backtest.js --tier diamond_plus

   How to read it: a scale of 1 means a term is worth exactly what the simulator
   says, 0 that it says nothing about the winner. If the +/- crosses 0, the
   games can't confirm the term. Player comfort isn't tested here: the reports
   know the players' games after the fact. */
"use strict";
const fs = require("fs"), path = require("path"), zlib = require("zlib"), os = require("os");
const { Worker, isMainThread, parentPort, workerData } = require("worker_threads");
const root = path.join(__dirname, "..");
const QUEUES = [420, 440, 400, 700, 0, 430, 490];
const DAY = 24 * 3600 * 1000;

if (!isMainThread) {
  const E = require("../web/draft.js"), out = [];
  for (const f of workerData.files) {
    let i;
    try { i = JSON.parse(zlib.gunzipSync(fs.readFileSync(f))); } catch (e) { continue; }
    i = i.info || i;
    if (i.mapId !== 11 || !workerData.queues.includes(i.queueId) || (i.gameDuration || 0) < 600) continue;
    const t = [[-1, -1, -1, -1, -1], [-1, -1, -1, -1, -1]];
    let win = null;
    i.participants.forEach((p) => { const r = E.ROLES.indexOf(p.teamPosition); if (r >= 0) t[p.teamId === 100 ? 0 : 1][r] = p.championId; if (p.teamId === 100) win = p.win; });
    if (win != null && t.flat().every((c) => c > 0)) out.push([t, win ? 1 : 0, i.gameDuration / 60]);
  }
  parentPort.postMessage(out);
} else main();

async function main() {
  const arg = (n, d) => { const k = process.argv.indexOf("--" + n); return k > 0 ? process.argv[k + 1] : d; };
  const E = require("../web/draft.js");
  const read = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
  const tier = arg("tier", "emerald_plus"), dir = path.join(root, "cache/ugg/matrix");
  const newest = (a, b) => { const k = (f) => f.split("+")[0].split("_").map(Number); const [x, y] = [k(a), k(b)]; return x[0] - y[0] || x[1] - y[1]; };
  const table = fs.existsSync(dir) && fs.readdirSync(dir).filter((f) => f.endsWith(`_${tier}.json`)).sort(newest).pop();
  if (!table) { console.error("Pas de table u.gg : ouvre une fois la page Draft."); process.exit(1); }
  const queues = arg("queue") ? arg("queue").split(",").map(Number) : QUEUES;
  const md = path.join(root, "cache/matches"), files = fs.readdirSync(md).filter((f) => f.endsWith(".json.gz")).map((f) => path.join(md, f));
  const n = Math.max(1, Math.min(6, os.cpus().length - 2));
  const parts = await Promise.all(Array.from({ length: n }, (_, k) => new Promise((ok, no) => {
    new Worker(__filename, { workerData: { files: files.filter((_, i) => i % n === k), queues } }).on("message", ok).on("error", no);
  })));

  const styles = read(path.join(root, "scoutlib/styles.json")).champs, prof = read(path.join(root, "scoutlib/profiles.json")).champs;
  const st = fs.readdirSync(path.join(root, "cache/static")).filter((f) => f.startsWith("champion_"))
    .map((f) => path.join(root, "cache/static", f)).sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs).pop();
  const champs = {};
  Object.values(read(st).data).forEach((c) => (champs[c.key] = [c.id, c.name, styles[c.id], prof[c.id]]));
  const team = read(path.join(root, "scoutlib/ratings.json"));
  const M = E.buildModel({ ...read(path.join(dir, table)), champs, team }, { samples: 1 });
  const G = parts.flat().filter(([t]) => t.flat().every((c) => champs[c]));
  if (G.length < 50) { console.log(`${G.length} games : trop peu pour conclure.`); return; }
  const X = [], y = [], lean = [];
  G.forEach(([t, w]) => { const S = E.newState(M); S.picks = t; const b = E.breakdown(M, S), T = b.totals; X.push([T.lane, T.syn, T.team]); lean.push(b.team[0].tempo - b.team[1].tempo); y.push(w); });

  const age = (Date.now() - fs.statSync(path.join(dir, table)).mtimeMs) / DAY;
  console.log(`${G.length} games, table ${table} (${age.toFixed(0)} j), bleu gagne ${(100 * mean(y)).toFixed(1)} %\n`);
  const f = fit(X, y);
  ["Lanes", "Synergies u.gg", "Contres hors lane"].forEach((l, k) => console.log(`${l.padEnd(18)} échelle ${f.b[k + 1].toFixed(2).padStart(6)} +/- ${(1.96 * f.se[k + 1]).toFixed(2)}`));
  const total = X.map((x) => x[0] + x[1] + x[2]), g = fit(total.map((v) => [v]), y);
  console.log(`${"Total".padEnd(18)} échelle ${g.b[1].toFixed(2).padStart(6)} +/- ${(1.96 * g.se[1]).toFixed(2)}`);
  const len = fit(total.map((v, i) => [v, lean[i], lean[i] * E.lengthEffect(M, G[i][2])]), y);
  console.log(`${"Early / late".padEnd(18)} échelle ${len.b[3].toFixed(2).padStart(6)} +/- ${(1.96 * len.se[3]).toFixed(2)}  (selon la durée de la game)`);
  console.log(`\nBon vainqueur le mieux classé (0,5 = hasard) : ${auc(total, y).toFixed(3)}\nPrédit -> réel :`);
  const o = total.map((v, i) => [E.expit(v), y[i]]).sort((a, b) => a[0] - b[0]), q = Math.min(6, Math.floor(o.length / 50));
  for (let k = 0; k < q; k++) { const s = o.slice(Math.floor((k * o.length) / q), Math.floor(((k + 1) * o.length) / q)); console.log(`  ${(100 * mean(s.map((x) => x[0]))).toFixed(1)} % -> ${(100 * mean(s.map((x) => x[1]))).toFixed(1)} %  (${s.length} games)`); }
}

function mean(a) { return a.reduce((t, v) => t + v, 0) / a.length; }
function auc(s, y) {
  const o = s.map((v, i) => [v, y[i]]).sort((a, b) => a[0] - b[0]);
  let r = 0, p = 0;
  o.forEach(([, w], i) => { if (w) { r += i + 1; p++; } });
  return (r - (p * (p + 1)) / 2) / (p * (o.length - p));
}
// logistic regression with an intercept: coefficients and standard errors
function fit(X, y) {
  const Z = X.map((x) => [1, ...x]), n = Z[0].length;
  let b = Array(n).fill(0), inv;
  for (let it = 0; it < 25; it++) {
    const H = Array.from({ length: n }, () => Array(n).fill(0)), g = Array(n).fill(0);
    Z.forEach((z, i) => {
      const p = 1 / (1 + Math.exp(-z.reduce((t, v, k) => t + v * b[k], 0)));
      for (let a = 0; a < n; a++) { g[a] += z[a] * (y[i] - p); for (let c = 0; c < n; c++) H[a][c] += z[a] * z[c] * p * (1 - p); }
    });
    inv = invert(H);
    b = b.map((v, a) => v + inv[a].reduce((t, x, c) => t + x * g[c], 0));
  }
  return { b, se: inv.map((r, a) => Math.sqrt(r[a])) };
}
function invert(A) {
  const n = A.length, M = A.map((r, i) => [...r, ...r.map((_, j) => +(i === j))]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
    [M[i], M[p]] = [M[p], M[i]];
    const d = M[i][i] || 1e-12;
    M[i] = M[i].map((v) => v / d);
    for (let r = 0; r < n; r++) if (r !== i) { const f = M[r][i]; M[r] = M[r].map((v, c) => v - f * M[i][c]); }
  }
  return M.map((r) => r.slice(n));
}
