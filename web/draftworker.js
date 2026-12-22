/* Scout — runs the draft simulator (draft.js) off the page's thread. */
importScripts("/web/draft.js");
let data = null;
let latest = null; // last draft asked for
let models = {}; // rebuilt only when the settings change; "free" ignores our game plan
function model(name, opts) {
  const k = JSON.stringify(opts);
  if (!models[name] || models[name].k !== k) models[name] = { k, m: DraftEngine.buildModel(data, opts) };
  return models[name].m;
}
onmessage = (e) => {
  const m = e.data;
  latest = m.id;
  try {
    if (m.data) { data = m.data; models = {}; }
    if (!data) throw new Error("Simulateur pas prêt.");
    postMessage({ id: m.id, result: DraftEngine.simulate(model("main", m.opts), m.locks, m.excluded) });
    // what the plan costs: the same draft without it, unless a newer draft is waiting
    if ((m.opts.plan || []).some(Boolean)) setTimeout(() => {
      if (m.id !== latest) return;
      try {
        postMessage({ id: m.id, free: DraftEngine.simulate(model("free", { ...m.opts, plan: null }), m.locks, m.excluded) });
      } catch (err) {
        postMessage({ id: m.id, error: String(err && err.message || err) });
      }
    }, 30);
  } catch (err) {
    postMessage({ id: m.id, error: String(err && err.message || err) });
  }
};
