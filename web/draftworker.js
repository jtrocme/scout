/* Scout — runs the draft simulator (draft.js) off the page's thread. */
importScripts("/web/draft.js");
let data = null;
let model = null;
let optsKey = null; // rebuild the model only when the settings change
onmessage = (e) => {
  const m = e.data;
  try {
    if (m.data) { data = m.data; model = null; }
    if (m.opts) {
      const k = JSON.stringify(m.opts);
      if (!model || k !== optsKey) { model = DraftEngine.buildModel(data, m.opts); optsKey = k; }
    }
    if (!model) throw new Error("Simulateur pas prêt.");
    postMessage({ id: m.id, result: DraftEngine.simulate(model, m.locks, m.excluded) });
  } catch (err) {
    postMessage({ id: m.id, error: String(err && err.message || err) });
  }
};
