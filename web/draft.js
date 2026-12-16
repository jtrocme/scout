/* Scout — draft simulator. Pure logic, no DOM: runs in a Web Worker
   (draftworker.js) and under Node for tests.

   A draft is scored in log-odds for BLUE, the sum of:
   - lanes: u.gg win rate of each champion against its lane opponent (shrunk
     towards what the two champions' own win rates predict);
   - synergy: how much better a u.gg duo (top-jungle, mid-jungle,
     jungle-support, ADC-support) does than its two champions on their own;
   - comfort: has the player actually played the champion (games, mastery);
   - comp style: engage / peel / poke. Peel beats engage, poke beats peel,
     engage beats poke, and a team that commits to one style gets a bonus.

   Both sides draft to maximise their own score. At each step every serious
   option is tried, the rest of the draft is played out greedily by both
   sides, and the option with the best final score is kept. A pick whose role
   the opponent hasn't filled yet is scored against the answers still open to
   them, so safe blind picks go first and counter-picks come last.
*/
(function (root) {
  "use strict";
  const ROLES = ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"];
  // u.gg duo files: a champion in the first role lists its partners in the second
  const PAIRS = [[0, 1], [2, 1], [1, 4], [3, 4]];
  const STYLES = ["Engage", "Peel", "Poke"];
  // tournament draft: 3 bans each, 3 picks each, 2 bans each, 2 picks each
  const ORDER = [
    ["ban", 0], ["ban", 1], ["ban", 0], ["ban", 1], ["ban", 0], ["ban", 1],
    ["pick", 0], ["pick", 1], ["pick", 1], ["pick", 0], ["pick", 0], ["pick", 1],
    ["ban", 1], ["ban", 0], ["ban", 1], ["ban", 0],
    ["pick", 1], ["pick", 0], ["pick", 0], ["pick", 1],
  ].map(([kind, side]) => ({ kind, side }));

  const DEFAULTS = {
    weights: { lane: 1, syn: 1, comfort: 1, style: 1 },
    minShare: 0.003,   // a champion counts in a role from 0.3 % of its games
    kBase: 400,        // shrinkage (in games) of a champion's win rate in a role
    kLane: 300,        // ... of a lane matchup towards the two win rates
    kDuo: 300,         // ... of a duo towards no synergy
    offRole: 0.47,     // win rate assumed for a champion u.gg barely sees in that role
    rho: 0.6,          // weight of the opponent's best answer to an exposed pick (rest: their 5 best)
    tri: 1.0,          // triangle (peel > engage > poke > peel) scale, in log-odds
    ident: 0.5,        // commitment to one style, in log-odds
    candidates: 8,     // options played out per step
  };

  const NEUTRAL = -0.12; // comfort of a player we know nothing about

  const logit = (p) => Math.log(p / (1 - p));
  const expit = (x) => 1 / (1 + Math.exp(-x));

  // -------------------------------------------------------------------
  // Player comfort, from a scouting report
  // -------------------------------------------------------------------
  /** {ROLE: {player, unplayed, champs: {id: {v, g, gRole, wr, pts}}}} for one team.
      `report` may be null (no data on this team: everyone neutral). */
  function comfortFromReport(report) {
    const out = {};
    // no report: as if every champion had been played a little (between unplayed -0.35 and a main ~0)
    ROLES.forEach((role) => (out[role] = { player: null, unplayed: report ? 0 : NEUTRAL, champs: {} }));
    if (!report) return out;
    const accounts = {};
    (report.players || []).forEach((p) => (accounts[p.role] = accounts[p.role] || []).push(p));
    (report.smurfPlayers || []).forEach((p) => p.smurfOf && (accounts[p.smurfOf.role] = accounts[p.smurfOf.role] || []).push(p));
    ROLES.forEach((role) => {
      const accs = accounts[role];
      if (!accs || !accs.length) return;
      const main = accs.find((p) => !p.smurfOf) || accs[0];
      const acc = {};
      accs.forEach((p) => {
        (p.champions || []).forEach((c) => {
          const a = (acc[c.champ] = acc[c.champ] || { g: 0, gRole: 0, w: 0, pts: 0 });
          a.g += c.g; a.gRole += (c.roles || {})[role] || 0; a.w += (c.wr || 0) * c.g;
        });
        (p.masteryTop || []).forEach((m) => {
          const a = (acc[m.champ] = acc[m.champ] || { g: 0, gRole: 0, w: 0, pts: 0 });
          a.pts = Math.max(a.pts, m.points || 0);
        });
      });
      const champs = {};
      Object.entries(acc).forEach(([id, a]) => {
        const geff = a.gRole + 0.3 * (a.g - a.gRole) + Math.min(a.pts / 25000, 8);
        const level = 1 - Math.exp(-geff / 6);
        const perf = a.g ? (a.w + 5) / (a.g + 10) - 0.5 : 0;
        champs[id] = { v: -0.35 * (1 - level) + 0.8 * perf * level, g: a.g, gRole: a.gRole, wr: a.g ? a.w / a.g : null, pts: a.pts, pool: geff >= 2 };
      });
      out[role] = { player: main.name, unplayed: -0.35, champs };
    });
    return out;
  }

  // -------------------------------------------------------------------
  // Model: lookup tables built once per data set / settings
  // -------------------------------------------------------------------
  /** data: /api/draft/data. opts: {weights, comfort: [blue, red] (comfortFromReport),
      target: [blue style index or null, red], styles: {id: [e, p, k]} overrides}. */
  function buildModel(data, opts) {
    const o = Object.assign({}, DEFAULTS, opts, { weights: Object.assign({}, DEFAULTS.weights, opts.weights) });
    let maxId = 0;
    Object.keys(data.champs).forEach((id) => (maxId = Math.max(maxId, +id)));
    const N = maxId + 1;
    const offRole = logit(o.offRole);

    const base = ROLES.map(() => new Map());
    const lanes = ROLES.map(() => new Map());
    const games = ROLES.map(() => new Map());
    const meta = ROLES.map(() => []);
    ROLES.forEach((role, ri) => {
      const R = data.roles[role] || { games: 0, champs: {} };
      Object.entries(R.champs).forEach(([id, [w, g]]) => {
        base[ri].set(+id, logit((w + o.kBase * o.offRole) / (g + o.kBase)) * (g / (g + 50)) + offRole * (50 / (g + 50)));
        if (g >= o.minShare * R.games) meta[ri].push(+id);
      });
      Object.entries(R.champs).forEach(([id, [, , vs]]) => {
        const a = +id;
        Object.entries(vs).forEach(([opp, [w, g]]) => {
          const prior = expit(baseOf(ri, a) - baseOf(ri, +opp));
          lanes[ri].set(a * N + +opp, logit((w + o.kLane * prior) / (g + o.kLane)));
          games[ri].set(a * N + +opp, g);
        });
      });
    });
    function baseOf(ri, c) { const b = base[ri].get(c); return b === undefined ? offRole : b; }

    const duos = PAIRS.map(([ra, rb]) => {
      const m = new Map();
      const D = (data.duos || {})[ROLES[ra]] || {};
      Object.entries(D).forEach(([id, mates]) => {
        Object.entries(mates).forEach(([mate, [w, g]]) => {
          const prior = expit(baseOf(ra, +id) + baseOf(rb, +mate));
          m.set(+id * N + +mate, logit((w + o.kDuo * prior) / (g + o.kDuo)) - logit(prior));
        });
      });
      return m;
    });

    const style = new Float64Array(N * 3);
    Object.entries(data.champs).forEach(([id, c]) => {
      const s = (o.styles && o.styles[id]) || c[2] || [1, 1, 1];
      for (let k = 0; k < 3; k++) style[+id * 3 + k] = s[k] / 5;
    });

    // comfort[side][ri]: Float64Array by champion; pool: who each player really plays
    const comfort = [0, 1].map((side) => ROLES.map((role) => {
      const c = ((o.comfort || [])[side] || {})[role] || { unplayed: 0, champs: {} };
      const arr = new Float64Array(N).fill(c.unplayed || 0);
      Object.entries(c.champs).forEach(([id, x]) => (arr[+id] = x.v));
      return arr;
    }));
    // candidates per role: champions u.gg sees there + the players' own picks there
    const cands = ROLES.map((role, ri) => {
      const s = new Set(meta[ri]);
      [0, 1].forEach((side) => {
        const c = ((o.comfort || [])[side] || {})[role];
        if (c) Object.entries(c.champs).forEach(([id, x]) => x.pool && data.champs[id] && s.add(+id));
      });
      return [...s];
    });

    return { o, N, base, baseOf, lanes, games, duos, style, comfort, cands, champs: data.champs, respCache: new Map() };
  }

  // log-odds of a (champion `a` in lane against `b`), from a's side
  function lane(M, ri, a, b) {
    const v = M.lanes[ri].get(a * M.N + b);
    if (v !== undefined) return v;
    const w = M.lanes[ri].get(b * M.N + a);
    return w !== undefined ? -w : M.baseOf(ri, a) - M.baseOf(ri, b);
  }
  function duo(M, k, a, b) { const v = M.duos[k].get(a * M.N + b); return v === undefined ? 0 : v; }

  // The opponent's answers to `side`'s champion `a` in role ri, best answer first,
  // as [champion, value for `side`] (value = lane + comfort difference).
  function answers(M, side, ri, a) {
    const key = (side * 5 + ri) * M.N + a;
    let list = M.respCache.get(key);
    if (list) return list;
    const w = M.o.weights, opp = 1 - side;
    const own = w.comfort * M.comfort[side][ri][a];
    list = M.cands[ri].filter((b) => b !== a).map((b) => [b, w.lane * lane(M, ri, a, b) + own - w.comfort * M.comfort[opp][ri][b]]);
    list.sort((x, y) => x[1] - y[1]);
    M.respCache.set(key, list);
    return list;
  }

  // -------------------------------------------------------------------
  // State and scoring
  // -------------------------------------------------------------------
  function newState(M) {
    return { picks: [[-1, -1, -1, -1, -1], [-1, -1, -1, -1, -1]], bans: [], used: new Uint8Array(M.N), step: 0 };
  }
  function cloneState(S) {
    return { picks: [S.picks[0].slice(), S.picks[1].slice()], bans: S.bans.slice(), used: S.used.slice(), step: S.step };
  }

  // value of one lane for blue (lane + comfort, or the threat on an exposed pick)
  function laneValue(M, S, ri) {
    const a = S.picks[0][ri], b = S.picks[1][ri], w = M.o.weights;
    if (a >= 0 && b >= 0) return w.lane * lane(M, ri, a, b) + w.comfort * (M.comfort[0][ri][a] - M.comfort[1][ri][b]);
    if (a >= 0) return exposed(M, S, 0, ri, a);
    if (b >= 0) return -exposed(M, S, 1, ri, b);
    return 0;
  }
  // `side` has `a` in role ri, the other side hasn't answered yet:
  // they will pick one of their best answers still available.
  function exposed(M, S, side, ri, a) {
    const list = answers(M, side, ri, a);
    let first = null, sum = 0, n = 0;
    for (let i = 0; i < list.length && n < 5; i++) {
      if (S.used[list[i][0]]) continue;
      if (first === null) first = list[i][1];
      sum += list[i][1]; n++;
    }
    if (first === null) return M.o.weights.lane * M.baseOf(ri, a) + M.o.weights.comfort * M.comfort[side][ri][a];
    return M.o.rho * first + (1 - M.o.rho) * (sum / n);
  }

  function styleSums(M, picks, s) {
    s[0] = s[1] = s[2] = 0;
    for (let ri = 0; ri < 5; ri++) {
      const c = picks[ri];
      if (c < 0) continue;
      for (let k = 0; k < 3; k++) s[k] += M.style[c * 3 + k] / 5;
    }
    return s;
  }
  // peel(1) beats engage(0), poke(2) beats peel(1), engage(0) beats poke(2)
  function triangle(a, b) {
    return (a[1] * b[0] - b[1] * a[0]) + (a[2] * b[1] - b[2] * a[1]) + (a[0] * b[2] - b[0] * a[2]);
  }
  function identity(M, s, side) {
    const t = (M.o.target || [])[side];
    return t == null ? Math.max(s[0], s[1], s[2]) : s[t];
  }
  const SB = new Float64Array(3), SR = new Float64Array(3);
  function styleValue(M, S) {
    const sB = styleSums(M, S.picks[0], SB), sR = styleSums(M, S.picks[1], SR);
    return M.o.weights.style * (M.o.tri * triangle(sB, sR) + M.o.ident * (identity(M, sB, 0) - identity(M, sR, 1)));
  }
  function synValue(M, S) {
    let v = 0;
    for (let k = 0; k < PAIRS.length; k++) {
      const [ra, rb] = PAIRS[k];
      const a0 = S.picks[0][ra], b0 = S.picks[0][rb], a1 = S.picks[1][ra], b1 = S.picks[1][rb];
      if (a0 >= 0 && b0 >= 0) v += duo(M, k, a0, b0);
      if (a1 >= 0 && b1 >= 0) v -= duo(M, k, a1, b1);
    }
    return M.o.weights.syn * v;
  }
  /** Score of a (possibly partial) draft, log-odds for blue. */
  function evaluate(M, S) {
    let v = 0;
    for (let ri = 0; ri < 5; ri++) v += laneValue(M, S, ri);
    return v + synValue(M, S) + styleValue(M, S);
  }

  // -------------------------------------------------------------------
  // Greedy choices (used to play the rest of a draft out)
  // -------------------------------------------------------------------
  // calls visit(champion, role, score for that side) for every pick `side` could make now
  function scanPicks(M, S, side, onlyChamp, blockedRoles, visit) {
    const sign = side === 0 ? 1 : -1;
    const one = onlyChamp != null ? [onlyChamp] : null;
    for (let ri = 0; ri < 5; ri++) {
      if (S.picks[side][ri] >= 0 || (blockedRoles && blockedRoles[ri] > 0)) continue;
      const list = one || M.cands[ri];
      for (let k = 0; k < list.length; k++) {
        const c = list[k];
        if (S.used[c]) continue;
        S.picks[side][ri] = c; S.used[c] = 1;
        visit(c, ri, sign * evaluate(M, S));
        S.picks[side][ri] = -1; S.used[c] = 0;
      }
    }
  }
  function pickOptions(M, S, side, onlyChamp, blockedRoles) {
    const out = [];
    scanPicks(M, S, side, onlyChamp, blockedRoles, (champ, role, value) => out.push({ champ, role, value }));
    return out.sort((x, y) => y.value - x.value);
  }
  function bestPick(M, S, side, onlyChamp, blockedRoles) {
    let best = null;
    scanPicks(M, S, side, onlyChamp, blockedRoles, (champ, role, value) => {
      if (!best || value > best.value) best = { champ, role, value };
    });
    return best;
  }
  // what `side` should ban: the champion the other side would miss the most
  // (its value minus their next best in the same role), plus a little for raw strength
  function banOptions(M, S, side, blocked, onlyBest) {
    const byRole = [[], [], [], [], []]; // top 3 per role, best first
    scanPicks(M, S, 1 - side, null, blocked[1 - side], (champ, role, value) => {
      const l = byRole[role];
      if (l.length === 3 && value <= l[2].value) return;
      l.push({ champ, value });
      l.sort((x, y) => y.value - x.value);
      if (l.length > 3) l.pop();
    });
    const tops = byRole.filter((l) => l.length).map((l) => l[0].value);
    const mean = tops.reduce((t, v) => t + v, 0) / (tops.length || 1);
    const score = new Map();
    byRole.forEach((l) => l.forEach((x, k) => {
      const gap = k === 0 && l[1] ? x.value - l[1].value : 0;
      const v = gap + 0.15 * (x.value - mean);
      if (!score.has(x.champ) || score.get(x.champ) < v) score.set(x.champ, v);
    }));
    const out = [...score.entries()].map(([champ, value]) => ({ champ, role: null, value }));
    if (onlyBest) return out.reduce((m, x) => (!m || x.value > m.value ? x : m), null);
    return out.sort((x, y) => y.value - x.value);
  }

  function apply(S, step, champ, role) {
    if (step.kind === "ban") S.bans.push(champ);
    else S.picks[step.side][role] = champ;
    S.used[champ] = 1;
    S.step++;
  }

  // Locks: a champion locked at a later step is off-limits until then, and so
  // is a role locked for a later pick. ctx.blocked counts those roles per side.
  function release(S, ctx, i) {
    const l = ctx.locks[i];
    if (!l) return;
    S.used[l.champ] = 0;
    if (ORDER[i].kind === "pick" && l.role != null) ctx.blocked[ORDER[i].side][l.role]--;
  }
  // the options at S.step (after release), best first
  function options(M, S, ctx) {
    const step = ORDER[S.step], lock = ctx.locks[S.step];
    if (step.kind === "ban") return lock ? [{ champ: lock.champ, role: null, value: 0 }] : banOptions(M, S, step.side, ctx.blocked);
    if (lock && lock.role != null && S.picks[step.side][lock.role] < 0) return [{ champ: lock.champ, role: lock.role, value: 0 }];
    let o = pickOptions(M, S, step.side, lock ? lock.champ : null, ctx.blocked[step.side]);
    if (!o.length) o = pickOptions(M, S, step.side, lock ? lock.champ : null, null); // locks contradict each other
    return o;
  }
  // the greedy choice at S.step (after release), or null
  function greedy(M, S, ctx) {
    const step = ORDER[S.step], lock = ctx.locks[S.step];
    if (lock && (step.kind === "ban" || (lock.role != null && S.picks[step.side][lock.role] < 0))) return lock;
    if (step.kind === "ban") return banOptions(M, S, step.side, ctx.blocked, true);
    const only = lock ? lock.champ : null;
    return bestPick(M, S, step.side, only, ctx.blocked[step.side]) || bestPick(M, S, step.side, only, null);
  }
  function playOut(M, S, ctx) {
    while (S.step < ORDER.length) {
      release(S, ctx, S.step);
      const o = greedy(M, S, ctx);
      if (!o) { S.step++; continue; }
      apply(S, ORDER[S.step], o.champ, o.role);
    }
    return evaluate(M, S);
  }

  // -------------------------------------------------------------------
  // Full simulation
  // -------------------------------------------------------------------
  /** locks: {stepIndex: {champ, role (index or null)}}; excluded: champions
      nobody may pick (fearless: played earlier in the series, extra bans).
      Returns every step with the chosen action, the options played out (final
      blue log-odds for each) and the final draft with its score broken down.

      Order matters: when a side weighs its options, it knows its own later
      locks (its plan) but not the other side's: those it has to discover when
      they are picked, like in a real draft. */
  function simulate(M, locks, excluded, onStep) {
    locks = locks || {};
    const S = newState(M);
    (excluded || []).forEach((c) => { if (c < M.N) S.used[c] = 1; });
    const ctx = { locks, blocked: [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0]] };
    Object.entries(locks).forEach(([i, l]) => {
      S.used[l.champ] = 1;
      if (ORDER[i].kind === "pick" && l.role != null) ctx.blocked[ORDER[i].side][l.role]++;
    });
    const K = M.o.candidates;
    const steps = [];
    for (let i = 0; i < ORDER.length; i++) {
      const step = ORDER[i];
      const sign = step.side === 0 ? 1 : -1;
      release(S, ctx, i);
      const lock = locks[i];
      // what this side knows: its own later locks only
      const mine = {};
      Object.keys(locks).forEach((j) => { if (+j > i && ORDER[j].side === step.side) mine[j] = locks[j]; });
      const view = () => {
        const b = [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0]];
        b[step.side] = ctx.blocked[step.side].slice();
        return b;
      };
      // a locked step is still compared with what the simulator would have done
      const opts = options(M, S, { locks: {}, blocked: view() });
      const forced = lock ? options(M, S, ctx)[0] : null;
      let short;
      if (step.kind === "ban") short = opts.slice(0, K);
      else { // the best options, at least one per open role, at most three per role
        short = [];
        const perRole = new Map();
        for (const x of opts) {
          const n = perRole.get(x.role) || 0;
          if (n >= 3 || (short.length >= K && n > 0)) continue;
          short.push(x); perRole.set(x.role, n + 1);
        }
      }
      if (forced) {
        const k = short.findIndex((x) => x.champ === forced.champ && x.role === forced.role);
        if (k >= 0) short.splice(k, 1);
        short.unshift(forced);
      }
      const tried = short.map((x) => {
        const T = cloneState(S);
        apply(T, step, x.champ, x.role);
        const final = playOut(M, T, { locks: mine, blocked: view() });
        return { champ: x.champ, role: x.role, final, picks: T.picks };
      });
      if (!tried.length) { S.step++; steps.push({ i, kind: step.kind, side: step.side, champ: null, role: null, locked: !!lock, final: null, alts: [] }); continue; }
      const best = tried[0]; // the locked option, if any
      tried.sort((x, y) => sign * (y.final - x.final));
      const best2 = forced ? best : tried[0];
      apply(S, step, best2.champ, best2.role);
      const rec = { i, kind: step.kind, side: step.side, champ: best2.champ, role: best2.role, locked: !!lock, final: best2.final, alts: tried };
      steps.push(rec);
      if (onStep) onStep(rec);
    }
    return { steps, picks: S.picks, bans: S.bans, breakdown: breakdown(M, S) };
  }

  /** Every term of a finished (or partial) draft, for display. Log-odds for blue. */
  function breakdown(M, S) {
    const w = M.o.weights;
    const lanesOut = ROLES.map((role, ri) => {
      const a = S.picks[0][ri], b = S.picks[1][ri];
      const l = a >= 0 && b >= 0 ? lane(M, ri, a, b) : null;
      const games = a >= 0 && b >= 0 ? (M.games[ri].get(a * M.N + b) || M.games[ri].get(b * M.N + a) || 0) : 0;
      return {
        role, blue: a, red: b, lane: l, games,
        comfort: [a >= 0 ? M.comfort[0][ri][a] : null, b >= 0 ? M.comfort[1][ri][b] : null],
        base: [a >= 0 ? M.baseOf(ri, a) : null, b >= 0 ? M.baseOf(ri, b) : null],
        value: laneValue(M, S, ri),
      };
    });
    const syn = [0, 1].map((side) => PAIRS.map(([ra, rb], k) => {
      const a = S.picks[side][ra], b = S.picks[side][rb];
      return { roles: [ROLES[ra], ROLES[rb]], a, b, value: a >= 0 && b >= 0 ? duo(M, k, a, b) : null };
    }));
    const sB = Array.from(styleSums(M, S.picks[0], [0, 0, 0])), sR = Array.from(styleSums(M, S.picks[1], [0, 0, 0]));
    const tri = triangle(sB, sR);
    const idB = identity(M, sB, 0), idR = identity(M, sR, 1);
    const totals = {
      lane: w.lane * lanesOut.reduce((t, x) => t + (x.lane || 0), 0),
      comfort: w.comfort * lanesOut.reduce((t, x) => t + (x.comfort[0] || 0) - (x.comfort[1] || 0), 0),
      syn: synValue(M, S),
      style: styleValue(M, S),
    };
    const total = evaluate(M, S);
    return { lanes: lanesOut, syn, style: { blue: sB, red: sR, tri: w.style * M.o.tri * tri, ident: w.style * M.o.ident * (idB - idR), main: [mainStyle(M, sB, 0), mainStyle(M, sR, 1)] }, totals, total, p: expit(total) };
  }
  function mainStyle(M, s, side) {
    const t = (M.o.target || [])[side];
    if (t != null) return t;
    return s.indexOf(Math.max(s[0], s[1], s[2]));
  }

  const api = { ROLES, PAIRS, STYLES, ORDER, DEFAULTS, logit, expit, comfortFromReport, buildModel, simulate, evaluate, breakdown, triangle };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.DraftEngine = api;
})(typeof self !== "undefined" ? self : this);
