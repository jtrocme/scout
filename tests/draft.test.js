/* Draft simulator (web/draft.js), on a small made-up data set.
   Run: node --test tests/draft.test.js */
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const E = require("../web/draft.js");

function rng(seed) {
  let x = seed;
  return (n) => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor((x / 2147483648) * n); };
}

// 60 champions: 12 per role, each also seen a little in the next role
function fakeData() {
  const r = rng(7), champs = {}, roles = {}, duos = {};
  for (let id = 1; id <= 60; id++) champs[id] = [`C${id}`, `Champ ${id}`, [r(6), r(6), r(6)], [r(100) / 100, 1000 + r(2000)]];
  E.ROLES.forEach((role, ri) => {
    const list = {};
    let games = 0;
    const add = (id, g) => { games += g; list[id] = [Math.round(g * (0.47 + r(60) / 1000)), g, {}]; };
    for (let k = 1; k <= 12; k++) { add(ri * 12 + k, 5000 + r(20000)); if (k <= 3) add(((ri + 4) % 5) * 12 + k, 800); }
    const ids = Object.keys(list);
    ids.forEach((a) => ids.forEach((b) => {
      if (+a >= +b) return;
      const g = 100 + r(2000), w = Math.round(g * (0.42 + r(160) / 1000));
      list[a][2][b] = [w, g]; list[b][2][a] = [g - w, g];
    }));
    roles[role] = { games, champs: list };
  });
  E.PAIRS.forEach(([a, b]) => {
    const d = (duos[E.ROLES[a]] = duos[E.ROLES[a]] || {});
    Object.keys(roles[E.ROLES[a]].champs).forEach((x) => { d[x] = {}; Object.keys(roles[E.ROLES[b]].champs).forEach((y) => { if (x !== y) d[x][y] = [260 + r(80), 600]; }); });
  });
  // champion pairs and scaling, as in scoutlib/ratings.json
  const keys = Object.values(champs).map((c) => c[0]), tri = () => keys.slice(1).map((_, i) => keys.slice(i + 1).map(() => r(50) - 25));
  const team = { mean: 30, sd: 7, champs: keys, counters: tri(), allies: tri(), scaling: Object.fromEntries(keys.map((k) => [k, E.ROLES.map(() => r(200) - 100)])) };
  return { champs, roles, duos, team };
}
const data = fakeData();
const report = {
  players: E.ROLES.map((role, ri) => ({
    role, name: `P${ri}`, masteryAll: [[ri * 12 + 9, 60000]], masteryTop: [], pocket: [],
    champions: [1, 2, 3, 4].map((k) => ({ champ: ri * 12 + k, g: 20, wr: 0.55, roles: { [role]: 20 } })),
  })),
};
const comfort = [E.comfortFromReport(report), E.comfortFromReport(null)];
const model = (o) => E.buildModel(data, { comfort, samples: 4, ...o });
const sig = (s) => JSON.stringify([s.champ, s.role, s.final, s.alts]);
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg || ""} ${a} != ${b}`);

test("a full draft follows the tournament order and uses each champion once", () => {
  const r = E.simulate(model(), {});
  assert.equal(r.steps.length, 20);
  r.steps.forEach((s, i) => assert.deepEqual([s.kind, s.side], [E.ORDER[i].kind, E.ORDER[i].side]));
  assert.equal(new Set(r.steps.map((s) => s.champ)).size, 20);
  r.picks.forEach((t) => assert.ok(t.every((c) => c > 0)));
});

test("an entry never changes an earlier step", () => {
  const M = model(), base = E.simulate(M, {}).steps.map(sig), r = rng(3);
  for (let n = 0; n < 40; n++) {
    const locks = {};
    for (let k = 0; k <= r(3); k++) locks[r(20)] = { champ: 1 + r(60), role: r(2) ? r(5) : null };
    const first = Math.min(...Object.keys(locks).map(Number));
    const got = E.simulate(M, locks).steps.map(sig);
    assert.deepEqual(got.slice(0, first), base.slice(0, first));
  }
});

test("the remembered steps give the same answer as a fresh model", () => {
  const M = model(), locks = { 2: { champ: 14, role: null }, 6: { champ: 30, role: null }, 9: { champ: 3, role: 0 } };
  E.simulate(M, {}); E.simulate(M, { 2: locks[2] });
  assert.deepEqual(E.simulate(M, locks).steps.map(sig), E.simulate(model(), locks).steps.map(sig));
});

test("impossible entries are refused with the reason", () => {
  const M = model();
  let r = E.simulate(M, { 0: { champ: 5, role: null }, 6: { champ: 5, role: null } });
  assert.deepEqual(r.steps[6].conflict, { reason: "taken", step: 0 });
  assert.notEqual(r.steps[6].champ, 5);
  r = E.simulate(M, { 6: { champ: 7, role: null } }, [7]);
  assert.equal(r.steps[6].conflict.reason, "excluded");
  // a second top laner on the same side: played, but in another role
  const lead = { 6: { champ: 1, role: 0 } }, before = E.simulate(M, lead).steps.slice(0, 9).map((x) => x.champ);
  const spare = [2, 3, 4, 5, 6, 7, 8].find((c) => !before.includes(c));
  r = E.simulate(M, { ...lead, 9: { champ: spare, role: 0 } });
  assert.equal(r.steps[9].conflict.reason, "role");
  assert.equal(r.steps[9].champ, spare);
  assert.notEqual(r.steps[9].role, 0);
});

test("fearless champions are never used", () => {
  const M = model(), first = E.simulate(M, {}), gone = first.picks.flat();
  const next = E.simulate(M, {}, gone);
  next.steps.forEach((s) => assert.ok(!gone.includes(s.champ)));
});

test("a champion entered without a role goes where it is usually played", () => {
  const r = E.simulate(model(), { 6: { champ: 14, role: null }, 7: { champ: 40, role: null } });
  assert.equal(r.steps[6].role, 1);
  assert.equal(r.steps[7].role, 3);
});

test("the fast scan agrees with scoring each pick from scratch", () => {
  const M = model(), S = E.newState(M);
  E.apply(S, E.ORDER[0], 20, null);
  E.apply(S, { kind: "pick", side: 0 }, 1, 0);
  E.apply(S, { kind: "pick", side: 1 }, 25, 2);
  E.apply(S, { kind: "pick", side: 1 }, 3, 0);
  [0, 1].forEach((side) => {
    let n = 0;
    E.scanPicks(M, S, side, null, null, (c, ri, v) => {
      const pref = E.preference(M, S, side, ri, c);
      S.picks[side][ri] = c; S.used[c] = 1;
      near(v, (side ? -1 : 1) * E.evaluate(M, S) + pref, `side ${side} champ ${c}`);
      S.picks[side][ri] = -1; S.used[c] = 0; n++;
    });
    assert.ok(n > 30);
  });
});

test("the shown parts add up to the total", () => {
  const b = E.simulate(model(), {}).breakdown, t = b.totals;
  near(t.lane + t.comfort + t.syn + t.team, b.total);
});

test("what counters one side helps the other by as much", () => {
  const M = model(), at = (blue, red) => { const S = E.newState(M); S.picks = [blue, red]; return E.breakdown(M, S).totals.team; };
  const A = [1, 13, 25, 37, 49], B = [2, 14, 26, 38, 50];
  near(at(A, B), -at(B, A));
  assert.notEqual(at(A, B), 0);
});

test("game length moves the win rate the right way, around the total", () => {
  const b = E.simulate(model(), {}).breakdown, lean = b.team[0].tempo - b.team[1].tempo;
  const first = b.curve[0], last = b.curve[b.curve.length - 1];
  assert.ok(lean === 0 || Math.sign(last.v - first.v) === Math.sign(lean));
  near(b.curve.find((c) => c.t === 30).v, b.total);
  const M = E.buildModel({ ...data, team: { ...data.team, shape: [[20, -2], [30, 0], [40, 1]] } }, {});
  assert.deepEqual([10, 20, 25, 35, 60].map((t) => E.lengthEffect(M, t)), [-2, -2, -1, 0.5, 1]);
});

test("a game plan steers our picks, and only the choice", () => {
  const plan = (p) => E.simulate(model({ plan: [p, null] }), {});
  const early = plan({ tempo: "early" }), late = plan({ tempo: "late" }), even = plan({ tempo: "even" });
  assert.ok(early.breakdown.team[0].tempo < late.breakdown.team[0].tempo);
  assert.ok(Math.abs(even.breakdown.team[0].tempo) < Math.max(-early.breakdown.team[0].tempo, late.breakdown.team[0].tempo));
  // near-ties go to the champion the player knows, so judge the three styles together
  const free = plan(null).breakdown.team[0].z, gain = [0, 1, 2].reduce((t, k) => t + plan({ style: k }).breakdown.team[0].z[k] - free[k], 0);
  assert.ok(gain > 0.5, `gain ${gain}`);
  const t = late.breakdown.totals; // the plan itself is not in the win rate
  near(t.lane + t.comfort + t.syn + t.team, late.breakdown.total);
});

test("more mastery is never worth less", () => {
  for (let p = 0, last = -1; p < 2e6; p += 500) { const v = E.mastery(p); assert.ok(v >= last); last = v; }
});

test("every option in a group of equals is close, and likelihoods sum to 1", () => {
  E.simulate(model(), {}).steps.forEach((s) => {
    near(s.alts.reduce((t, a) => t + a.likely, 0), 1);
    assert.ok(s.alts[0].tie);
  });
});

test("mastery counts as having played, and old reports don't claim 'never'", () => {
  const top = comfort[0].TOP;
  assert.ok(top.complete);
  assert.ok(top.champs[9].v > top.unplayed);
  const old = { players: [{ role: "TOP", name: "x", champions: [], masteryTop: [{ champ: 5, points: 9000 }], pocket: [{ champ: 6, points: 80000 }] }] };
  const c = E.comfortFromReport(old).TOP;
  assert.equal(c.complete, false);
  assert.ok(c.champs[6].level > c.champs[5].level);
});

test("with real pools on, players pick what they play", () => {
  const known = (o) => { const r = E.simulate(model(o), {}); return r.picks[0].filter((c, ri) => comfort[0][E.ROLES[ri]].champs[c]).length; };
  assert.ok(known({ realPools: true }) >= known({ realPools: false }));
  assert.ok(known({ realPools: true }) >= 4);
});
