/* Scout — draft simulator. Pure logic, no DOM: runs in a Web Worker
   (draftworker.js) and under Node (tests/, tools/backtest.js).

   WIN RATE. A draft is scored in log-odds for BLUE, the sum of:
   - lanes: u.gg win rate of each champion against its lane opponent (shrunk
     towards what the two champions' own win rates predict);
   - synergy: how much better a u.gg duo (top-jungle, mid-jungle,
     jungle-support, ADC-support) does than its two champions on their own;
   - team: every champion against the four enemies outside its lane, and the pairs
     of allies u.gg does not list, learnt from 2.2 M ranked games (tools/ratings.py);
     this is where "peel beats engage" and the like really shows;
   - comfort: how much the player has played the champion (games, mastery), on a
     curve measured on the same games.

   GAME LENGTH. Some champions win more in short games, others in long ones. That
   does not change the win rate of a draft but says when it wins: breakdown().curve.

   CHOICE. What a side picks also depends on preferences that are not win rate:
   what its players really play, the game plan it aims for (early / late, engage /
   peel / poke), not ending up with one damage type. They steer the choice but
   never change the win rate shown.

   SEARCH. The draft is a line: each step only knows what was played before.
   For every serious option the rest of the draft is played out several times
   by both sides, each time with slightly different tastes, and averaged: one
   single continuation would make the advice hang on a coin flip. Options too
   close to tell apart are reported as equivalent.
*/
(function (root) {
  "use strict";
  const ROLES = ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"];
  // u.gg duo files: a champion in the first role lists its partners in the second
  const PAIRS = [[0, 1], [2, 1], [1, 4], [3, 4]];
  const UGG_PAIR = new Uint8Array(25);
  PAIRS.forEach(([a, b]) => (UGG_PAIR[a * 5 + b] = UGG_PAIR[b * 5 + a] = 1));
  const STYLES = ["Engage", "Peel", "Poke"];
  // tournament draft: 3 bans each, 3 picks each, 2 bans each, 2 picks each
  const ORDER = [
    ["ban", 0], ["ban", 1], ["ban", 0], ["ban", 1], ["ban", 0], ["ban", 1],
    ["pick", 0], ["pick", 1], ["pick", 1], ["pick", 0], ["pick", 0], ["pick", 1],
    ["ban", 1], ["ban", 0], ["ban", 1], ["ban", 0],
    ["pick", 1], ["pick", 0], ["pick", 0], ["pick", 1],
  ].map(([kind, side]) => ({ kind, side }));

  const DEFAULTS = {
    weights: { lane: 1, syn: 1, team: 1, comfort: 1 },
    realPools: true,   // players mostly pick what they really play
    // --- win rate ---
    kBase: 400,        // shrinkage (in games) of a champion's win rate in a role
    kLane: 300,        // ... of a lane matchup towards the two win rates
    kDuo: 300,         // ... of a duo towards no synergy
    offRole: 0.47,     // win rate assumed for a champion u.gg barely sees in that role
    neutral: -0.02,    // comfort of a player we know nothing about: makes such a team worth an average one
    // --- candidates ---
    minShare: 0.003,   // a champion counts in a role from 0.3 % of its games
    ownGames: 5,       // below that share, only for a player with this many games there
    // --- choice ---
    rho: 0.6,          // weight of the opponent's best answer to an exposed pick (rest: their 5 best)
    habit: 0.5,        // reluctance to pick a champion never played, in log-odds
                       // (without a report on the player: one rarely played by anyone)
    aim: 0.2,          // pull towards the style of the game plan, per standard deviation of a team
    aimTempo: 0.12,    // pull towards an early or late game plan, per standard deviation of a champion
    oneDamage: 0.08,   // reluctance to have only one damage type
    // --- search ---
    candidates: 8,     // options played out per step
    samples: 12,       // continuations per option
    taste: 0.1,        // how much tastes differ between continuations, in log-odds
    tie: 0.03,         // options closer than this (0.75 pt of win rate) are equivalent
  };
  // What a player's mastery points on the champion are worth, in log-odds against
  // 50-100k points (measured: -7.5 points of win rate for a first game, +2.7 for a main).
  const MASTERY = [[0, -0.3], [1000, -0.27], [3000, -0.13], [7000, -0.1], [16000, -0.067], [35000, -0.034], [72000, 0], [160000, 0.042], [400000, 0.085], [900000, 0.108]];
  const UNPLAYED = MASTERY[0][1];
  const NO_TRACE = -0.2; // not in an old report, which only lists the top masteries
  const GAME_POINTS = 1000; // mastery points a game brings, about
  const TEMPO = 0.067; // standard deviation of a champion's scaling, in log-odds per 6.9 min

  const logit = (p) => Math.log(p / (1 - p));
  const expit = (x) => 1 / (1 + Math.exp(-x));
  function mastery(points) {
    let i = 1;
    while (i < MASTERY.length && MASTERY[i][0] < points) i++;
    if (i === MASTERY.length) return MASTERY[i - 1][1];
    const [x0, y0] = MASTERY[i - 1], [x1, y1] = MASTERY[i], f = (x) => Math.log(x + 1000);
    return y0 + (y1 - y0) * (f(points) - f(x0)) / (f(x1) - f(x0));
  }

  // -------------------------------------------------------------------
  // Player comfort, from a scouting report
  // -------------------------------------------------------------------
  /** {ROLE: {player, unplayed, complete, champs: {id: {v, level, g, gRole, wr, pts}}}}
      for one team. `report` may be null (no data on this team: everyone neutral).
      `complete` is false for older reports, which only kept the top masteries:
      a missing champion then means "no trace", not "never played". */
  function comfortFromReport(report) {
    const out = {};
    ROLES.forEach((role) => (out[role] = { player: null, unplayed: null, complete: false, champs: {} }));
    if (!report) return out;
    const accounts = {};
    const add = (role, p) => (accounts[role] = accounts[role] || []).push(p);
    (report.players || []).forEach((p) => add(p.role, p));
    (report.smurfPlayers || []).forEach((p) => p.smurfOf && add(p.smurfOf.role, p));
    ROLES.forEach((role) => {
      const accs = accounts[role];
      if (!accs || !accs.length) return;
      const main = accs.find((p) => !p.smurfOf) || accs[0];
      const acc = {};
      const of = (id) => (acc[id] = acc[id] || { g: 0, gRole: 0, w: 0, pts: 0 });
      accs.forEach((p) => {
        (p.champions || []).forEach((c) => {
          const a = of(c.champ);
          a.g += c.g; a.gRole += (c.roles || {})[role] || 0; a.w += (c.wr || 0) * c.g;
        });
        const points = {}; // the lists overlap: keep the highest per account, add accounts up
        (p.masteryAll || []).forEach(([id, n]) => (points[id] = Math.max(points[id] || 0, n || 0)));
        [...(p.masteryTop || []), ...(p.pocket || [])].forEach((m) => (points[m.champ] = Math.max(points[m.champ] || 0, m.points || 0)));
        Object.entries(points).forEach(([id, n]) => (of(id).pts += n));
      });
      const champs = {};
      Object.entries(acc).forEach(([id, a]) => {
        const geff = a.gRole + 0.3 * (a.g - a.gRole) + Math.min(a.pts / 25000, 8);
        const level = 1 - Math.exp(-geff / 6);
        const perf = a.g ? (a.w + 5) / (a.g + 10) - 0.5 : 0;
        // points earned by playing it in another role only count for part of it
        const points = Math.max(a.pts, a.g * GAME_POINTS) * (a.g && !a.gRole ? 0.4 : 1);
        champs[id] = { v: mastery(points) + 0.8 * perf * level, level, g: a.g, gRole: a.gRole, wr: a.g ? a.w / a.g : null, pts: a.pts };
      });
      const complete = accs.every((p) => !!p.masteryAll);
      out[role] = { player: main.name, unplayed: complete ? UNPLAYED : NO_TRACE, complete, champs };
    });
    return out;
  }

  // -------------------------------------------------------------------
  // Model: lookup tables built once per data set / settings
  // -------------------------------------------------------------------
  /** data: /api/draft/data. opts: {weights, realPools, comfort: [blue, red]
      (comfortFromReport), plan: [blue, red] each {style: index or null, tempo: "early",
      "late", "even" or null},
      styles: {id: [e, p, k]} overrides} and any of DEFAULTS. */
  function buildModel(data, opts) {
    const o = Object.assign({}, DEFAULTS, opts, { weights: Object.assign({}, DEFAULTS.weights, (opts || {}).weights) });
    const ids = Object.keys(data.champs).map(Number);
    const N = Math.max(...ids) + 1;
    const offRole = logit(o.offRole);
    const known = (id) => !!data.champs[id];

    const base = ROLES.map(() => new Float64Array(N).fill(offRole));
    const share = ROLES.map(() => new Float64Array(N));
    const lanes = ROLES.map(() => new Map());
    const games = ROLES.map(() => new Map());
    ROLES.forEach((role, ri) => {
      const R = data.roles[role] || { games: 0, champs: {} };
      const list = Object.entries(R.champs).filter(([id]) => known(id));
      list.forEach(([id, [w, g]]) => {
        base[ri][id] = logit((w + o.kBase * o.offRole) / (g + o.kBase));
        share[ri][id] = g / (R.games || 1);
      });
      list.forEach(([id, [, , vs]]) => Object.entries(vs).forEach(([opp, [w, g]]) => {
        const prior = expit(base[ri][id] - base[ri][opp]);
        lanes[ri].set(+id * N + +opp, logit((w + o.kLane * prior) / (g + o.kLane)));
        games[ri].set(+id * N + +opp, g);
      }));
    });

    const duos = PAIRS.map(([ra, rb]) => {
      const m = new Map();
      Object.entries((data.duos || {})[ROLES[ra]] || {}).forEach(([id, mates]) => {
        Object.entries(mates).forEach(([mate, [w, g]]) => {
          const prior = expit(base[ra][id] + base[rb][mate]);
          m.set(+id * N + +mate, logit((w + o.kDuo * prior) / (g + o.kDuo)) - logit(prior));
        });
      });
      return m;
    });

    // Styles: raw ratings (0-1) for display; for scoring, distance to the average
    // champion of the role, in standard deviations of a team. Engage is common:
    // without this nearly every team would count as "engage".
    const style = new Float64Array(N * 3);
    ids.forEach((id) => {
      const s = (o.styles && o.styles[id]) || data.champs[id][2] || [1, 1, 1];
      for (let k = 0; k < 3; k++) style[id * 3 + k] = s[k] / 5;
    });
    const mean = ROLES.map(() => [0, 0, 0]);
    const variance = [0, 0, 0];
    ROLES.forEach((_, ri) => {
      for (let k = 0; k < 3; k++) {
        let n = 0, m = 0, q = 0;
        ids.forEach((id) => { const p = share[ri][id], x = style[id * 3 + k]; n += p; m += p * x; q += p * x * x; });
        mean[ri][k] = n ? m / n : 0.3;
        variance[k] += n ? Math.max(0, q / n - mean[ri][k] ** 2) : 0.04;
      }
    });
    const styleZ = ROLES.map((_, ri) => {
      const z = new Float64Array(N * 3);
      ids.forEach((id) => { for (let k = 0; k < 3; k++) z[id * 3 + k] = (style[id * 3 + k] - mean[ri][k]) / (Math.sqrt(variance[k]) || 1); });
      return z;
    });

    // learnt from ranked games (scoutlib/ratings.json): champion pairs, scaling
    // (small tables, K champions a side, so that the search stays in fast memory)
    const K = ids.length, nth = new Int32Array(N);
    ids.forEach((id, i) => (nth[id] = i));
    const foe = new Float32Array(K * K), ally = new Float32Array(K * K), scale = ROLES.map(() => new Float64Array(N));
    const T = data.team, length = { mean: T ? T.mean : 30, sd: T ? T.sd : 7, shape: T && T.shape };
    if (T) {
      const byKey = {};
      ids.forEach((id) => (byKey[data.champs[id][0]] = id));
      const at = T.champs.map((k) => byKey[k]);
      T.counters.forEach((row, i) => row.forEach((v, k) => {
        if (at[i] === undefined || at[i + 1 + k] === undefined) return;
        const a = nth[at[i]], b = nth[at[i + 1 + k]];
        foe[a * K + b] = v / 1000; foe[b * K + a] = -v / 1000;
        ally[a * K + b] = ally[b * K + a] = T.allies[i][k] / 1000;
      }));
      Object.entries(T.scaling).forEach(([k, row]) => { if (byKey[k] !== undefined) row.forEach((v, ri) => (scale[ri][byKey[k]] = (v || 0) / 1000)); });
    }

    const ap = new Float64Array(N).fill(0.5), tank = new Float64Array(N);
    ids.forEach((id) => { const p = data.champs[id][3]; if (p) { ap[id] = p[0]; tank[id] = p[1]; } });

    // per side and role: comfort (win rate), habit (choice only), who can be picked
    const who = (side, role) => ((o.comfort || [])[side] || {})[role] || { player: null, unplayed: null, champs: {} };
    const perPlayer = (fn) => [0, 1].map((side) => ROLES.map((role, ri) => fn(who(side, role), ri)));
    const comfort = perPlayer((c) => {
      const a = new Float64Array(N).fill(c.player ? c.unplayed : o.neutral);
      Object.entries(c.champs).forEach(([id, x]) => { if (id < N) a[id] = x.v; });
      return a;
    });
    const level = perPlayer((c) => {
      const a = new Float64Array(N);
      Object.entries(c.champs).forEach(([id, x]) => { if (id < N) a[id] = x.level; });
      return a;
    });
    const cands = perPlayer((c, ri) => ids.filter((id) => share[ri][id] >= o.minShare
      || (c.champs[id] && c.champs[id].gRole >= o.ownGames)));
    const taste = perPlayer((c, ri) => { // choice-only value of a champion for this player
      const a = new Float64Array(N);
      const most = Math.max(...ids.map((id) => share[ri][id])) || 1;
      if (o.realPools && !c.player) ids.forEach((id) => (a[id] = -o.habit * (1 - Math.sqrt(share[ri][id] / most))));
      if (o.realPools && c.player) ids.forEach((id) => (a[id] = -o.habit * (1 - (c.champs[id] ? c.champs[id].level : 0))));
      return a;
    });
    [0, 1].forEach((side) => {
      const { style: t = null, tempo = null } = (o.plan || [])[side] || {};
      if (tempo === "early" || tempo === "late") ROLES.forEach((_, ri) => ids.forEach((id) => (taste[side][ri][id] += (tempo === "late" ? 1 : -1) * o.aimTempo * scale[ri][id] / TEMPO)));
      if (t != null) ROLES.forEach((_, ri) => ids.forEach((id) => (taste[side][ri][id] += o.aim * styleZ[ri][id * 3 + t])));
    });

    // one table of tastes per continuation; the first has none
    const noise = [];
    for (let s = 0; s < o.samples; s++) noise.push(s ? noiseTable(N, s, o.taste) : new Float64Array(N * 5));

    return { o, N, base, share, lanes, games, duos, style, styleZ, ap, tank, foe, ally, K, nth, scale, length, comfort, level, taste, cands, noise, champs: data.champs, even: [0, 1].map((side) => ((o.plan || [])[side] || {}).tempo === "even"), respCache: new Map(), stepCache: new Map() };
  }

  // fixed pseudo-random tastes (normal), the same on every run
  function noiseTable(N, seed, scale) {
    const t = new Float64Array(N * 5);
    let x = (seed * 2654435761) >>> 0;
    const u = () => { x = (x + 0x6d2b79f5) >>> 0; let r = Math.imul(x ^ (x >>> 15), 1 | x); r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r; return ((r ^ (r >>> 14)) >>> 0) / 4294967296; };
    for (let i = 0; i < t.length; i++) t[i] = scale * Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u());
    return t;
  }

  // log-odds of `a` in lane against `b`, from a's side
  function lane(M, ri, a, b) {
    const v = M.lanes[ri].get(a * M.N + b);
    if (v !== undefined) return v;
    const w = M.lanes[ri].get(b * M.N + a);
    return w !== undefined ? -w : M.base[ri][a] - M.base[ri][b];
  }
  function laneGames(M, ri, a, b) { return M.games[ri].get(a * M.N + b) || M.games[ri].get(b * M.N + a) || 0; }
  function duo(M, k, a, b) { const v = M.duos[k].get(a * M.N + b); return v === undefined ? 0 : v; }

  // The opponent's answers to `side`'s champion `a` in role ri, best answer first,
  // as [champion, value for `side`]. A matchup with few games is counted as worse
  // than it looks (one standard error): "no known counter" is not "no counter".
  function answers(M, side, ri, a) {
    const key = (side * 5 + ri) * M.N + a;
    let list = M.respCache.get(key);
    if (list) return list;
    const w = M.o.weights, opp = 1 - side;
    const own = w.comfort * M.comfort[side][ri][a];
    list = M.cands[opp][ri].filter((b) => b !== a).map((b) => {
      const doubt = Math.sqrt(4 / (laneGames(M, ri, a, b) + M.o.kLane));
      return [b, w.lane * (lane(M, ri, a, b) - doubt) + own - w.comfort * M.comfort[opp][ri][b] - M.taste[opp][ri][b], M.taste[opp][ri][b]];
    });
    list.sort((x, y) => x[1] - y[1]); // what they would rather answer...
    list = list.map(([b, v, t]) => [b, v + t]); // ...and what it is worth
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
  function apply(S, step, champ, role) {
    if (step.kind === "ban") S.bans.push(champ);
    else S.picks[step.side][role] = champ;
    S.used[champ] = 1;
    S.step++;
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
    let first = 0, sum = 0, n = 0;
    for (let i = 0; i < list.length && n < 5; i++) {
      if (S.used[list[i][0]]) continue;
      if (n === 0) first = list[i][1];
      sum += list[i][1]; n++;
    }
    if (n === 0) return M.o.weights.lane * M.base[ri][a] + M.o.weights.comfort * M.comfort[side][ri][a];
    return M.o.rho * first + (1 - M.o.rho) * (sum / n);
  }

  // a team's styles against an average team; an empty role counts as average
  function styleSums(M, picks, s) {
    s[0] = s[1] = s[2] = 0;
    for (let ri = 0; ri < 5; ri++) {
      const c = picks[ri];
      if (c < 0) continue;
      for (let k = 0; k < 3; k++) s[k] += M.styleZ[ri][c * 3 + k];
    }
    return s;
  }
  function synTeam(M, picks) {
    let v = 0;
    for (let k = 0; k < PAIRS.length; k++) {
      const a = picks[PAIRS[k][0]], b = picks[PAIRS[k][1]];
      if (a >= 0 && b >= 0) v += duo(M, k, a, b);
    }
    return M.o.weights.syn * v;
  }
  const foeOf = (M, a, b) => M.foe[M.nth[a] * M.K + M.nth[b]];
  const allyOf = (M, a, b) => M.ally[M.nth[a] * M.K + M.nth[b]];
  // Counters out of lane and duos outside u.gg's, for blue
  function teamTotal(M, blue, red) {
    let foe = 0, ally = 0;
    for (let r = 0; r < 5; r++) for (let t = 0; t < 5; t++) {
      if (r === t) continue;
      if (blue[r] >= 0 && red[t] >= 0) foe += foeOf(M, blue[r], red[t]);
      if (r < t && !UGG_PAIR[r * 5 + t]) {
        if (blue[r] >= 0 && blue[t] >= 0) ally += allyOf(M, blue[r], blue[t]);
        if (red[r] >= 0 && red[t] >= 0) ally -= allyOf(M, red[r], red[t]);
      }
    }
    return M.o.weights.team * (foe + ally);
  }
  /** Win rate of a (possibly partial) draft, log-odds for blue. */
  function evaluate(M, S) {
    let v = 0;
    for (let ri = 0; ri < 5; ri++) v += laneValue(M, S, ri);
    return v + synTeam(M, S.picks[0]) - synTeam(M, S.picks[1])
      + teamTotal(M, S.picks[0], S.picks[1]);
  }

  // Preferences that steer a choice without changing the win rate
  function preference(M, S, side, ri, c) {
    let v = M.taste[side][ri][c], n = 1, ap = M.ap[c];
    if (M.even[side]) { // a plan that works early and late: no strong lean either way
      let z = M.scale[ri][c];
      for (let r = 0; r < 5; r++) if (S.picks[side][r] >= 0 && r !== ri) z += M.scale[r][S.picks[side][r]];
      v -= M.o.aimTempo * Math.abs(z) / TEMPO;
    }
    for (let r = 0; r < 5; r++) { const p = S.picks[side][r]; if (p >= 0 && r !== ri) { ap += M.ap[p]; n++; } }
    if (n >= 4 && (ap / n < 0.2 || ap / n > 0.8)) v -= M.o.oneDamage * (n - 3);
    return v;
  }

  // -------------------------------------------------------------------
  // Choices
  // -------------------------------------------------------------------
  const FOES = new Int32Array(4), ALLIES = new Int32Array(4);
  /** Calls visit(champion, role, value) for every pick `side` could make now:
      win rate for that side + preferences + this continuation's tastes.
      Same result as calling evaluate() for each, but only redoes what changes. */
  function scanPicks(M, S, side, onlyChamp, noise, visit) {
    const sign = side === 0 ? 1 : -1, mine = S.picks[side], theirs = S.picks[1 - side];
    const L = [0, 0, 0, 0, 0];
    let lanesSum = 0;
    for (let r = 0; r < 5; r++) lanesSum += (L[r] = sign * laneValue(M, S, r));
    const rest = synTeam(M, mine) - synTeam(M, theirs) + sign * teamTotal(M, S.picks[0], S.picks[1]);
    // taking a champion also takes it away as an answer to exposed picks
    const denied = [];
    for (let r = 0; r < 5; r++) {
      const a = mine[r], b = theirs[r];
      if ((a >= 0) === (b >= 0)) continue;
      const list = answers(M, a >= 0 ? side : 1 - side, r, a >= 0 ? a : b);
      for (let i = 0, n = 0; i < list.length && n < 5; i++) if (!S.used[list[i][0]]) { denied.push(list[i][0], r); n++; }
    }
    for (let ri = 0; ri < 5; ri++) {
      if (mine[ri] >= 0) continue;
      const list = onlyChamp != null ? [onlyChamp] : M.cands[side][ri];
      let foes = 0, allies = 0; // rows of the tables to add up for this role
      for (let r = 0; r < 5; r++) {
        if (r === ri) continue;
        if (theirs[r] >= 0) FOES[foes++] = M.nth[theirs[r]] * M.K;
        if (mine[r] >= 0 && !UGG_PAIR[ri * 5 + r]) ALLIES[allies++] = M.nth[mine[r]] * M.K;
      }
      for (let k = 0; k < list.length; k++) {
        const c = list[k];
        if (S.used[c]) continue;
        mine[ri] = c; S.used[c] = 1;
        let v = lanesSum - L[ri] + sign * laneValue(M, S, ri) + rest;
        for (let d = 0; d < denied.length; d += 2) if (denied[d] === c && denied[d + 1] !== ri) v += sign * laneValue(M, S, denied[d + 1]) - L[denied[d + 1]];
        for (let p = 0; p < PAIRS.length; p++) {
          const [ra, rb] = PAIRS[p];
          if (ra === ri && mine[rb] >= 0) v += M.o.weights.syn * duo(M, p, c, mine[rb]);
          else if (rb === ri && mine[ra] >= 0) v += M.o.weights.syn * duo(M, p, mine[ra], c);
        }
        const n = M.nth[c];
        let team = 0;
        for (let i = 0; i < foes; i++) team -= M.foe[FOES[i] + n];
        for (let i = 0; i < allies; i++) team += M.ally[ALLIES[i] + n];
        v += M.o.weights.team * team + preference(M, S, side, ri, c);
        if (noise) v += noise[c * 5 + ri];
        mine[ri] = -1; S.used[c] = 0;
        visit(c, ri, v);
      }
    }
  }
  function pickOptions(M, S, side, onlyChamp, noise) {
    const out = [];
    scanPicks(M, S, side, onlyChamp, noise, (champ, role, value) => out.push({ champ, role, value }));
    return out.sort((x, y) => y.value - x.value);
  }
  // what `side` should ban: the champion the other side would miss the most
  // (its value minus their next best in the same role), plus a little for raw strength
  function banOptions(M, S, side, noise) {
    const byRole = [[], [], [], [], []]; // top 3 per role, best first
    scanPicks(M, S, 1 - side, null, noise, (champ, role, value) => {
      const l = byRole[role];
      if (l.length === 3 && value <= l[2].value) return;
      let k = l.length;
      while (k > 0 && l[k - 1].value < value) k--;
      l.splice(k, 0, { champ, value });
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
    return [...score.entries()].map(([champ, value]) => ({ champ, role: null, value })).sort((x, y) => y.value - x.value);
  }
  // the rest of the draft, both sides greedy, knowing only what has been played
  function playOut(M, S, noise) {
    while (S.step < ORDER.length) {
      const step = ORDER[S.step];
      let best = null;
      if (step.kind === "ban") best = banOptions(M, S, step.side, noise)[0];
      else scanPicks(M, S, step.side, null, noise, (champ, role, value) => { if (!best || value > best.value) best = { champ, role, value }; });
      if (!best) { S.step++; continue; }
      apply(S, step, best.champ, best.role);
    }
    return evaluate(M, S);
  }
  // how natural a choice is, to decide between equivalent options: for a pick,
  // how well the player knows it; for a ban, how well the player it targets does
  function natural(M, S, step, x) {
    if (step.kind === "pick") return M.level[step.side][x.role][x.champ] + 2 * M.share[x.role][x.champ];
    let best = 0;
    for (let r = 0; r < 5; r++) if (S.picks[1 - step.side][r] < 0) best = Math.max(best, M.level[1 - step.side][r][x.champ] + 2 * M.share[r][x.champ]);
    return best;
  }

  // -------------------------------------------------------------------
  // Full simulation
  // -------------------------------------------------------------------
  /** locks: {stepIndex: {champ, role (index or null)}}; excluded: champions
      nobody may pick (fearless: played earlier in the series, extra bans).

      Returns {steps, picks, bans, breakdown}. Each step has the choice made and
      `alts`, every option played out, best first: {champ, role, final (mean blue
      log-odds), tie (as good as the best), likely (0-1, how likely this side
      takes it among the options), face: [[lane opponent, times seen]...]}.

      A lock only replaces the decision at its own step ("they took this" or
      "I'd take this here"), so it never changes an earlier step. A lock that the
      past has made impossible is not applied and comes back as `conflict`. */
  function simulate(M, locks, excluded) {
    locks = locks || {};
    const S = newState(M);
    (excluded || []).forEach((c) => { if (c < M.N) S.used[c] = 1; });
    const steps = [];
    let past = (excluded || []).slice().sort((x, y) => x - y).join(",") + "|"; // all a step depends on
    if (M.stepCache.size > 3000) M.stepCache.clear();
    const takenAt = new Map(); // champion -> step that took or banned it
    for (let i = 0; i < ORDER.length; i++) {
      const step = ORDER[i];
      const sign = step.side === 0 ? 1 : -1;
      let tried = M.stepCache.get(past);
      if (!tried) M.stepCache.set(past, tried = shortlist(M, S, step).map((x) => tryOut(M, S, step, x)));
      tried = tried.slice();
      // the lock, if the past still allows it; it is compared with the free options
      const lock = locks[i];
      let forced = null, conflict = null;
      if (lock) {
        if (S.used[lock.champ]) conflict = { reason: takenAt.has(lock.champ) ? "taken" : "excluded", step: takenAt.get(lock.champ) };
        else if (step.kind === "ban") forced = { champ: lock.champ, role: null };
        else if (lock.role != null && S.picks[step.side][lock.role] < 0) forced = { champ: lock.champ, role: lock.role };
        else {
          forced = usualRole(M, S, step.side, lock.champ);
          if (lock.role != null) conflict = { reason: "role" };
        }
      }
      let chosen = null;
      if (forced) {
        chosen = tried.find((x) => x.champ === forced.champ && x.role === forced.role);
        if (!chosen) tried.push(chosen = tryOut(M, S, step, forced));
      }
      if (!tried.length) { S.step++; past += "-;"; steps.push({ i, kind: step.kind, side: step.side, champ: null, role: null, locked: false, conflict, final: null, alts: [] }); continue; }
      tried.sort((x, y) => y.value - x.value);
      const ranked = rank(M, tried, sign);
      let best = chosen;
      if (!best) ranked.forEach((x) => { if (x.tie && (!best || natural(M, S, step, x) > natural(M, S, step, best))) best = x; });
      steps.push({ i, kind: step.kind, side: step.side, champ: best.champ, role: best.role, locked: !!forced, conflict, final: best.final, alts: ranked });
      apply(S, step, best.champ, best.role);
      takenAt.set(best.champ, i);
      past += `${best.champ}${best.role == null ? "" : ":" + best.role};`;
    }
    return { steps, picks: S.picks, bans: S.bans, breakdown: breakdown(M, S) };
  }
  // the open role a champion is most likely played in: how it is played on u.gg
  // plus who on the team plays it (the best one on paper if nobody ever does)
  function usualRole(M, S, side, champ) {
    const opts = pickOptions(M, S, side, champ), most = Math.max(...ROLES.map((_, r) => M.share[r][champ])) || 1;
    let best = null, top = -1;
    opts.forEach((x) => { const v = M.share[x.role][champ] / most + M.level[side][x.role][champ]; if (v > top + 1e-9) { top = v; best = x; } });
    return best;
  }
  // the options worth playing out at this step
  function shortlist(M, S, step) {
    if (step.kind === "ban") return banOptions(M, S, step.side).slice(0, M.o.candidates);
    const short = [], perRole = [0, 0, 0, 0, 0];
    // the best ones, at least one per open role, at most three per role
    for (const x of pickOptions(M, S, step.side, null)) {
      if (perRole[x.role] >= 3 || (short.length >= M.o.candidates && perRole[x.role] > 0)) continue;
      short.push(x); perRole[x.role]++;
    }
    return short;
  }
  // play the rest of the draft out after option x, once per set of tastes
  function tryOut(M, S, step, x) {
    const sign = step.side === 0 ? 1 : -1, runs = [], face = new Map();
    for (const noise of M.noise) {
      const T = cloneState(S);
      apply(T, step, x.champ, x.role);
      runs.push(playOut(M, T, noise));
      if (x.role != null) { const f = T.picks[1 - step.side][x.role]; if (f >= 0) face.set(f, (face.get(f) || 0) + 1); }
    }
    const final = runs.reduce((t, v) => t + v, 0) / runs.length;
    const value = sign * final + (x.role != null ? preference(M, S, step.side, x.role, x.champ) : 0);
    return { champ: x.champ, role: x.role, final, value, runs, face: [...face.entries()].sort((a, b) => b[1] - a[1]) };
  }
  // for display: which options are equivalent to the best (within the threshold
  // or the doubt between continuations), and how likely each is among them
  function rank(M, tried, sign) {
    const top = tried[0], n = top.runs.length;
    const weight = tried.map((x) => Math.exp((x.value - top.value) / 0.08)), sum = weight.reduce((t, v) => t + v, 0);
    return tried.map((x, q) => {
      const d = x.runs.map((v, k) => sign * (top.runs[k] - v)), m = d.reduce((t, v) => t + v, 0) / n;
      const se = n > 1 ? Math.sqrt(d.reduce((t, v) => t + (v - m) ** 2, 0) / (n - 1) / n) : 0;
      return { champ: x.champ, role: x.role, final: x.final, face: x.face, likely: weight[q] / sum,
        tie: top.value - x.value <= Math.max(M.o.tie, Math.min(se, 2 * M.o.tie)) };
    });
  }

  // how much of the scaling gap shows at minute t (measured: flat until ~23 min,
  // turning between 25 and 33, flat again after 37)
  function lengthEffect(M, t) {
    const s = M.length.shape;
    if (!s) return (t - M.length.mean) / M.length.sd;
    let i = 0;
    while (i < s.length && s[i][0] < t) i++;
    if (i === 0 || i === s.length) return s[i ? i - 1 : 0][1];
    const [a, x] = s[i - 1], [b, y] = s[i];
    return x + (y - x) * (t - a) / (b - a);
  }
  /** Every term of a finished (or partial) draft, for display. Log-odds for blue. */
  function breakdown(M, S) {
    const w = M.o.weights;
    const at = (table, c) => (c >= 0 ? table[c] : null);
    const lanesOut = ROLES.map((role, ri) => {
      const a = S.picks[0][ri], b = S.picks[1][ri], both = a >= 0 && b >= 0;
      return {
        role, blue: a, red: b, lane: both ? lane(M, ri, a, b) : null, games: both ? laneGames(M, ri, a, b) : 0,
        comfort: [at(M.comfort[0][ri], a), at(M.comfort[1][ri], b)],
        base: [at(M.base[ri], a), at(M.base[ri], b)],
        value: laneValue(M, S, ri),
      };
    });
    const syn = [0, 1].map((side) => PAIRS.map(([ra, rb], k) => {
      const a = S.picks[side][ra], b = S.picks[side][rb];
      return { roles: [ROLES[ra], ROLES[rb]], a, b, value: a >= 0 && b >= 0 ? duo(M, k, a, b) : null };
    }));
    const team = [0, 1].map((side) => {
      const picks = S.picks[side].filter((c) => c >= 0), n = picks.length || 1;
      const z = styleSums(M, S.picks[side], [0, 0, 0]);
      return {
        raw: [0, 1, 2].map((k) => picks.reduce((t, c) => t + M.style[c * 3 + k], 0) / n),
        z, main: z.indexOf(Math.max(...z)),
        tempo: S.picks[side].reduce((t, c, ri) => t + (c >= 0 ? M.scale[ri][c] : 0), 0),
        ap: picks.reduce((t, c) => t + M.ap[c], 0) / n,
        tank: picks.reduce((t, c) => t + M.tank[c], 0),
      };
    });
    const totals = {
      lane: w.lane * lanesOut.reduce((t, x) => t + (x.lane || 0), 0),
      comfort: w.comfort * lanesOut.reduce((t, x) => t + (x.comfort[0] || 0) - (x.comfort[1] || 0), 0),
      syn: synTeam(M, S.picks[0]) - synTeam(M, S.picks[1]),
      team: teamTotal(M, S.picks[0], S.picks[1]),
    };
    const total = evaluate(M, S);
    // blue's win rate if the game ends around minute t
    const lean = team[0].tempo - team[1].tempo;
    const curve = [];
    for (let t = 18; t <= 42; t += 2) curve.push({ t, v: total + lean * lengthEffect(M, t) });
    // the five strongest counters out of lane, for blue then for red
    const list = [];
    for (let r = 0; r < 5; r++) for (let t = 0; t < 5; t++) {
      const a = S.picks[0][r], c = S.picks[1][t];
      if (r !== t && a >= 0 && c >= 0) list.push({ a, b: c, value: w.team * foeOf(M, a, c) });
    }
    const counters = [0, 1].map((side) => list.filter((x) => (side ? -x.value : x.value) > 0.02).sort((x, y) => (side ? x.value - y.value : y.value - x.value)).slice(0, 4));
    return { lanes: lanesOut, syn, team, totals, total, p: expit(total), curve, counters };
  }

  const api = { ROLES, PAIRS, STYLES, ORDER, DEFAULTS, logit, expit, comfortFromReport, buildModel, newState, apply, evaluate, scanPicks, preference, simulate, breakdown, lengthEffect, mastery, TEMPO };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.DraftEngine = api;
})(typeof self !== "undefined" ? self : this);
