/* Scout — front end. Plain JS, no build step. */
(function () {
  const $app = document.getElementById("app");
  const ROLES = ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"];
  const ROLE_FR = { TOP: "Top", JUNGLE: "Jungle", MIDDLE: "Mid", BOTTOM: "ADC", UTILITY: "Support" };
  const ROLE_PLURAL = { TOP: "tops", JUNGLE: "junglers", MIDDLE: "mids", BOTTOM: "ADC", UTILITY: "supports" };
  const DD = "https://ddragon.leagueoflegends.com/cdn";
  let R = null; // current report

  // ---------- small utils ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const md = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  const NB = " ";
  const pct = (x) => (x == null ? "–" : Math.round(x * 100) + NB + "%");
  const num = (x, nd = 1) => (x == null || isNaN(x) ? "–" : Number(x).toFixed(nd).replace(".", ","));
  const signed = (x, nd = 0) => (x == null ? "–" : (x >= 0 ? "+" : "−") + num(Math.abs(x), nd));
  const sgnCls = (x, t = 0) => (x == null ? "" : x > t ? "good" : x < -t ? "bad" : "");
  const ord = (n) => (n === 1 ? "1<sup>er</sup>" : n + "<sup>e</sup>");
  const date = (ms) => { if (!ms) return "–"; const d = new Date(ms); return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" }); };
  const dateLong = (ms) => new Date(ms).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
  const mmss = (s) => { if (s == null) return "–"; s = Math.round(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  const wr = (w, g) => {
    if (w == null) return `<span class="muted">–</span>`;
    const c = g < 3 ? "muted" : w >= 0.55 ? "good" : w <= 0.45 ? "bad" : "";
    return `<span class="${c}">${pct(w)}</span>`;
  };
  async function api(path, opts) {
    const r = await fetch(path, opts);
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Erreur ${r.status}`);
    return r.json();
  }

  // ---------- static lookups ----------
  const champInfo = (id) => (R && R.static.champs[id]) || [String(id), "?", []];
  const champImgLazy = (id, cls = "ic") => (id == null ? "" : `<img class="${cls}" src="${DD}/${R.static.version}/img/champion/${champInfo(id)[0]}.png" alt="" loading="lazy">`);
  const champImg = champImgLazy;
  const champ = (id, cls) => (id == null ? "–" : `<span class="champ">${champImg(id, cls)}${esc(champInfo(id)[1])}</span>`);
  const champN = (id, n) => `<span class="champ">${champImg(id, "ic sm")}${esc(champInfo(id)[1])}<span class="x">×${n}</span></span>`;
  const itemName = (id) => (R.static.items[id] || id);
  const itemImg = (id) => `<img class="ic sm" src="${DD}/${R.static.version}/img/item/${id}.png" alt="" loading="lazy">`;
  const rune = (id) => { const r = R.static.runes[id]; return r ? `<img class="ic sm" src="${DD}/img/${r[1]}" alt="" loading="lazy" style="background:none">${esc(r[0])}` : id; };
  const spellImg = (id) => { const s = R.static.spells[id]; return s ? `<img class="ic sm" src="${DD}/${R.static.version}/img/spell/${s[1]}.png" alt="" title="${esc(s[0])}" loading="lazy">` : ""; };
  const spellName = (id) => (R.static.spells[id] || [id])[0];
  const played = (list) => `<span class="chips">${(list || []).map(([c, n]) => champN(c, n)).join("")}</span>`;

  // ---------- theme ----------
  const applyTheme = (t) => { if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; };
  applyTheme(store.get("theme", null));
  document.getElementById("theme").onclick = () => {
    const dark = document.documentElement.dataset.theme
      ? document.documentElement.dataset.theme === "dark"
      : matchMedia("(prefers-color-scheme: dark)").matches;
    const t = dark ? "light" : "dark";
    store.set("theme", t); applyTheme(t);
  };

  // ---------- router ----------
  let poller = null;
  async function route() {
    clearInterval(poller);
    const h = location.hash.slice(1) || "/";
    window.scrollTo(0, 0);
    try {
      if (h.startsWith("/job/")) return renderJob(h.slice(5));
      if (h.startsWith("/r/")) return await renderReport(decodeURIComponent(h.slice(3)));
      if (h === "/reports") return await renderReports();
      if (h.startsWith("/draft")) {
        const f = h.slice(7);
        return await (f ? renderDraft(decodeURIComponent(f)) : renderDraftPicker());
      }
      if (h.startsWith("/h2h")) {
        const parts = h.slice(4).split("/").filter(Boolean).map(decodeURIComponent);
        return await (parts.length >= 2 ? renderH2H(parts[0], parts[1]) : renderH2HPicker(parts[0]));
      }
      return await renderHome();
    } catch (e) {
      console.error(e);
      $app.innerHTML = `<p class="err">Impossible d'afficher cette page : ${esc(e.message)}</p><p><a href="#/">Retour</a></p>`;
    }
  }
  window.addEventListener("hashchange", route);

  // =====================================================================
  // Home: the team sheet
  // =====================================================================
  async function renderHome() {
    const last = store.get("lastForm", {});
    const p = last.players || {};
    $app.innerHTML = `
      <div class="home">
        <div>
          <h1>Nouvelle analyse</h1>
          <form id="f" autocomplete="off">
            <div class="sheet">
              ${ROLES.map((r) => `
                <div class="sheet-row">
                  <label for="p-${r}">${ROLE_FR[r]}</label>
                  <input id="p-${r}" name="${r}" value="${esc(p[r] || "")}" placeholder="Pseudo#TAG" spellcheck="false">
                </div>`).join("")}
            </div>
            <div class="opts">
              <label class="field"><span>Équipe</span><input name="team" value="${esc(last.team || "")}" placeholder="Équipe adverse"></label>
              <label class="field"><span>Serveur</span>
                <select name="region">${["euw", "eune", "na", "kr", "br", "lan", "las", "oce", "tr", "jp", "me"].map((r) => `<option ${r === (last.region || "euw") ? "selected" : ""}>${r}</option>`).join("")}</select></label>
              <label class="field"><span>Période</span>
                <select name="days">${[[30, "30 jours"], [60, "60 jours"], [90, "90 jours"], [120, "120 jours"], [180, "180 jours"]].map(([v, l]) => `<option value="${v}" ${v === (last.days || 90) ? "selected" : ""}>${l}</option>`).join("")}</select></label>
              <label class="field"><span>Games max / joueur</span>
                <select name="maxGames">${[30, 60, 100, 150, 250, 400].map((v) => `<option ${v === (last.maxGames || 150) ? "selected" : ""}>${v}</option>`).join("")}</select></label>
              <label class="field"><span>Détection de smurfs</span>
                <select name="smurf">${[["off", "Non"], ["quick", "Rapide"], ["normal", "Normale"], ["deep", "Poussée"]].map(([v, l]) => `<option value="${v}" ${v === (last.smurf || "normal") ? "selected" : ""}>${l}</option>`).join("")}</select></label>
              <label class="field check"><input type="checkbox" name="timelines" ${last.timelines === false ? "" : "checked"}><span>Timelines (positions, early, pathing · ×2 requêtes)</span></label>
            </div>
            <div class="go">
              <button class="btn" type="submit">Lancer</button>
              <span id="keystate" class="keystate">Clé : vérification…</span>
            </div>
            <div id="err" class="err"></div>
          </form>
        </div>
        <aside class="folder">
          <h3>Rapports</h3>
          <div id="recent" class="muted small">…</div>
        </aside>
      </div>`;

    const f = document.getElementById("f");
    f.onsubmit = async (ev) => {
      ev.preventDefault();
      const fd = new FormData(f);
      const body = {
        players: Object.fromEntries(ROLES.map((r) => [r, (fd.get(r) || "").trim()])),
        team: fd.get("team"), region: fd.get("region"),
        days: +fd.get("days"), maxGames: +fd.get("maxGames"), smurf: fd.get("smurf"),
        timelines: !!fd.get("timelines"),
      };
      const bad = Object.entries(body.players).filter(([, v]) => v && !v.includes("#"));
      if (bad.length) { document.getElementById("err").textContent = `Format Pseudo#TAG attendu : ${bad.map(([r]) => ROLE_FR[r]).join(", ")}`; return; }
      store.set("lastForm", body);
      f.querySelector("button").disabled = true;
      try {
        const { job } = await api("/api/analyze", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        location.hash = `#/job/${job}`;
      } catch (e) {
        document.getElementById("err").textContent = e.message;
        f.querySelector("button").disabled = false;
      }
    };

    api("/api/reports").then((list) => {
      const el = document.getElementById("recent");
      if (!el) return;
      el.innerHTML = list.length ? `<ul>${list.slice(0, 10).map((r) => reportLi(r, "refresh")).join("")}</ul>` : `<p class="empty">Aucun rapport.</p>`;
      bindReportActions(el, () => {});
    }).catch(() => {});
    api(`/api/status?region=${last.region || "euw"}`).then((s) => {
      const el = document.getElementById("keystate");
      if (!el) return;
      if (!s.ok) { el.className = "keystate bad"; el.textContent = s.error; return; }
      el.textContent = s.dev ? "Clé dev · 100 req / 2 min" : `Clé prod · ${Math.round(s.perSecond)} req/s`;
    }).catch(() => {});
  }

  // actions: "" (none), "refresh" (compact, home page) or "all" (Rapports page)
  const reportLi = (r, actions = "") => `<li class="${actions ? "with-actions" : ""}"><a href="#/r/${encodeURIComponent(r.file)}">
      <div class="t">${esc(r.team)}</div>
      <div class="s">${r.generated ? dateLong(r.generated) : ""} · ${esc((r.region || "").toUpperCase())} · ${esc((r.players || []).join(", "))}</div></a>
      ${actions === "refresh" ? `<button class="linklike icon" data-refresh="${esc(r.file)}" data-team="${esc(r.team)}" title="Rafraîchir ce rapport" aria-label="Rafraîchir ${esc(r.team)}">↻</button>` : ""}
      ${actions === "all" ? `<span class="row-actions"><a class="linklike" href="#/draft/${encodeURIComponent(r.file)}">Draft</a>
        <button class="linklike" data-refresh="${esc(r.file)}" data-team="${esc(r.team)}">Rafraîchir</button>
        <button class="linklike" data-fullrefresh="${esc(r.file)}" data-team="${esc(r.team)}" title="Retélécharge toutes les games">Complet</button>
        <button class="linklike" data-rename="${esc(r.file)}" data-team="${esc(r.team)}">Renommer</button>
        <button class="linklike danger" data-delete="${esc(r.file)}" data-team="${esc(r.team)}">Supprimer</button></span>` : ""}</li>`;

  // rename / delete, shared by the list and the report page
  async function renameReport(file, current) {
    const team = prompt("Nouveau nom de l'équipe :", current || "");
    if (team == null || !team.trim() || team.trim() === current) return false;
    await api(`/api/reports/${encodeURIComponent(file)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ team: team.trim() }) });
    return true;
  }
  async function deleteReport(file, team) {
    if (!confirm(`Supprimer définitivement le rapport « ${team} » ? (les games en cache sont conservées)`)) return false;
    await api(`/api/reports/${encodeURIComponent(file)}`, { method: "DELETE" });
    return true;
  }
  async function refreshReport(file, team) {
    if (!confirm(`Relancer l'analyse de « ${team} » avec les mêmes joueurs et réglages ? Le rapport sera remplacé par la version à jour (les games déjà téléchargées restent en cache).`)) return;
    const { job } = await api(`/api/reports/${encodeURIComponent(file)}/refresh`, { method: "POST" });
    location.hash = `#/job/${job}`;
  }
  async function fullRefreshReport(file, team) {
    if (!confirm(`Rafraîchissement complet de « ${team} » : toutes les games sont retéléchargées (cache ignoré) puis le rapport est reconstruit avec la version actuelle de l'analyse.\n\nÀ utiliser si le rapport date d'une ancienne version ou d'une autre clé API. Beaucoup plus long qu'un rafraîchissement normal (plusieurs minutes, jusqu'à ~20 min avec une clé dev). Continuer ?`)) return;
    const { job } = await api(`/api/reports/${encodeURIComponent(file)}/refresh`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ full: true }) });
    location.hash = `#/job/${job}`;
  }
  function bindReportActions(root, after) {
    root.querySelectorAll("[data-refresh]").forEach((b) => (b.onclick = async (e) => {
      e.preventDefault();
      try { await refreshReport(b.dataset.refresh, b.dataset.team); } catch (err) { alert(err.message); }
    }));
    root.querySelectorAll("[data-fullrefresh]").forEach((b) => (b.onclick = async (e) => {
      e.preventDefault();
      try { await fullRefreshReport(b.dataset.fullrefresh, b.dataset.team); } catch (err) { alert(err.message); }
    }));
    root.querySelectorAll("[data-rename]").forEach((b) => (b.onclick = async (e) => {
      e.preventDefault();
      try { if (await renameReport(b.dataset.rename, b.dataset.team)) after("rename"); } catch (err) { alert(err.message); }
    }));
    root.querySelectorAll("[data-delete]").forEach((b) => (b.onclick = async (e) => {
      e.preventDefault();
      try { if (await deleteReport(b.dataset.delete, b.dataset.team)) after("delete"); } catch (err) { alert(err.message); }
    }));
  }

  async function renderReports() {
    const list = await api("/api/reports");
    $app.innerHTML = `<div class="folder" style="max-width:860px">
      <h1 style="margin-bottom:14px">Rapports</h1>
      ${list.length ? `<ul>${list.map((r) => reportLi(r, "all")).join("")}</ul>` : `<p class="empty">Aucun rapport.</p>`}</div>`;
    bindReportActions($app, () => renderReports());
  }

  // =====================================================================
  // Job progress
  // =====================================================================
  function renderJob(id) {
    $app.innerHTML = `<div class="progress"><h1>Analyse en cours</h1>
      <div class="bar"><i id="pbar" style="width:2%"></i></div><div id="pinfo" class="muted small"></div>
      <div id="pplayers" class="ptable"></div><div id="plog" class="log"></div></div>`;
    const tick = async () => {
      let j;
      try { j = await api(`/api/jobs/${id}`); } catch { clearInterval(poller); $app.innerHTML = `<p class="err">Cette analyse n'existe plus (le serveur a redémarré ?).</p>`; return; }
      const pr = j.progress || {};
      if (j.status === "done") { clearInterval(poller); location.hash = `#/r/${encodeURIComponent(j.report)}`; return; }
      if (j.status === "error") {
        clearInterval(poller);
        document.querySelector(".progress h1").textContent = "Erreur";
        document.getElementById("pinfo").innerHTML = `<span class="err">${esc(j.error)}</span> <a href="#/">Retour</a>`;
      }
      const total = pr.total || 0, done = pr.done || 0;
      const frac = total ? Math.min(1, done / total) : 0.03;
      document.getElementById("pbar").style.width = `${Math.max(3, frac * 100)}%`;
      const eta = pr.eta ? ` · estimation ≈ ${Math.max(1, Math.round(pr.eta / 60))} min` : "";
      document.getElementById("pinfo").textContent = `${Math.floor(j.elapsed / 60)} min ${j.elapsed % 60} s${eta}`;
      document.getElementById("pplayers").innerHTML = Object.entries(pr.players || {}).map(([n, s]) => `<div><span>${esc(n)}</span><span class="muted">${esc(s.games || "")} games</span></div>`).join("");
      document.getElementById("plog").innerHTML = (pr.log || []).slice(-14).map((l) => `<div><time>${new Date(l.t * 1000).toLocaleTimeString("fr-FR")}</time>${esc(l.msg)}</div>`).join("");
    };
    tick();
    poller = setInterval(tick, 1500);
  }

  // =====================================================================
  // Report
  // =====================================================================
  async function renderReport(file) {
    $app.innerHTML = `<p class="muted">Chargement…</p>`;
    R = upgrade(await api(`/api/reports/${encodeURIComponent(file)}`));
    const P = R.players;
    const SM = R.smurfPlayers || [];
    const smurfsOf = (p) => SM.filter((x) => x.smurfOf && x.smurfOf.role === p.role);
    const toc = [
      ["ensemble", "Vue d'ensemble"],
      ...P.flatMap((p) => [[pid(p), `${ROLE_FR[p.role]} · ${p.name}`], ...smurfsOf(p).map((x) => [pid(x), `↳ smurf · ${x.name}`])]),
      R.botlane ? ["botlane", "Botlane"] : null,
      ["premades", "Premades"],
      R.stack ? ["compos", "Compos en équipe"] : null,
      R.smurf && R.smurf.enabled ? ["smurfs", "Détection de smurfs"] : null,
    ].filter(Boolean);

    $app.innerHTML = `<div class="report">
      <nav class="toc" id="toc">
        ${toc.map(([id, l]) => `<a href="#${id}" data-target="${id}">${esc(l)}</a>`).join("")}
        <div class="tools noprint">
          <button class="btn ghost" onclick="window.print()">Imprimer / PDF</button>
          <a class="btn ghost" href="#/h2h/${encodeURIComponent(file)}">Face à face…</a>
          <a class="btn ghost" href="#/draft/${encodeURIComponent(file)}">Draft contre eux</a>
          <button class="btn ghost" id="add-smurfs" title="Ajouter à la main les comptes secondaires des joueurs, puis relancer l'analyse">Ajouter des smurfs</button>
          <button class="btn ghost" data-refresh="${esc(file)}" data-team="${esc(R.team)}">Rafraîchir</button>
          <button class="btn ghost" data-fullrefresh="${esc(file)}" data-team="${esc(R.team)}" title="Retélécharge toutes les games et reconstruit le rapport">Rafraîchissement complet</button>
          <div class="row-actions">
            <button class="linklike" data-rename="${esc(file)}" data-team="${esc(R.team)}">Renommer</button>
            <button class="linklike danger" data-delete="${esc(file)}" data-team="${esc(R.team)}">Supprimer</button>
          </div>
        </div>
      </nav>
      <div id="doc">
        <div id="smurf-editor" class="noprint" hidden></div>
        ${R.outdated ? `<p class="err">Rapport créé par une ancienne version : certaines sections (signaux, smurfs analysés, face à face) sont vides. <button class="linklike" data-refresh="${esc(file)}" data-team="${esc(R.team)}">Rafraîchis le rapport</button> — les games sont en cache, c'est rapide.</p>` : ""}
        ${R.stats && R.stats.staleRefetched ? `<p class="caption">${R.stats.staleRefetched} games du cache venaient d'une autre clé API et ont été retéléchargées.</p>` : ""}
        ${overview()}
        ${P.map((p) => playerPage(p) + smurfsOf(p).map(playerPage).join("")).join("")}
        ${R.botlane ? botlanePage() : ""}
        ${premadesPage()}
        ${R.stack ? compsPage() : ""}
        ${R.smurf && R.smurf.enabled ? smurfPage() : ""}
        <p class="muted small">${dateLong(R.generated)} · ${R.stats.games} games · ${R.stats.requests} requêtes API (${R.stats.cacheHits} en cache) · Data Dragon ${esc(R.static.version)}</p>
      </div>
    </div>`;

    document.querySelectorAll("#toc a[data-target]").forEach((a) => {
      a.onclick = (e) => { e.preventDefault(); document.getElementById(a.dataset.target).scrollIntoView({ behavior: "smooth", block: "start" }); };
    });
    hydrateMaps();
    spyToc();
    document.getElementById("add-smurfs").onclick = () => openSmurfEditor(file);
    bindReportActions(document.querySelector(".report"), (what) => {
      if (what === "delete") location.hash = "#/reports";
      else renderReport(file);
    });
  }

  // Reports made by an older version lack some fields: fill them so the page still renders.
  function upgrade(rep) {
    rep.outdated = !(rep.version >= 2);
    rep.smurfPlayers = rep.smurfPlayers || [];
    rep.botlaneSignals = rep.botlaneSignals || [];
    rep.teamBans = rep.teamBans || [];
    rep.players.forEach((p) => {
      p.signals = p.signals || [];
      p.objPart = p.objPart ?? (p.metrics ? p.metrics.objPart : null);
      p.surrender = p.surrender || { throws: 0, ahead20: 0, comebacks: 0, behind20: 0, ffLoss: null };
      p.log = p.log || [];
    });
    return rep;
  }

  const smurfTag = (sm) => (sm.manual ? "smurf · ajouté manuellement" : `smurf ${sm.score}`);

  // ---------- smurfs added by hand ----------
  // One block per player of the report, one input per smurf account (add / remove),
  // then the report is run again with them.
  function openSmurfEditor(file) {
    const box = document.getElementById("smurf-editor");
    if (!box.hidden) { box.hidden = true; return; }
    const saved = (R.params && R.params.manualSmurfs) || {};
    const roles = ROLES.filter((r) => R.roster && R.roster[r]);
    const line = (v = "") => `<div class="sm-line"><input value="${esc(v)}" placeholder="Pseudo#TAG" spellcheck="false" aria-label="Riot ID du smurf">
        <button type="button" class="linklike icon" data-del title="Retirer ce compte" aria-label="Retirer ce compte">×</button></div>`;
    box.innerHTML = `<section class="page sm-editor"><h2>Ajouter des smurfs</h2>
      <p class="caption">Indique les comptes secondaires que tu connais (format Pseudo#TAG), autant que nécessaire par joueur.
        L'analyse est relancée : chaque smurf a sa propre page juste après son joueur, avec le pool combiné, et ses champions comptent dans les bans conseillés.</p>
      <form id="sm-form" autocomplete="off">
        ${roles.map((r) => `<div class="sm-role" data-role="${r}">
          <div class="sm-who"><b>${ROLE_FR[r]}</b> <span class="muted">${esc(R.roster[r])}</span></div>
          <div class="sm-lines">${(saved[r] || []).map((x) => line(x.id || x)).join("")}</div>
          <button type="button" class="linklike" data-add>+ ajouter un smurf</button>
        </div>`).join("")}
        <div class="go">
          <button class="btn" type="submit">Relancer l'analyse avec ces smurfs</button>
          <button class="btn ghost" type="button" data-cancel>Annuler</button>
        </div>
        <div class="err" id="sm-err"></div>
      </form></section>`;
    box.hidden = false;
    const form = document.getElementById("sm-form");
    form.onclick = (e) => {
      const t = e.target;
      if (t.matches("[data-add]")) {
        const lines = t.closest(".sm-role").querySelector(".sm-lines");
        lines.insertAdjacentHTML("beforeend", line());
        lines.lastElementChild.querySelector("input").focus();
      } else if (t.matches("[data-del]")) t.closest(".sm-line").remove();
      else if (t.matches("[data-cancel]")) box.hidden = true;
    };
    // a player with no smurf yet starts with one empty line, ready to type in
    form.querySelectorAll(".sm-lines").forEach((l) => { if (!l.children.length) l.insertAdjacentHTML("beforeend", line()); });
    form.onsubmit = async (e) => {
      e.preventDefault();
      const err = document.getElementById("sm-err");
      const manualSmurfs = {};
      const bad = [];
      form.querySelectorAll(".sm-role").forEach((b) => {
        const ids = [...b.querySelectorAll("input")].map((i) => i.value.trim()).filter(Boolean);
        ids.forEach((v) => { if (!/^[^#]+#[^#]+$/.test(v)) bad.push(v); });
        if (ids.length) manualSmurfs[b.dataset.role] = ids;
      });
      if (bad.length) { err.textContent = `Format Pseudo#TAG attendu : ${bad.join(", ")}`; return; }
      const btn = form.querySelector("button[type=submit]");
      btn.disabled = true; btn.textContent = "Vérification des comptes…"; err.textContent = "";
      try {
        const { job } = await api(`/api/reports/${encodeURIComponent(file)}/refresh`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ manualSmurfs }) });
        location.hash = `#/job/${job}`;
      } catch (ex) {
        err.textContent = ex.message;
        btn.disabled = false; btn.textContent = "Relancer l'analyse avec ces smurfs";
      }
    };
    box.scrollIntoView({ behavior: "smooth", block: "start" });
    const first = form.querySelector("input");
    if (first) first.focus({ preventScroll: true });
  }

  const pid = (p) => (p.smurfOf ? `s-${p.role.toLowerCase()}-${p.puuid.slice(0, 8)}` : `p-${p.role.toLowerCase()}`);

  function spyToc() {
    const links = [...document.querySelectorAll("#toc a[data-target]")];
    const obs = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (en.isIntersecting) links.forEach((l) => l.classList.toggle("on", l.dataset.target === en.target.id));
      });
    }, { rootMargin: "-20% 0px -70% 0px" });
    links.forEach((l) => { const s = document.getElementById(l.dataset.target); if (s) obs.observe(s); });
  }

  // ---------- overview ----------
  function soloRank(p) {
    const r = (p.ranks || []).find((x) => x.queue === "SoloQ") || (p.ranks || [])[0];
    return r ? `${r.queue} : ${esc(r.label)} <span class="sec">(${pct(r.wr)} sur ${r.g} games)</span>` : `<span class="muted">non classé</span>`;
  }

  function overview() {
    const P = R.players;
    const SM = R.smurfPlayers || [];
    const queues = [...new Set(P.flatMap((p) => Object.keys(p.queues)))].join(" + ");
    const row = (p, smurf) => `<tr class="${smurf ? "subrow" : ""}">
          <td>${smurf ? "↳ " : ""}<a href="#" onclick="document.getElementById('${pid(p)}').scrollIntoView({behavior:'smooth'});return false">${esc(p.name)}<span class="muted">#${esc(p.tag)}</span></a>${smurf ? ` <span class="flag">${smurfTag(p.smurfOf)}</span>` : ""}</td>
          <td>${smurf ? "" : ROLE_FR[p.role]}</td>
          <td>${soloRank(p)}</td>
          <td class="n">${p.games}</td>
          <td class="n">${wr(p.wr, p.games)}</td>
          <td class="n">${num(p.kda.ratio, 2)}</td>
          <td class="n ${p.role === "UTILITY" ? "muted" : sgnCls(p.early.gd15, 50)}">${signed(p.early.gd15)}</td>
          <td class="n">${num(p.early.deaths14)}</td>
          <td><span class="chips">${p.champions.slice(0, 3).map((c) => champ(c.champ, "ic sm")).join("")}</span></td>
        </tr>`;
    const sigRows = [...P, ...SM].flatMap((p) => p.signals.filter((x) => x.tone !== "info").slice(0, 3).map((x) => [p, x]));
    return `<section class="page cover" id="ensemble">
      <h1>${esc(R.team)}</h1>
      <p class="meta">${dateLong(R.generated)} · ${esc(queues)} · ${R.params.days} j · ${esc(R.region.toUpperCase())}</p>
      <p class="legend">GD / CSD / XPD : écart avec le vis-à-vis à 15 min · WR vert ≥ 55 %, rouge ≤ 45 % (≥ 3 games) · ↳ smurf : compte secondaire probable (score ≥ 80) ou ajouté manuellement, analysé comme un titulaire.</p>

      <div class="tbl-wrap"><table>
        <tr><th>Joueur</th><th>Rôle</th><th>Rang</th><th class="n">G</th><th class="n">WR</th><th class="n">KDA</th><th class="n">GD@15</th><th class="n">Morts &lt;14</th><th>Champions</th></tr>
        ${P.map((p) => row(p, false) + SM.filter((x) => x.smurfOf.role === p.role).map((x) => row(x, true)).join("")).join("")}
      </table></div>

      <div class="two">
        <div>
          <div class="sub"><h3>Bans conseillés</h3></div>
          ${R.teamBans.length ? `<table><tr><th>#</th><th>Champion</th><th>Joueur</th><th class="n">G</th><th class="n">WR</th><th class="n">30 j</th></tr>
            ${R.teamBans.map((b, i) => `<tr><td>${i + 1}</td><td>${champ(b.champ)}</td><td>${esc(b.player)}</td><td class="n">${b.g}</td><td class="n">${wr(b.wr, b.g)}</td><td class="n">${b.g30}</td></tr>`).join("")}</table>`
            : `<p class="empty">Aucun candidat.</p>`}
        </div>
        <div>
          <div class="sub"><h3>Signaux clés</h3></div>
          ${sigRows.length ? `<table><tr><th>Joueur</th><th>Indicateur</th><th class="n">Valeur</th><th>Contexte</th></tr>${sigRows.map(([p, x]) => `<tr class="sig t-${x.tone}"><td>${esc(p.name)}</td><td>${sigLabel(x)}</td><td class="n"><b>${esc(x.value)}</b></td><td class="sec">${esc(x.ctx || "")}</td></tr>`).join("")}</table>` : `<p class="empty">–</p>`}
        </div>
      </div>
    </section>`;
  }

  const sigLabel = (x) => `${esc(x.label)}${x.champ != null ? " " + champ(x.champ, "ic sm") : ""}`;
  function signalsTable(list) {
    if (!list.length) return `<p class="empty">Aucun signal marquant.</p>`;
    const cats = [...new Set(list.map((x) => x.cat))];
    const sorted = cats.flatMap((c) => list.filter((x) => x.cat === c));
    const half = Math.ceil(sorted.length / 2);
    const col = (rows) => `<table class="signals"><tr><th></th><th>Indicateur</th><th class="n">Valeur</th><th>Contexte</th></tr>
      ${rows.map((x) => `<tr class="sig t-${x.tone}"><td class="cat">${esc(x.cat)}</td><td>${sigLabel(x)}</td><td class="n"><b>${esc(x.value)}</b></td><td class="sec">${esc(x.ctx || "")}</td></tr>`).join("")}</table>`;
    return `<div class="two">${col(sorted.slice(0, half))}${sorted.length > half ? col(sorted.slice(half)) : "<div></div>"}</div>`;
  }

  // ---------- player ----------
  const rk = () => "";
  const med = () => "";
  const kv = (k, v, extra = "") => `<div class="kv"><span class="k">${k}</span><span class="v">${v}${extra}</span></div>`;

  function playerPage(p) {
    const e = p.early, s = p.style;
    const spells = p.spells.map(([ids, n]) => `${ids.map(spellImg).join("")}${ids.map(spellName).join(" + ")} <span class="muted">(${n})</span>`).join(" · ");
    const ranks = (p.ranks || []).map((r) => `<span>${esc(r.queue)} <b>${esc(r.label)}</b> <span class="muted">${pct(r.wr)} · ${r.g} g</span></span>`).join("");
    const q = p.queues;
    const qline = (label) => q[label] ? `${q[label].g}g · ${wr(q[label].wr, q[label].g)}` : `<span class="muted">–</span>`;
    const focusNote = p.focusGames !== p.games ? `<span class="muted small">stats de jeu : ${p.focusGames} games ${ROLE_FR[p.role]} / ${p.games}</span>` : "";
    const sm = p.smurfOf;

    return `<section class="page ${sm ? "smurf-page" : ""}" id="${pid(p)}">
      <div class="phead">
        <div>
          <div class="kicker">${sm ? (sm.manual ? `Smurf de <b>${esc(sm.name)}</b> · ajouté manuellement · ` : `Smurf probable de <b>${esc(sm.name)}</b> · score ${sm.score}/100 · `) : ""}${ROLE_FR[p.role]}${p.level ? ` · niv. ${p.level}` : ""}</div>
          <h2>${esc(p.name)}<span class="tag">#${esc(p.tag)}</span></h2>
          <div class="line">${ranks || `<span class="muted">Non classé</span>`}</div>
          <div class="line"><span>${spells || "–"}</span></div>
        </div>
      </div>

      <div class="sub"><h3>Signaux</h3></div>
      ${signalsTable(p.signals)}

      <div class="banline">
        <span class="lbl">Bans</span>
        ${p.bans.length ? p.bans.map((b) => `<span>${champ(b.champ)} <span class="muted small">${b.g} g · ${pct(b.wr)}</span></span>`).join("") : `<span class="muted">–</span>`}
        ${p.rising.length ? `<span class="lbl" style="margin-left:18px">En hausse</span>${p.rising.map((r) => `<span>${champ(r.champ)} <span class="muted small">${r.g30} g / 30 j</span></span>`).join("")}` : ""}
      </div>

      ${sm && p.combined ? `<div class="sub"><h3>Pool combiné</h3><span class="muted">${esc(sm.name)} + ${esc(p.name)}</span></div>
        <div class="tbl-wrap"><table><tr><th>Champion</th><th class="n">G total</th><th class="n">WR total</th><th class="n">G main</th><th class="n">WR main</th><th class="n">G smurf</th><th class="n">WR smurf</th></tr>
        ${p.combined.map((c) => `<tr><td>${champ(c.champ)}</td><td class="n"><b>${c.g}</b></td><td class="n">${wr(c.wr, c.g)}</td><td class="n">${c.gMain || "–"}</td><td class="n">${c.gMain ? wr(c.wrMain, c.gMain) : "–"}</td><td class="n">${c.gSmurf || "–"}</td><td class="n">${c.gSmurf ? wr(c.wrSmurf, c.gSmurf) : "–"}</td></tr>`).join("")}</table></div>` : ""}

      <div class="sub"><h3>Chiffres</h3>${focusNote}</div>
      <div class="blocks">
        <div class="blk"><h4>Bilan</h4>
          ${kv("Games", p.games)}
          ${kv("Winrate", wr(p.focusWr, p.focusGames), rk(p, "wr"))}
          ${kv("KDA", `<span class="sec">${num(p.kda.k)}/${num(p.kda.d)}/${num(p.kda.a)}</span> ${num(p.kda.ratio, 2)}`, rk(p, "kda"))}
          ${kv("SoloQ", qline("SoloQ"))}
          ${kv("Flex", qline("Flex"))}
          ${kv("Ranked 5 stack", qline("Ranked 5 stack"))}
          ${kv("10 dernières", `${p.last10.w}/${p.last10.g} <span class="sec">· série ${p.streak.n} ${p.streak.win ? "V" : "D"}</span>`)}
        </div>
        <div class="blk"><h4>Early game (à 15 min)</h4>
          ${kv("Écart d'or", `<span class="${sgnCls(e.gd15, 50)}">${signed(e.gd15)}</span>`, rk(p, "gd15"))}
          ${kv("Écart de CS", `<span class="${sgnCls(e.csd15, 2)}">${signed(e.csd15)}</span>`, rk(p, "csd15"))}
          ${kv("Écart d'XP", `<span class="${sgnCls(e.xpd15, 50)}">${signed(e.xpd15)}</span>`, rk(p, "xpd15"))}
          ${kv(p.role === "JUNGLE" ? "Games avec avance" : "Lanes gagnées", pct(e.lanesWon), rk(p, "lanesWon"))}
          ${kv("First blood", pct(e.fb), rk(p, "fb"))}
          ${kv("Solo kills / game", num(e.soloKills), rk(p, "soloKills"))}
          ${kv("Morts avant 14 min", num(e.deaths14), rk(p, "deaths14"))}
          ${kv(p.role === "JUNGLE" ? "… dont vs jungler adverse" : "… dont sur gank", num(e.deathsGank14), rk(p, "deathsGank14"))}
        </div>
        <div class="blk"><h4>Style de jeu</h4>
          ${kv("Participation aux kills", pct(s.kp), rk(p, "kp"))}
          ${kv("Part des dégâts de l'équipe", pct(s.dmgShare), rk(p, "dmgShare"))}
          ${kv("Dégâts / min", num(s.dpm, 0), rk(p, "dpm"))}
          ${kv("CS / min", num(s.csm), rk(p, "csm"))}
          ${kv("Vision / min", num(s.vspm, 2), rk(p, "vspm"))}
          ${kv("Pinks / game", num(s.pinks), rk(p, "pinks"))}
          ${kv("Participation aux objectifs", pct(p.objPart), rk(p, "objPart"))}
        </div>
        <div class="blk"><h4>Durée des games</h4>
          ${kv("Durée moyenne", `${num(p.duration.avg, 0)} min`)}
          ${kv("WR games < 25 min", `${wr(p.duration.short.wr, p.duration.short.g)} <span class="sec">(${p.duration.short.g}g)</span>`)}
          ${kv("WR games > 32 min", `${wr(p.duration.long.wr, p.duration.long.g)} <span class="sec">(${p.duration.long.g}g)</span>`)}
          ${kv("Côté bleu", `${wr(p.side.blue.wr, p.side.blue.g)} <span class="sec">(${p.side.blue.g}g)</span>`)}
          ${kv("Côté rouge", `${wr(p.side.red.wr, p.side.red.g)} <span class="sec">(${p.side.red.g}g)</span>`)}
          ${kv("Temps passé mort", pct(s.timeDead))}
        </div>
      </div>

      <div class="sub"><h3>Détail de l'early</h3></div>
      <div class="detail">
        <div>
          ${kv("Écart d'or à 10 min", `<span class="${sgnCls(e.gd10, 50)}">${signed(e.gd10)}</span>`, med(p, "gd10", (v) => signed(v)))}
          ${kv("Écart de CS à 10 min", `<span class="${sgnCls(e.csd10, 1)}">${signed(e.csd10, 1)}</span>`, med(p, "csd10", (v) => signed(v, 1)))}
          ${kv("CS à 10 min", num(e.cs10, 0), med(p, "cs10", (v) => num(v, 0)))}
          ${kv(p.role === "JUNGLE" ? "Kills sur le jungler adverse (< 14 min)" : "Kills sur le vis-à-vis (< 14 min)", num(e.killsOnOpp14), med(p, "killsOnOpp14", num))}
          ${kv("Tué en 1v1 avant 14 min", num(e.deaths1v1_14), med(p, "deaths1v1_14", num))}
        </div>
        <div>
          ${kv(p.role === "JUNGLE" ? "… dont par le jungler adverse" : "… dont par le vis-à-vis", num(e.deaths1v1Opp14), med(p, "deaths1v1Opp14", num))}
          ${kv("Morts en 1v1 (toute la game)", num(e.deaths1v1), med(p, "deaths1v1", num))}
          ${kv("Morts avant 6 min", num(e.deaths6, 2), med(p, "deaths6", (v) => num(v, 2)))}
          ${kv("Première mort (moyenne)", e.firstDeath ? `${num(e.firstDeath / 60, 0)} min` : "–", med(p, "firstDeath", (v) => num(v / 60, 0) + " min"))}
          ${kv("Aucune mort avant 14 min", pct(e.noDeath14), med(p, "noDeath14", pct))}
        </div>
        <div>
          ${kv("Donne le first blood", pct(e.gaveFB), med(p, "gaveFB", pct))}
          ${kv("WR en avance à 15 min", `${wr(e.wrAhead15, e.gAhead15)} <span class="sec">(${e.gAhead15}g)</span>`, med(p, "wrAhead15", pct))}
          ${kv("WR en retard à 15 min", `${wr(e.wrBehind15, e.gBehind15)} <span class="sec">(${e.gBehind15}g)</span>`, med(p, "wrBehind15", pct))}
          ${kv("Niveau 6", e.lvl6 ? mmss(e.lvl6) : "–", e.lvl6Diff != null ? `<span class="med">(${signed(e.lvl6Diff)} s vs vis-à-vis)</span>` : "")}
          ${kv("Premier retour en base", e.firstBack ? mmss(e.firstBack) : "–")}
          ${p.role !== "JUNGLE" && p.role !== "UTILITY" ? kv("Plaques prises / game", num(e.plates)) : ""}
        </div>
      </div>

      ${championsTable(p)}
      ${matchupTables(p)}
      ${movementSection(p)}
      ${extrasSection(p)}
    </section>`;
  }

  function championsTable(p) {
    return `<div class="sub"><h3>Champions</h3><span class="muted">toutes ses games de la période · 30 j = games sur les 30 derniers jours</span></div>
    <div class="tbl-wrap"><table>
      <tr><th>Champion</th><th class="n">G</th><th class="n">WR</th><th class="n">30 j</th><th>KDA</th><th class="n">CS/m</th><th class="n">Dmg/m</th><th class="n">KP</th>
      <th class="n">GD@15</th><th class="n">CSD@15</th><th>Rune (la + jouée)</th><th>1<sup>er</sup> item (le + acheté)</th><th class="n">Dernière</th></tr>
      ${p.champions.map((c) => `<tr>
        <td>${champ(c.champ)}</td><td class="n">${c.g}</td><td class="n">${wr(c.wr, c.g)}</td><td class="n">${c.g30 || `<span class="muted">0</span>`}</td>
        <td><b>${num(c.kda, 2)}</b> <span class="sec">(${num(c.k)}/${num(c.d)}/${num(c.a)})</span></td>
        <td class="n">${num(c.csm)}</td><td class="n">${num(c.dpm, 0)}</td><td class="n">${pct(c.kp)}</td>
        <td class="n ${sgnCls(c.gd15, 50)}">${signed(c.gd15)}</td><td class="n ${sgnCls(c.csd15, 2)}">${signed(c.csd15)}</td>
        <td>${c.rune ? `${rune(c.rune[0])} <span class="sec">${c.rune[1]}/${c.rune[2]}</span>` : "–"}</td>
        <td>${c.item ? `${itemImg(c.item[0])}${esc(itemName(c.item[0]))} <span class="sec">${c.item[1]}/${c.item[2]}</span>` : "–"}</td>
        <td class="n">${date(c.last)}</td></tr>`).join("")}
    </table></div>`;
  }

  function vsTable(rows, head, keyFn) {
    if (!rows.length) return `<p class="empty">Pas assez de games.</p>`;
    return `<div class="tbl-wrap"><table><tr><th>${head}</th><th class="n">G</th><th class="n">WR</th><th class="n">KDA</th><th class="n">GD@15</th><th>Il joue</th></tr>
      ${rows.map((r) => `<tr><td>${keyFn(r.key)}</td><td class="n">${r.g}</td><td class="n">${wr(r.wr, r.g)}</td><td class="n">${num(r.kda, 2)}</td>
      <td class="n ${sgnCls(r.gd15, 50)}">${signed(r.gd15)}</td><td>${played(r.played)}</td></tr>`).join("")}</table></div>`;
  }

  function matchupTables(p) {
    return `<div class="two">
      <div><div class="sub"><h3>Contre quel vis-à-vis</h3><span class="muted">au moins 2 games</span></div>${vsTable(p.vsOpp, "Vis-à-vis", (k) => champ(k))}</div>
      <div><div class="sub"><h3>Contre quel type de champion</h3></div>${vsTable(p.vsClass, "Classe adverse", esc)}</div>
    </div>`;
  }

  // ---------- movement / maps ----------
  let mapId = 0;
  const MAPS = {};
  function mapSlot(kind, data, opts, caption) {
    const id = `map${++mapId}`;
    MAPS[id] = { kind, data, opts };
    return `<div class="mapbox"><div id="${id}"></div><figcaption>${caption}</figcaption></div>`;
  }
  function hydrateMaps() {
    Object.entries(MAPS).forEach(([id, m]) => {
      const el = document.getElementById(id);
      if (!el) return;
      const fig = m.kind === "events" ? RiftMaps.eventMap(R.static.version, m.data, m.opts) : RiftMaps.heatMap(R.static.version, m.data, m.opts);
      el.appendChild(fig);
      delete MAPS[id];
    });
  }
  const bars = (rows, total) => rows.map(([label, n, extra]) => `<tr><td>${esc(label)}</td><td class="n">${n}</td>
      <td><div class="barcell"><i style="width:${Math.round(100 * n / Math.max(total, 1))}px"></i><span>${pct(n / Math.max(total, 1))}${extra ? " · " + extra : ""}</span></div></td></tr>`).join("");

  function eventCounts(evs) {
    const c = { k: 0, a: 0, d: 0 };
    evs.forEach((e) => c[e[3]]++);
    return `<span class="dot-k">●</span> ${c.k} · <span class="dot-a">○</span> ${c.a} · <span class="dot-d">✕</span> ${c.d}`;
  }

  function movementSection(p) {
    const mv = p.movement;
    if (!mv || !mv.games) return `<p class="muted small">Pas de timeline disponible : positions et pathing non calculés.</p>`;
    const ev = mv.events || [];
    const ev07 = ev.filter((e) => e[0] < 420), ev714 = ev.filter((e) => e[0] >= 420);
    const zoneRows = (mv.zoneTable || []).map((z) => `<tr><td>${esc(z.zone)}</td><td class="n good">${z.k}</td><td class="n">${z.a}</td><td class="n bad">${z.d}</td></tr>`).join("");
    const totals = ev.reduce((a, e) => (a[e[3]]++, a), { k: 0, a: 0, d: 0 });
    const killMaps = `<div class="sub"><h3>Kills, assists et morts avant 14 min</h3></div>
      <div class="three" style="grid-template-columns:1fr 1fr 1.1fr">
        ${mapSlot("events", ev07, {}, `0 à 7 min · ${eventCounts(ev07)}`)}
        ${mapSlot("events", ev714, {}, `7 à 14 min · ${eventCounts(ev714)}`)}
        <div><div class="tbl-wrap"><table><tr><th>Zone</th><th class="n">Kills</th><th class="n">Assists</th><th class="n">Morts</th></tr>${zoneRows}</table></div>
        <p class="caption">${totals.k} K · ${totals.a} A · ${totals.d} M · ${mv.games} games · positions brutes, sans miroir</p></div>
      </div>`;
    const pos = mv.positions || [];
    const heat = (from, to) => pos.filter((x) => x[0] >= from && x[0] <= to).map((x) => [x[1], x[2], x[3]]);
    const heatmaps = `<div class="maps" style="margin-top:12px">
        ${mapSlot("heat", heat(1, 6), {}, "1 à 6 min")}
        ${mapSlot("heat", heat(7, 14), {}, "7 à 14 min")}
      </div><p class="caption">1 position / min / game · côté rouge mis en miroir (base en bas à gauche)</p>`;
    const zt = mv.zoneTime || [];
    const ztTotal = zt.reduce((a, z) => a + z[1], 0);
    const timeTable = `<div class="tbl-wrap"><table><tr><th>Zone</th><th class="n">Minutes</th><th></th></tr>${bars(zt.map((z) => [z[0], z[1]]), ztTotal)}</table></div>`;

    if (p.role === "JUNGLE") {
      const side = mv.startSide || [];
      const sideTotal = side.reduce((a, s) => a + s[1], 0);
      return `<div class="sub"><h2 style="font-size:24px">Pathing jungle</h2></div>
        <div class="figures">
          <div class="fig"><div class="v">${mv.games}</div><div class="k">games avec timeline</div></div>
          <div class="fig"><div class="v">${pct(mv.invade1)}</div><div class="k">invade niveau 1</div></div>
          <div class="fig"><div class="v">${pct(mv.enemyJg6)}</div><div class="k">dans la jungle adverse avant 6 min</div></div>
          <div class="fig"><div class="v">${pct(mv.scuttle34)}</div><div class="k">au scuttle à 3-4 min</div></div>
          <div class="fig"><div class="v">${pct(mv.back35)}</div><div class="k">back entre 3 et 5 min</div></div>
          ${mv.firstTakedown && mv.firstTakedown[0] ? `<div class="fig"><div class="v">${esc(mv.firstTakedown[0][0])}</div><div class="k">1<sup>er</sup> kill/assist, vers ${num(mv.firstTakedown[0][2])} min</div></div>` : ""}
          ${p.jungle ? `<div class="fig"><div class="v">${num(p.jungle.jgCs10, 0)}</div><div class="k">camps tués avant 10 min</div></div>
          <div class="fig"><div class="v">${num(p.jungle.enemyCamps)}</div><div class="k">camps adverses volés / game</div></div>` : ""}
        </div>
        ${killMaps}
        <div class="three" style="grid-template-columns:repeat(4,minmax(0,1fr));gap:0 22px">
          <div><div class="sub"><h3>Côté de départ</h3></div><table><tr><th>Côté</th><th class="n">G</th><th></th></tr>${bars(side, sideTotal)}</table>
            <p class="caption">Par champion : ${(mv.startSideByChamp || []).map(([c, s, n, t]) => `${champInfo(c)[1]} ${s} ${n}/${t}`).join(" · ")}</p></div>
          <div><div class="sub"><h3>Où est-il à 3:00 ?</h3></div><table><tr><th>Zone</th><th class="n">G</th><th></th></tr>${bars(mv.at3 || [], mv.games)}</table></div>
          <div><div class="sub"><h3>Et à 4:00 ?</h3></div><table><tr><th>Zone</th><th class="n">G</th><th></th></tr>${bars(mv.at4 || [], mv.games)}</table></div>
          <div><div class="sub"><h3>Première lane visitée</h3><span class="muted">2-10 min</span></div><table><tr><th>Lane</th><th class="n">G</th><th></th></tr>
            ${bars((mv.firstLane || []).map(([l, n, m]) => [l.replace("Lane ", ""), n, `≈ ${num(m, 0)} min`]), mv.games)}</table></div>
        </div>
        <div class="sub"><h3>Où il passe son temps</h3><span class="muted">positions de 1 à 14 min</span></div>
        <div class="two"><div>${heatmaps}</div><div>${timeTable}</div></div>`;
    }

    let head = "", extra = "";
    if (p.role === "MIDDLE") {
      const o = mv.outside || {};
      head = `<div class="sub"><h2 style="font-size:24px">Roams</h2></div><div class="figures">
        <div class="fig"><div class="v">${mv.games}</div><div class="k">games avec positions</div></div>
        <div class="fig"><div class="v">${pct(mv.roamRate)}</div><div class="k">roam entre 3 et 14 min</div></div>
        <div class="fig"><div class="v">${mv.firstRoam ? num(mv.firstRoam, 0) + " min" : "–"}</div><div class="k">1<sup>er</sup> roam (moyenne)</div></div>
        <div class="fig"><div class="v">${o.of ? pct(o.n / o.of) : "–"} <span class="muted small">(${o.n || 0}/${o.of || 0})</span></div><div class="k">kills/assists hors mid</div></div>
        <div class="fig"><div class="v">${o.top || 0}</div><div class="k">… côté top</div></div>
        <div class="fig"><div class="v">${o.bot || 0}</div><div class="k">… côté bot</div></div></div>`;
      extra = `<div class="two"><div><div class="sub"><h3>Destination du premier roam</h3><span class="muted">3-14 min</span></div>
        <table><tr><th>Côté</th><th class="n">G</th><th></th></tr>${bars(mv.roamDest || [], mv.games)}</table>
        <p class="caption">Roam : position en lane top/bot, Drake ou Nashor entre 3 et 14 min</p></div>
        <div><div class="sub"><h3>Où il passe son temps</h3><span class="muted">3 à 14 min</span></div>${timeTable}</div></div>`;
    } else if (p.role === "UTILITY") {
      head = `<div class="sub"><h2 style="font-size:24px">Déplacements avant 15 min</h2></div><div class="figures">
        <div class="fig"><div class="v">${mv.games}</div><div class="k">games avec positions</div></div>
        <div class="fig"><div class="v">${pct(mv.roamRate)}</div><div class="k">roam avant 14 min</div></div>
        <div class="fig"><div class="v">${mv.firstRoam ? num(mv.firstRoam, 0) + " min" : "–"}</div><div class="k">1<sup>er</sup> roam (moyenne)</div></div>
        <div class="fig"><div class="v">${pct(mv.enemyJungleTime)}</div><div class="k">temps en jungle adverse</div></div>
        <div class="fig"><div class="v">${pct(mv.riverBotTime)}</div><div class="k">temps rivière bot</div></div></div>`;
      extra = `<div class="two"><div><div class="sub"><h3>Destination du premier roam</h3></div>
        <table><tr><th>Zone</th><th class="n">G</th><th></th></tr>${bars(mv.roamDest || [], mv.games)}</table>
        <p class="caption">Roam : mid, top, rivière top ou jungle côté top entre 3 et 14 min</p></div>
        <div><div class="sub"><h3>Répartition de son temps</h3><span class="muted">3 à 14 min</span></div>${timeTable}</div></div>`;
    } else {
      head = `<div class="sub"><h2 style="font-size:24px">Positions avant 15 min</h2></div><div class="figures">
        <div class="fig"><div class="v">${mv.games}</div><div class="k">games avec positions</div></div>
        <div class="fig"><div class="v">${pct(mv.roamRate)}</div><div class="k">quitte sa lane avant 14 min</div></div>
        <div class="fig"><div class="v">${mv.firstRoam ? num(mv.firstRoam, 0) + " min" : "–"}</div><div class="k">1<sup>re</sup> sortie (moyenne)</div></div></div>`;
      extra = `<div class="two"><div><div class="sub"><h3>Où il passe son temps</h3><span class="muted">3 à 14 min</span></div>${timeTable}</div>
        <div><div class="sub"><h3>Sorties de lane</h3></div><table><tr><th>Vers</th><th class="n">G</th><th></th></tr>${bars(mv.roamDest || [], mv.games)}</table></div></div>`;
    }
    return `${head}${heatmaps}${extra}${killMaps}`;
  }

  // ---------- extras ----------
  function extrasSection(p) {
    const obj = p.objectives || {};
    const objName = { DRAGON: "Drakes", HORDE: "Grubs", RIFTHERALD: "Héraut", BARON_NASHOR: "Nashor", ATAKHAN: "Atakhan" };
    const objRows = Object.entries(objName).filter(([k]) => obj[k]).map(([k, l]) => `<tr><td>${l}</td><td class="n">${obj[k].team}</td><td class="n">${obj[k].me}</td><td class="n">${pct(obj[k].part)}</td><td class="n">${obj[k].enemy}</td></tr>`).join("");
    const su = p.surrender;
    return `<div class="three">
        <div><div class="sub"><h3>Objectifs</h3></div>
          ${objRows ? `<table><tr><th></th><th class="n">Équipe</th><th class="n">Avec lui</th><th class="n">Part.</th><th class="n">Adv.</th></tr>${objRows}</table>` : `<p class="empty">–</p>`}</div>
        <div><div class="sub"><h3>Gestion de partie</h3></div>
          ${kv("Avances perdues (+3k @20)", `${su.throws}/${su.ahead20}`)}
          ${kv("Remontées (−3k @20)", `${su.comebacks}/${su.behind20}`)}
          ${kv("Défaites en FF", pct(su.ffLoss))}
          ${kv("Vision vs vis-à-vis", p.style.visionAdv != null ? signed(p.style.visionAdv * 100) + NB + "%" : "–")}
          ${kv("Games à son rôle", `${p.roleGames}/${p.games}`)}
          ${kv("Autres rôles", Object.entries(p.roles).filter(([r]) => r !== p.role && ROLE_FR[r]).sort((x, y) => y[1] - x[1]).map(([r, n]) => `${ROLE_FR[r]} ×${n}`).join(", ") || "–")}
        </div>
        <div><div class="sub"><h3>Picks cachés</h3><span class="muted">maîtrise ≥ 50k, 0 ranked</span></div>
          ${(p.pocket || []).length ? `<table><tr><th>Champion</th><th class="n">Points</th><th class="n">Dernière</th></tr>${p.pocket.map((m) => `<tr><td>${champ(m.champ)}</td><td class="n">${Math.round(m.points / 1000)}k</td><td class="n">${date(m.last)}</td></tr>`).join("")}</table>` : `<p class="empty">Aucun.</p>`}</div>
      </div>
      <div class="sub"><h3>Maîtrises</h3><span class="muted">toutes files</span></div>
      <div class="tbl-wrap"><table><tr><th>Champion</th><th class="n">Points</th><th class="n">Niveau</th><th class="n">Dernière</th><th class="n">Ranked (période)</th></tr>
        ${(p.masteryTop || []).map((m) => { const c = p.champions.find((x) => x.champ === m.champ); return `<tr><td>${champ(m.champ)}</td><td class="n">${Math.round(m.points / 1000)}k</td><td class="n">${m.level ?? "–"}</td><td class="n">${date(m.last)}</td><td class="n">${c ? `${c.g} g · ${wr(c.wr, c.g)}` : `<span class="muted">0</span>`}</td></tr>`; }).join("")}</table></div>`;
  }

  // ---------- botlane ----------
  function botlanePage() {
    const b = R.botlane;
    return `<section class="page" id="botlane"><h2>Botlane</h2>
      <p class="meta">ADC : <b>${esc(b.adc)}</b> · Support : <b>${esc(b.sup)}</b> <span class="muted">(rôles imposés)</span></p>
      ${(R.botlaneSignals || []).length ? `<table class="signals" style="max-width:560px">${R.botlaneSignals.map((x) => `<tr class="sig t-${x.tone}"><td>${esc(x.label)}</td><td class="n"><b>${esc(x.value)}</b></td></tr>`).join("")}</table>` : ""}
      <div class="figures">
        <div class="fig"><div class="v">${b.duo.g}</div><div class="k">games en duo</div></div>
        <div class="fig"><div class="v">${wr(b.duo.wr, b.duo.g)}</div><div class="k">WR duo</div></div>
        <div class="fig"><div class="v">${wr(b.adcSolo.wr, b.adcSolo.g)} <span class="muted small">(${b.adcSolo.g})</span></div><div class="k">WR de l'ADC sans lui</div></div>
        <div class="fig"><div class="v">${wr(b.supSolo.wr, b.supSolo.g)} <span class="muted small">(${b.supSolo.g})</span></div><div class="k">WR du support sans lui</div></div>
        <div class="fig"><div class="v ${sgnCls(b.botGd15, 50)}">${signed(b.botGd15)}</div><div class="k">GD bot à 15 min</div></div>
      </div>
      <div class="sub"><h3>Duos les plus joués</h3></div>
      ${b.pairs.length ? `<div class="tbl-wrap"><table><tr><th>ADC + Support</th><th class="n">G</th><th class="n">WR</th><th class="n">KDA ADC</th><th class="n">GD@15 ADC</th></tr>
        ${b.pairs.map((x) => `<tr><td>${champ(x.adc)} + ${champ(x.sup)}</td><td class="n">${x.g}</td><td class="n">${wr(x.wr, x.g)}</td><td class="n">${num(x.kda, 2)}</td><td class="n ${sgnCls(x.gd15, 50)}">${signed(x.gd15)}</td></tr>`).join("")}</table></div>` : `<p class="empty">Aucune game en duo.</p>`}
      <div class="two">
        <div><div class="sub"><h3>Duo vs type de support adverse</h3></div>${vsTable(b.duoVsSup, "Support adverse", esc)}</div>
        <div><div class="sub"><h3>Duo vs type d'ADC adverse</h3></div>${vsTable(b.duoVsAdc, "ADC adverse", esc)}</div>
      </div>
      <div class="sub"><h3>Duo vs combinaison botlane adverse</h3></div>${vsTable(b.duoVsCombo, "ADC + support adverses", esc)}
      <div class="two">
        <div><div class="sub"><h3>${esc(b.adc)} (toutes ses games ADC) vs type de support</h3></div>${vsTable(b.adcVsSup, "Support adverse", esc)}</div>
        <div><div class="sub"><h3>${esc(b.sup)} (toutes ses games support) vs type d'ADC</h3></div>${vsTable(b.supVsAdc, "ADC adverse", esc)}</div>
      </div>
    </section>`;
  }

  // ---------- premades ----------
  function premadesPage() {
    const pm = R.premades;
    const groups = Object.entries(pm.groups || {}).sort((a, b) => b[0] - a[0]).map(([n, g]) => `<b>${n} joueurs</b> × ${g} games`).join(", ");
    return `<section class="page" id="premades"><h2>Premades</h2>
      <div class="sub"><h3>Joueurs de la liste qui jouent ensemble</h3></div>
      ${pm.pairs.length ? `<div class="tbl-wrap"><table><tr><th>Joueur</th><th>Avec</th><th class="n">G</th><th class="n">WR</th></tr>
        ${pm.pairs.map((x) => `<tr><td>${esc(x.a)}</td><td>${esc(x.b)}</td><td class="n">${x.g}</td><td class="n">${wr(x.wr, x.g)}</td></tr>`).join("")}</table></div>
        <p class="caption">Groupes de 3 joueurs de la liste ou plus dans la même équipe : ${groups || "aucun"}.</p>` : `<p class="empty">Ils ne jouent jamais ensemble sur la période.</p>`}
      <div class="sub"><h3>Partenaires réguliers hors liste</h3><span class="muted">au moins 3 games ensemble</span></div>
      ${pm.regulars.length ? `<div class="tbl-wrap"><table><tr><th>Joueur</th><th class="n">G</th><th class="n">WR</th><th>Avec</th><th>Rôle</th><th class="n">Niveau</th></tr>
        ${pm.regulars.map((x) => `<tr><td>${esc(x.name)}</td><td class="n">${x.g}</td><td class="n">${wr(x.wr, x.g)}</td>
          <td>${x.with.map((w) => `${esc(w)} <span class="x">×${x.withCount[w]}</span>`).join(", ")}</td><td>${esc(x.roles.join(", "))}</td><td class="n">${x.level ?? "–"}</td></tr>`).join("")}</table></div>` : `<p class="empty">Personne.</p>`}
    </section>`;
  }

  // ---------- comps ----------
  function compsPage() {
    const s = R.stack;
    const queues = Object.entries(s.queues).map(([q, n]) => `${q} ${n}`).join(", ");
    const sizes = Object.entries(s.sizes).sort((a, b) => b[0] - a[0]).map(([n, g]) => `${n} joueurs : ${g}`).join(", ");
    const topDuo = s.duos[0];
    const comp = (list) => `<span class="comp">${list.map(([c, mine]) => `<img src="${DD}/${R.static.version}/img/champion/${champInfo(c)[0]}.png" class="${mine ? "" : "out"}" title="${esc(champInfo(c)[1])}" alt="">`).join("")}</span>`;
    return `<section class="page" id="compos"><h2>Compos en équipe</h2>
      <p class="meta"><b>${s.n} games</b> avec 3 joueurs de la liste ou plus dans la même équipe (${sizes}) · ${s.wins} V – ${s.n - s.wins} D (${wr(s.wr, s.n)}) · ${esc(queues)} · dernière le ${date(s.last)}</p>
      <p class="caption">Toutes positions confondues · en gris : joueurs hors liste.</p>
      <div class="two">
        <div><div class="sub"><h3>Champions joués en équipe</h3></div>
          <table><tr><th>Rôle</th><th>Joueur</th><th>Champions</th></tr>
          ${ROLES.filter((r) => s.players[r]).map((r) => { const x = s.players[r]; return `<tr><td>${ROLE_FR[r]}</td>
            <td><b>${esc(x.name)}</b><div class="sec">${x.g} games${x.otherRoles.length ? " · aussi " + x.otherRoles.map(([rr, n]) => `${rr} ×${n}`).join(", ") : ""}</div></td>
            <td>${played(x.champs)}</td></tr>`; }).join("")}</table></div>
        <div><div class="sub"><h3>Duos qui reviennent</h3></div>
          ${s.duos.length ? `<table><tr><th>Duo</th><th>Champions</th><th class="n">G</th><th class="n">WR</th></tr>${s.duos.map((d) => `<tr><td>${esc(d.roles)}</td><td>${champ(d.a, "ic sm")} ${champ(d.b, "ic sm")}</td><td class="n">${d.g}</td><td class="n">${wr(d.wr, d.g)}</td></tr>`).join("")}</table>` : `<p class="empty">Aucun duo de champions répété.</p>`}
          <div class="sub"><h3>Leurs bans en équipe</h3></div>
          ${s.bans.length ? played(s.bans) : `<p class="empty">–</p>`}
          <div class="sub"><h3>Picks réservés à l'équipe</h3></div>
          ${s.reserved.length ? s.reserved.map((x) => `<div class="kv"><span class="k">${champ(x.champ, "ic sm")} ${esc(x.player)}</span><span class="v">${x.g} games en stack (${x.w} V)${x.outside ? `, ${x.outside} fois sans la team` : ", jamais sans la team"}</span></div>`).join("") : `<p class="empty">Aucun.</p>`}
        </div>
      </div>
      <div class="three">
        <div><div class="sub"><h3>Profil de compo</h3><span class="muted">champions par game selon leur classe principale</span></div>
          <table><tr><th>Classe</th><th class="n">Eux</th><th class="n">En face</th></tr>${s.profile.map((x) => `<tr><td>${esc(x.cls)}</td><td class="n"><b>${num(x.us)}</b></td><td class="n muted">${num(x.them)}</td></tr>`).join("")}</table></div>
        <div><div class="sub"><h3>Dégâts et durée</h3></div>
          <p>Physiques <b>${pct(s.dmg[0])}</b> · magiques <b>${pct(s.dmg[1])}</b> · bruts <b>${pct(s.dmg[2])}</b></p>
          <table><tr><th>Durée</th><th class="n">G</th><th class="n">WR</th></tr>${s.durations.map((d) => `<tr><td>${d.label}</td><td class="n">${d.g}</td><td class="n">${wr(d.wr, d.g)}</td></tr>`).join("")}</table></div>
        <div><div class="sub"><h3>Objectifs</h3></div>
          <table><tr><th></th><th class="n">En 1<sup>er</sup></th><th class="n">Par game</th></tr>${s.objectives.map((o) => `<tr><td>${o.label}</td><td class="n">${pct(o.first)}</td><td class="n">${num(o.perGame)}</td></tr>`).join("")}</table></div>
      </div>
      <div class="sub"><h3>Dernières games en stack</h3></div>
      <div class="tbl-wrap"><table><tr><th>Date</th><th>File</th><th></th><th class="n">Durée</th><th>Leur compo (top → support)</th><th>En face</th></tr>
        ${s.recent.map((g) => `<tr><td>${date(g.start)}</td><td>${esc(g.queue)}</td><td class="wl ${g.win ? "good" : "bad"}">${g.win ? "V" : "D"}</td><td class="n">${Math.round(g.duration / 60)} min</td><td>${comp(g.us)}</td><td>${comp(g.them.map(([c]) => [c, true]))}</td></tr>`).join("")}</table></div>
    </section>`;
  }

  // ---------- smurfs ----------
  const hm = (ms) => new Date(ms).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  function nearCell(s) {
    if (!s.nearMisses) return `<span class="muted" title="rapport antérieur : rafraîchis-le">–</span>`;
    const n = s.nearCount ?? s.nearMisses.length;
    if (!n) return `<span class="muted">0</span>`;
    const tip = (s.nearMisses || []).map((x) => `${date(x.start)} : ${x.smurfAfter ? "main" : "smurf"} finit ${hm(x.end)} → ${x.smurfAfter ? "smurf" : "main"} commence ${hm(x.start)} (${x.gap} min)`).join("\n");
    return `<b class="${n >= 2 ? "bad" : ""}" title="${esc(tip)}">${n}</b><div class="sec">${s.nearTight || 0} ≤ 15 min · ${s.nearClose != null ? s.nearClose - (s.nearTight || 0) : "–"} ≤ 30 · ${s.nearClose != null ? n - s.nearClose : "–"} ≤ 60</div>`;
  }
  function smurfPage() {
    const sm = R.smurf;
    const ROLE_NAME = { TOP: "Top", JUNGLE: "Jungle", MIDDLE: "Mid", BOTTOM: "ADC", UTILITY: "Support" };
    const deep = new Set((R.smurfPlayers || []).map((x) => x.puuid));
    const blocks = ROLES.filter((r) => sm.players && sm.players[r]).map((r) => {
      const x = sm.players[r];
      const rows = x.suspects.map((s) => `<tr>
        <td>${deep.has(s.puuid) ? `<a href="#" onclick="document.querySelector('[id^=s-${r.toLowerCase()}-${s.puuid.slice(0, 8)}]').scrollIntoView({behavior:'smooth'});return false"><b>${esc(s.name)}</b></a>` : `<b>${esc(s.name)}</b>`}</td>
        <td class="n"><b class="${s.score >= 80 ? "bad" : ""}">${s.score}</b></td>
        <td class="n">${s.g}</td>
        <td class="n">${nearCell(s)}</td>
        <td class="sec">${s.friends.map(([n, k]) => `${esc(n)} ×${k}`).join(", ")}</td>
        <td>${ROLE_NAME[s.mainRole] || s.mainRole} <span class="sec">${pct(s.roleShare)}</span></td>
        <td>${s.commonChamps.length ? `<span class="chips">${s.commonChamps.map((c) => champImg(c, "ic sm")).join("")}</span> <span class="sec">${pct(s.champShare)}</span>` : `<span class="muted">aucun</span>`}${s.champs && s.champs.length ? `<div class="sec">joue : <span class="chips">${s.champs.map(([c]) => champImg(c, "ic sm")).join("")}</span></div>` : ""}</td>
        <td class="n">${s.hoursSim != null ? pct(s.hoursSim) : "–"}</td>
        <td class="n">${s.offDays != null ? pct(s.offDays) : "–"}</td>
        <td class="n">${s.level ?? "–"}</td>
        <td class="n">${s.verified ? `<span class="good">0 / ${s.checked}</span>` : `<span class="muted">0 / ${s.g}</span>`}</td>
      </tr>`).join("");
      const cleared = x.cleared.length ? `<p class="caption">Écartés : ${x.cleared.map((c) => `${esc(c.name)} (${esc(c.reason)})`).join(" · ")}</p>` : "";
      return `<div class="sub"><h3>${esc(x.player)}</h3><span class="muted">${ROLE_FR[r]} · partenaires analysés : ${x.friends.length}</span></div>
        ${rows ? `<div class="tbl-wrap"><table><tr><th>Compte</th><th class="n">Score</th><th class="n">G avec ses partenaires</th><th class="n">Enchaînements</th><th>Partenaires</th><th>Rôle</th><th>Champions communs</th><th class="n">Horaires sim.</th><th class="n">Jours où il ne joue pas</th><th class="n">Niv.</th><th class="n">Chevauchements</th></tr>${rows}</table></div>` : `<p class="empty">Aucun candidat ≥ 50.</p>`}
        ${cleared}`;
    }).join("");
    return `<section class="page" id="smurfs"><h2>Détection de smurfs</h2>
      <p class="legend">Méthode : comptes qui jouent avec les partenaires réguliers du joueur, jamais avec ni contre lui, jamais pendant ses games.
      Indice principal : les <b>enchaînements</b> — une game du joueur se termine et une game du compte commence moins d'une heure après (ou l'inverse), sans jamais se chevaucher. Un écart ≤ 15 min compte plein, ≤ 30 min un peu moins, ≤ 60 min peu — mais beaucoup d'enchaînements lâches finissent par peser. Plusieurs enchaînements = très probablement la même personne.
      Le reste du score : games avec ses partenaires, horaires, jours sans le joueur, niveau du compte, vérification des horaires (+10). Même rôle et mêmes champions ne font que renforcer le soupçon (un smurf sert souvent à s'entraîner sur d'autres champions).
      Chevauchements = games en même temps que le joueur / games comparées. ≥ 80 : analysé en détail.</p>
      ${sm.error ? `<p class="err">${esc(sm.error)}</p>` : ""}
      ${blocks}
    </section>`;
  }

  // =====================================================================
  // Head to head
  // =====================================================================
  const RANK_FR = (p) => (p.ranks || []).find((r) => r.queue === "SoloQ") || (p.ranks || [])[0];

  async function renderH2HPicker(a) {
    const list = await api("/api/reports");
    const opt = (sel) => list.map((r) => `<option value="${esc(r.file)}" ${r.file === sel ? "selected" : ""}>${esc(r.team)} · ${r.generated ? date(r.generated) : ""}</option>`).join("");
    $app.innerHTML = `<div style="max-width:720px"><h1>Face à face</h1>
      <p class="legend">Deux rapports existants, comparés rôle par rôle. Lance d'abord une analyse de chaque équipe (la tienne comprise).</p>
      ${list.length < 2 ? `<p class="empty">Il faut au moins deux rapports.</p>` : `
      <form id="h" class="opts" style="grid-template-columns:1fr 1fr">
        <label class="field"><span>Équipe A</span><select name="a">${opt(a || list[0].file)}</select></label>
        <label class="field"><span>Équipe B</span><select name="b">${opt(list.find((r) => r.file !== (a || list[0].file)).file)}</select></label>
        <div class="go"><button class="btn">Comparer</button></div>
      </form>`}</div>`;
    const f = document.getElementById("h");
    if (f) f.onsubmit = (ev) => { ev.preventDefault(); const fd = new FormData(f); location.hash = `#/h2h/${encodeURIComponent(fd.get("a"))}/${encodeURIComponent(fd.get("b"))}`; };
  }

  async function renderH2H(fa, fb) {
    $app.innerHTML = `<p class="muted">Chargement…</p>`;
    const [A, B] = (await Promise.all([api(`/api/reports/${encodeURIComponent(fa)}`), api(`/api/reports/${encodeURIComponent(fb)}`)])).map(upgrade);
    R = A; // static tables (champions, items) for icons
    R.static.champs = { ...B.static.champs, ...A.static.champs };
    const byRole = (T) => Object.fromEntries(T.players.map((p) => [p.role, p]));
    const PA = byRole(A), PB = byRole(B);
    const cmp = (va, vb, higher = true, fmt = (v) => num(v)) => {
      if (va == null && vb == null) return `<td class="n muted">–</td><td class="n muted">–</td>`;
      const better = va == null ? "b" : vb == null ? "a" : va === vb ? "" : (va > vb) === higher ? "a" : "b";
      return `<td class="n ${better === "a" ? "win" : ""}">${va == null ? "–" : fmt(va)}</td><td class="n ${better === "b" ? "win" : ""}">${vb == null ? "–" : fmt(vb)}</td>`;
    };
    const METRICS = [
      ["Rang SoloQ", (p) => (RANK_FR(p) || {}).score, true, (v, p) => esc((RANK_FR(p) || {}).label || "–")],
      ["Games", (p) => p.games, true, (v) => v],
      ["WR au rôle", (p) => p.focusWr, true, pct],
      ["KDA", (p) => p.kda.ratio, true, (v) => num(v, 2)],
      ["GD@15", (p) => p.early.gd15, true, (v) => signed(v)],
      ["CSD@15", (p) => p.early.csd15, true, (v) => signed(v)],
      ["XPD@15", (p) => p.early.xpd15, true, (v) => signed(v)],
      ["Lanes gagnées", (p) => p.early.lanesWon, true, pct],
      ["Morts < 14 min", (p) => p.early.deaths14, false, (v) => num(v)],
      ["Tué en 1v1 < 14", (p) => p.early.deaths1v1_14, false, (v) => num(v)],
      ["Solo kills", (p) => p.early.soloKills, true, (v) => num(v)],
      ["First blood", (p) => p.early.fb, true, pct],
      ["KP", (p) => p.style.kp, true, pct],
      ["Part dégâts", (p) => p.style.dmgShare, true, pct],
      ["Dégâts / min", (p) => p.style.dpm, true, (v) => num(v, 0)],
      ["CS / min", (p) => p.style.csm, true, (v) => num(v)],
      ["Vision / min", (p) => p.style.vspm, true, (v) => num(v, 2)],
      ["Part. objectifs", (p) => p.objPart, true, pct],
      ["WR en avance @15", (p) => p.early.wrAhead15, true, pct],
      ["WR en retard @15", (p) => p.early.wrBehind15, true, pct],
    ];

    // how a player does against the champions the other side actually plays
    const vsTheirPool = (me, them) => {
      if (!me || !them) return [];
      // only what they play in this role
      const role = them.role;
      const pool = them.champions.map((c) => ({ ...c, rg: (c.roles || {})[role] || 0 })).filter((c) => c.rg > 0).sort((x, y) => y.rg - x.rg);
      return pool.slice(0, 6).map((c) => {
        const r = (me.vsOppAll || []).find((x) => x.key === c.champ);
        return { champ: c.champ, theirG: c.rg, theirWr: c.wr, g: r ? r.g : 0, wr: r ? r.wr : null, gd15: r ? r.gd15 : null };
      });
    };
    const poolTable = (rows, me, them) => `<table><tr><th>${esc(them.name)} joue (${ROLE_FR[them.role]})</th><th class="n">G</th><th class="n">WR*</th><th class="n">${esc(me.name)} contre : G</th><th class="n">WR</th><th class="n">GD@15</th></tr>
      ${rows.map((x) => `<tr><td>${champ(x.champ, "ic sm")}</td><td class="n">${x.theirG}</td><td class="n">${wr(x.theirWr, x.theirG)}</td><td class="n">${x.g || `<span class="muted">0</span>`}</td><td class="n">${x.g ? wr(x.wr, x.g) : "–"}</td><td class="n ${sgnCls(x.gd15, 50)}">${x.g ? signed(x.gd15) : "–"}</td></tr>`).join("")}</table>`;
    const classLine = (me, them) => {
      const main = them.champions.find((c) => (c.roles || {})[them.role]);
      if (!main) return "";
      const cls = (R.static.champs[main.champ] || [, , []])[2][0];
      const r = (me.vsClass || []).find((x) => x.key === cls);
      return r ? `<span class="sec">${esc(me.name)} vs ${esc(cls)} : ${r.g} g · ${pct(r.wr)}</span>` : "";
    };

    // games where they met
    const met = [];
    const idx = {};
    B.players.forEach((p) => (p.log || []).forEach(([m, team, win, ch, start]) => { (idx[m] = idx[m] || []).push({ p, team, win, ch, start }); }));
    const seen = new Set();
    A.players.forEach((p) => (p.log || []).forEach(([m, team, win, ch, start]) => {
      if (!idx[m] || seen.has(m)) return;
      seen.add(m);
      const opp = idx[m].filter((x) => x.team !== team);
      const mates = idx[m].filter((x) => x.team === team);
      const aSide = A.players.filter((q) => (q.log || []).some((l) => l[0] === m && l[1] === team)).map((q) => q.name);
      met.push({ m, start, aWin: !!win, aSide, bSide: opp.map((x) => x.p.name), together: mates.map((x) => x.p.name) });
    }));
    met.sort((x, y) => y.start - x.start);
    const vsGames = met.filter((g) => g.bSide.length);
    const aWins = vsGames.filter((g) => g.aWin).length;

    const stackCmp = (k, f, higher = true, fmt = pct) => cmp(A.stack ? f(A.stack) : null, B.stack ? f(B.stack) : null, higher, fmt);
    const objFirst = (st, label) => { const o = (st.objectives || []).find((x) => x.label === label); return o ? o.first : null; };

    $app.innerHTML = `<div class="h2h">
      <div class="kicker"><a href="#/h2h">← choisir d'autres équipes</a></div>
      <h1>${esc(A.team)} <span class="muted">vs</span> ${esc(B.team)}</h1>
      <p class="meta">A : ${dateLong(A.generated)} · ${A.params.days} j · B : ${dateLong(B.generated)} · ${B.params.days} j</p>

      <div class="sub"><h3>Rôle par rôle</h3><span class="muted">en gras : meilleur des deux</span></div>
      <div class="tbl-wrap"><table class="h2h-grid"><tr><th></th>${ROLES.map((r) => `<th colspan="2" class="c">${ROLE_FR[r]}</th>`).join("")}</tr>
        <tr><th></th>${ROLES.map((r) => `<th class="n">${esc(PA[r] ? PA[r].name : "–")}</th><th class="n">${esc(PB[r] ? PB[r].name : "–")}</th>`).join("")}</tr>
        ${METRICS.map(([label, f, higher, fmt]) => `<tr><td>${label}</td>${ROLES.map((r) => {
          const a = PA[r], b = PB[r];
          return cmp(a ? f(a) : null, b ? f(b) : null, higher, (v) => fmt(v, a && f(a) === v ? a : b));
        }).join("")}</tr>`).join("")}
      </table></div>

      <div class="sub"><h3>Matchups de lane</h3><span class="muted">champions joués par le vis-à-vis à ce rôle · résultat du joueur contre eux · WR* = WR du champion toutes positions</span></div>
      ${ROLES.filter((r) => PA[r] && PB[r]).map((r) => `
        <div class="sub" style="margin-top:22px"><h3 style="font-size:17px">${ROLE_FR[r]} · ${esc(PA[r].name)} vs ${esc(PB[r].name)}</h3></div>
        <div class="two">
          <div>${poolTable(vsTheirPool(PA[r], PB[r]), PA[r], PB[r])}${classLine(PA[r], PB[r])}</div>
          <div>${poolTable(vsTheirPool(PB[r], PA[r]), PB[r], PA[r])}${classLine(PB[r], PA[r])}</div>
        </div>`).join("")}

      <div class="two">
        <div><div class="sub"><h3>Bans contre ${esc(B.team)}</h3></div>
          ${B.teamBans.length ? `<table><tr><th>Champion</th><th>Joueur</th><th class="n">G</th><th class="n">WR</th></tr>${B.teamBans.map((b) => `<tr><td>${champ(b.champ)}</td><td>${esc(b.player)}</td><td class="n">${b.g}</td><td class="n">${wr(b.wr, b.g)}</td></tr>`).join("")}</table>` : `<p class="empty">–</p>`}</div>
        <div><div class="sub"><h3>Bans contre ${esc(A.team)}</h3></div>
          ${A.teamBans.length ? `<table><tr><th>Champion</th><th>Joueur</th><th class="n">G</th><th class="n">WR</th></tr>${A.teamBans.map((b) => `<tr><td>${champ(b.champ)}</td><td>${esc(b.player)}</td><td class="n">${b.g}</td><td class="n">${wr(b.wr, b.g)}</td></tr>`).join("")}</table>` : `<p class="empty">–</p>`}</div>
      </div>

      <div class="sub"><h3>En équipe</h3><span class="muted">games à 3+ joueurs de la liste</span></div>
      <table style="max-width:640px"><tr><th></th><th class="n">${esc(A.team)}</th><th class="n">${esc(B.team)}</th></tr>
        <tr><td>Games en stack</td>${stackCmp("n", (s) => s.n, true, (v) => v)}</tr>
        <tr><td>WR en stack</td>${stackCmp("wr", (s) => s.wr)}</tr>
        ${["First blood", "1re tour", "1er drake", "1ers grubs", "Héraut", "1er nashor"].map((l) => `<tr><td>${l} (en 1er)</td>${stackCmp(l, (s) => objFirst(s, l))}</tr>`).join("")}
        <tr><td>Dégâts physiques</td>${stackCmp("p", (s) => s.dmg[0], null, pct).replace(/ win/g, "")}</tr>
        <tr><td>Dégâts magiques</td>${stackCmp("m", (s) => s.dmg[1], null, pct).replace(/ win/g, "")}</tr>
      </table>

      <div class="sub"><h3>Games entre les deux équipes</h3><span class="muted">${vsGames.length ? `${esc(A.team)} ${aWins} – ${vsGames.length - aWins} ${esc(B.team)}` : "aucune dans les périodes analysées"}</span></div>
      ${met.length ? `<table><tr><th>Date</th><th>Côté ${esc(A.team)}</th><th>Côté ${esc(B.team)}</th><th>Coéquipiers</th><th>Résultat A</th></tr>
        ${met.slice(0, 20).map((g) => `<tr><td>${date(g.start)}</td><td>${esc(g.aSide.join(", "))}</td><td>${esc(g.bSide.join(", ") || "–")}</td><td>${esc(g.together.join(", ") || "–")}</td><td class="wl ${g.aWin ? "good" : "bad"}">${g.aWin ? "V" : "D"}</td></tr>`).join("")}</table>` : ""}
    </div>`;
  }

  // =====================================================================
  // Draft simulator against a scouted team (engine: draft.js, in a worker)
  // =====================================================================
  const TIER_FR = [["emerald_plus", "Émeraude+"], ["platinum_plus", "Platine+"], ["diamond_plus", "Diamant+"], ["master_plus", "Master+"], ["all", "Tous rangs"]];
  const STYLE_FR = ["Engage", "Peel", "Poke"];
  const TEMPO_FR = [["early", "Early : gagner vite"], ["even", "Régulier"], ["late", "Late : scaler"]];
  const WEIGHT_FR = [["lane", "Matchups de lane"], ["syn", "Synergies"], ["team", "Contres hors lane"], ["comfort", "Niveau des joueurs"]];
  const DRAFT_DATA = {}; // tier -> promise of /api/draft/data
  let draftWorker = null;
  let workerTier = null; // tier whose data the worker holds
  let draftRun = 0; // last simulation asked for

  const fold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/gi, "").toLowerCase();
  const pts = (logOdds) => `${signed(logOdds * 25, 1)}${NB}pts`; // log-odds near 50 % -> points of win rate

  function loadDraftData(tier, retry) {
    DRAFT_DATA[tier] = DRAFT_DATA[tier] || (async () => {
      for (let first = true; ; first = false) {
        const d = await api(`/api/draft/data?tier=${tier}${retry && first ? "&retry=1" : ""}`);
        if (d.ready && !d.team) throw new Error("Scout a été mis à jour : ferme sa fenêtre et relance-le.");
        if (d.ready) return d;
        const el = document.getElementById("draft-wait");
        if (el) el.textContent = `Lecture des stats u.gg : ${d.done} / ${d.total || "…"} fichiers (une fois par patch, ~1 min)…`;
        await new Promise((r) => setTimeout(r, 1500));
      }
    })().catch((e) => { delete DRAFT_DATA[tier]; throw e; });
    return DRAFT_DATA[tier];
  }

  async function renderDraftPicker() {
    const list = await api("/api/reports");
    $app.innerHTML = `<div class="folder" style="max-width:860px"><h1>Draft</h1>
      <p class="legend">Choisis l'équipe adverse (un rapport existant). Le simulateur joue une draft complète des deux côtés, puis tu entres les bans et les picks au fur et à mesure et la suite s'adapte.</p>
      ${list.length ? `<ul>${list.map((r) => `<li><a href="#/draft/${encodeURIComponent(r.file)}"><div class="t">${esc(r.team)}</div>
        <div class="s">${r.generated ? dateLong(r.generated) : ""} · ${esc((r.region || "").toUpperCase())} · ${esc((r.players || []).join(", "))}</div></a></li>`).join("")}</ul>`
        : `<p class="empty">Aucun rapport : lance d'abord une analyse de l'équipe adverse.</p>`}</div>`;
  }

  async function renderDraft(file, retry) {
    const E = window.DraftEngine;
    $app.innerHTML = `<p class="muted">Chargement…</p>`;
    const them = upgrade(await api(`/api/reports/${encodeURIComponent(file)}`));
    R = them;
    const key = `draft2:${file}`;
    const st = Object.assign({ us: null, side: 0, tier: "emerald_plus", target: null, tempo: null, weights: {}, realPools: true, locks: {}, sel: 0, fearless: [] }, store.get(key, {}));
    st.weights = Object.assign({}, E.DEFAULTS.weights, st.weights);
    const save = () => store.set(key, st);
    const reports = (await api("/api/reports")).filter((r) => r.file !== file);
    if (st.us && !reports.some((r) => r.file === st.us)) st.us = null;
    const us = st.us ? await api(`/api/reports/${encodeURIComponent(st.us)}`) : null;

    $app.innerHTML = `<p class="muted" id="draft-wait">Stats u.gg…</p>`;
    let data;
    try { data = await loadDraftData(st.tier, retry); } catch (e) {
      $app.innerHTML = `<p class="err">${esc(e.message)}</p><button class="btn" id="draft-retry">Réessayer</button>`;
      document.getElementById("draft-retry").onclick = () => renderDraft(file, true);
      return;
    }
    if (!location.hash.startsWith("#/draft/")) return; // left the page meanwhile
    // every champion, with the newest icons
    R.static.version = data.version;
    Object.entries(data.champs).forEach(([id, c]) => { if (!R.static.champs[id]) R.static.champs[id] = [c[0], c[1], []]; else R.static.champs[id] = [c[0], R.static.champs[id][1], R.static.champs[id][2]]; });
    const cname = (id) => champInfo(id)[1];
    // the board is redrawn on every change: icons must not wait for lazy loading again
    const champImg = (id, cls) => champImgLazy(id, cls).replace(' loading="lazy"', "");
    const champ = (id, cls) => (id == null ? "–" : `<span class="champ">${champImg(id, cls)}${esc(cname(id))}</span>`);
    const champs = Object.entries(data.champs).map(([id, c]) => ({ id: +id, name: c[1], k: fold(c[1]), k2: fold(c[0]) })).sort((a, b) => a.name.localeCompare(b.name, "fr"));

    // sides: 0 = blue, 1 = red. `ours` is the side we play.
    const ours = st.side, theirs = 1 - st.side;
    const teamOf = (side) => (side === ours ? us : them);
    const comfort = [E.comfortFromReport(teamOf(0)), E.comfortFromReport(teamOf(1))];
    const sg = ours === 0 ? 1 : -1; // blue log-odds -> ours
    const ourP = (blue) => E.expit(sg * blue);
    const teamName = (side) => (side === ours ? (us ? us.team : "Nous") : them.team);
    const sideFR = (side) => (side === 0 ? "bleu" : "rouge");
    const who = (side) => (side === ours ? "nous" : "eux");
    // "B2" = blue's 2nd ban (or pick)
    const shortLabel = (i) => {
      const s = E.ORDER[i];
      const n = E.ORDER.slice(0, i + 1).filter((x) => x.kind === s.kind && x.side === s.side).length;
      return `${s.side ? "R" : "B"}${n}`;
    };
    const stepLabel = (i) => `${E.ORDER[i].kind === "ban" ? "Ban" : "Pick"} ${shortLabel(i)} (${who(E.ORDER[i].side)})`;
    const PHASES = [["Bans 1", 0, 6], ["Picks 1", 6, 12], ["Bans 2", 12, 16], ["Picks 2", 16, 20]];
    const ORDER_TXT = E.ORDER.map((s, i) => `${s.kind === "ban" ? "ban" : "pick"} ${shortLabel(i)}`).join(" · ");
    const styleOver = () => store.get("draftStyles", {});
    const styleOf = (id) => styleOver()[id] || (data.champs[id] && data.champs[id][2]) || [1, 1, 1];
    // how much a champion is played in a role on u.gg, and how often a lane was seen
    const roleGames = (ri, id) => { const c = data.roles[E.ROLES[ri]].champs[id]; return c ? c[1] : 0; };
    const roleShare = (ri, id) => roleGames(ri, id) / (data.roles[E.ROLES[ri]].games || 1);
    const laneSeen = (ri, a, b) => { const c = data.roles[E.ROLES[ri]].champs[a]; return (c && c[2][b] && c[2][b][1]) || 0; };
    const tempoMark = (ri, id) => {
      const v = ((data.team.scaling[data.champs[id][0]] || [])[ri] || 0) / 1000 / E.TEMPO;
      return Math.abs(v) < 0.8 ? "" : `<span class="tempo" title="${v > 0 ? "meilleur quand la game dure" : "meilleur quand la game est courte"}">${v > 0 ? "late" : "early"}</span>`;
    };
    const THIN = 200; // under this many games a lane win rate is mostly a guess
    const thin = (g) => (g < THIN ? `<span class="lvl" title="${g} games u.gg : le win rate de ce matchup est surtout estimé">peu de données</span>` : "");

    // what the player has done on a champion
    const level = (side, role, id) => {
      const c = comfort[side][role];
      if (!c.player) return "";
      const x = c.champs[id];
      if (!x) return c.complete ? `<span class="lvl bad">jamais joué</span>` : `<span class="lvl" title="Pas dans ses games ni dans ses meilleures maîtrises. Rafraîchis le rapport pour toutes les maîtrises.">aucune trace</span>`;
      if (x.gRole) return `<span class="lvl ${x.gRole >= 10 ? "good" : ""}">${x.gRole}${NB}g${x.wr != null && x.g >= 5 ? ` · ${pct(x.wr)}` : ""}</span>`;
      if (x.g) return `<span class="lvl">${x.g}${NB}g autre rôle</span>`;
      return `<span class="lvl">${x.pts < 1000 ? "&lt;1" : Math.round(x.pts / 1000)}k${NB}pts maîtrise</span>`;
    };

    const notes = [];
    if (data.missing) notes.push(`${data.missing} fichiers u.gg manquent : quelques matchups sont estimés. Nouvel essai automatique dans quelques minutes.`);
    const partial = [us, them].filter((t) => t && (t.players || []).some((p) => !p.masteryAll));
    if (partial.length) notes.push(`Rapport ${partial.map((t) => `<b>${esc(t.team)}</b>`).join(" et ")} fait avant la mise à jour : seules les meilleures maîtrises de chaque joueur sont connues. Rafraîchis-le pour toutes les avoir.`);
    if (!us) notes.push(`Pas de rapport pour notre équipe : nos joueurs sont supposés moyens, sur les champions populaires. Choisis notre rapport pour compter leur vrai niveau.`);

    $app.innerHTML = `<div class="draft2">
      <div class="kicker"><a href="#/r/${encodeURIComponent(file)}">← rapport ${esc(them.team)}</a> · <a href="#/draft">autre équipe</a></div>
      <h1>Draft contre ${esc(them.team)}</h1>
      <div class="draft-set">
        <label class="field"><span>Notre équipe</span><select id="d-us"><option value="">Sans rapport (niveau neutre)</option>${reports.map((r) => `<option value="${esc(r.file)}" ${r.file === st.us ? "selected" : ""}>${esc(r.team)}</option>`).join("")}</select></label>
        <div class="field"><span>Notre côté</span><div class="seg">${[0, 1].map((s) => `<button data-side="${s}" class="${s === ours ? "on" : ""} s${s}">${s ? "Rouge" : "Bleu"}</button>`).join("")}</div></div>
        <label class="field"><span>Plan de jeu : rythme</span><select id="d-tempo"><option value="">Au choix</option>${TEMPO_FR.map(([k, l]) => `<option value="${k}" ${st.tempo === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
        <label class="field"><span>Plan de jeu : style</span><select id="d-target"><option value="">Au choix</option>${STYLE_FR.map((s, k) => `<option value="${k}" ${st.target === k ? "selected" : ""}>${s}</option>`).join("")}</select></label>
        <label class="field"><span>Elo des stats</span><select id="d-tier">${TIER_FR.map(([v, l]) => `<option value="${v}" ${v === st.tier ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      </div>
      <details class="dmore" id="d-more"><summary>Réglages et fearless<span id="d-fl-n"></span></summary>
        <div class="weights">${WEIGHT_FR.map(([k, l]) => `<label><span>${l}</span><input type="range" min="0" max="2" step="0.1" value="${st.weights[k]}" data-w="${k}"><b id="w-${k}">×${num(st.weights[k])}</b></label>`).join("")}</div>
        <label class="dcheck"><input type="checkbox" id="d-real" ${st.realPools ? "checked" : ""}> Les joueurs prennent surtout ce qu'ils jouent vraiment <span class="muted small">(décoché : chacun peut prendre le meilleur champion sur le papier)</span></label>
        <div class="fearless"><span class="muted small">Fearless / bans en plus <span class="sec">(personne ne peut les prendre)</span></span>
          <span id="d-fl"></span>
          <button class="linklike" id="d-fl-pick">+ ajouter des champions</button>
          <button class="linklike" id="d-fl-game" title="Pour la game suivante d'une série fearless : les 10 picks de cette draft deviennent indisponibles et la draft repart de zéro">+ les 10 picks de cette draft (game suivante)</button>
          <button class="linklike" id="d-fl-clear">vider</button></div>
      </details>
      <details class="dmore"><summary>Comment ça marche</summary>
        <p class="legend">Les deux équipes draftent <b>dans l'ordre du tournoi</b> (${ORDER_TXT}). À chaque étape, le simulateur essaie les meilleures options et joue plusieurs suites possibles de la draft pour chacune ; le win rate affiché est leur moyenne. Les options trop proches pour être départagées sont marquées « équivalente » : choisis selon tes joueurs.</p>
        <p class="legend">Un pick fait avant le vis-à-vis peut être contré ensuite, et c'est compté. Chaque étape décide avec ce qui a déjà été joué, rien d'autre : entrer un champion ne change jamais ce qui vient avant.</p>
        <p class="legend">Le win rate compte les matchups de lane et les duos (u.gg, ${esc(data.patches.join(" + "))}), les contres entre champions qui ne sont pas face à face (appris sur ${num(data.team.games / 1e6)} millions de games ranked) et le niveau des joueurs (rapports). La draft seule prédit peu le vainqueur : 2 ou 3 points d'écart, c'est presque égal.</p>
        <p class="legend">Le <b>plan de jeu</b> oriente nos picks : un rythme (gagner tôt ou scaler) et un style (peel bat engage, poke bat peel, engage bat poke). Il ne change pas le calcul du win rate ; la page dit combien il coûte.</p>
      </details>
      ${notes.map((n) => `<p class="caption dnote">${n}</p>`).join("")}
      <div id="d-err"></div>
      <div class="dbar"><span id="d-now"></span>
        <span class="acts"><button class="btn ghost" id="d-undo" title="Ctrl+Z">Annuler</button><button class="btn ghost" id="d-reset">Recommencer</button></span></div>
      <p class="caption" id="d-cost"></p>
      <div id="d-seq" class="dseq"></div>
      <div class="dkey"><span class="k real"></span> joué <span class="k pred"></span> prévu par le simulateur</div>
      <div class="dwork">
        <div id="d-detail" class="ddetail"></div>
        <div class="dgridbox">
          <div class="dg-head"><b id="dg-for"></b>
            <input id="dg-q" placeholder="Chercher, puis Entrée" spellcheck="false" autocomplete="off" aria-label="Chercher un champion"></div>
          <div class="dg-roles"><button data-gr="" class="on">Tous</button>${E.ROLES.map((r, ri) => `<button data-gr="${ri}">${ROLE_FR[r]}</button>`).join("")}</div>
          <p class="err small" id="dg-msg" hidden></p>
          <div class="dg-list">${champs.map((c) => `<button data-c="${c.id}" title="${esc(c.name)}" aria-label="${esc(c.name)}">${champImgLazy(c.id, "ic")}</button>`).join("")}</div>
        </div>
      </div>
      <div id="d-board" class="dboard"></div>
      <div id="d-analysis"></div>
    </div>`;
    const $ = (id) => document.getElementById(id);
    const root = $app.querySelector(".draft2");

    // ---------- simulation (in the worker) ----------
    let result = null, timer = null;
    const plan = () => (st.target == null && !st.tempo ? null : { style: st.target, tempo: st.tempo });
    const opts = () => ({
      weights: st.weights,
      realPools: st.realPools,
      comfort,
      plan: ours === 0 ? [plan(), null] : [null, plan()],
      styles: styleOver(),
    });
    const fail = (msg) => {
      root.classList.remove("busy");
      $("d-err").innerHTML = `<p class="err">Le simulateur s'est arrêté : ${esc(msg)} <button class="linklike" id="d-again">relancer</button></p>`;
      $("d-again").onclick = () => { if (draftWorker) draftWorker.terminate(); draftWorker = null; run(); };
    };
    function run() {
      if (!draftWorker) { draftWorker = new Worker("/web/draftworker.js"); workerTier = null; }
      const id = ++draftRun; // shared by every draft page: an old answer is never shown
      const msg = { id, locks: st.locks, excluded: st.fearless, opts: opts() };
      if (workerTier !== st.tier) { msg.data = data; workerTier = st.tier; }
      root.classList.add("busy");
      $("d-cost").textContent = "";
      draftWorker.onerror = (e) => { if (root.isConnected) fail(e.message || "erreur inconnue"); };
      draftWorker.onmessage = (e) => {
        if (e.data.id !== draftRun || !root.isConnected) return;
        if (e.data.error) { fail(e.data.error); return; }
        if (e.data.free) { paintCost(e.data.free); return; } // same draft without our plan
        root.classList.remove("busy");
        $("d-err").innerHTML = "";
        result = e.data.result;
        paint();
      };
      draftWorker.postMessage(msg);
    }
    const runSoon = () => { clearTimeout(timer); timer = setTimeout(run, 120); };

    // ---------- changing the draft (all of it can be undone) ----------
    const past = [];
    const snapshot = () => JSON.stringify({ locks: st.locks, sel: st.sel, fearless: st.fearless });
    function change(fn) {
      const before = snapshot();
      fn();
      if (snapshot() !== before) past.push(before);
      save(); run();
    }
    function undo() {
      if (!past.length) return;
      Object.assign(st, JSON.parse(past.pop()));
      save(); run();
    }
    const nextOpen = (from) => { for (let j = from; j < 20; j++) if (!st.locks[j]) return j; return null; };
    // enter what was played at step i, then move on to the next open step
    function play(i, id, role) {
      change(() => {
        // a champion is played at one step only: entering it here moves it
        Object.keys(st.locks).forEach((j) => { if (+j !== i && st.locks[j].champ === id) delete st.locks[j]; });
        st.locks[i] = { champ: id, role: E.ORDER[i].kind === "pick" ? role : null };
        const n = nextOpen(i + 1);
        if (n != null) st.sel = n;
      });
    }
    // put step s's champion in another role; whoever was entered there takes its place
    function setRole(s, role) {
      change(() => {
        const other = result.steps.find((x) => x.kind === "pick" && x.side === s.side && x.role === role && x.i !== s.i && x.locked);
        if (other) st.locks[other.i] = { champ: other.champ, role: s.role };
        st.locks[s.i] = { champ: s.champ, role };
      });
    }

    // ---------- champion grid ----------
    let gridRole = null, fearlessMode = false;
    const grid = root.querySelector(".dg-list");
    const query = $("dg-q");
    const say = (t) => { $("dg-msg").hidden = !t; $("dg-msg").textContent = t || ""; };
    // why a champion can't be entered at the selected step, or null
    function blocked(id) {
      if (st.fearless.includes(id)) return "fearless / ban en plus";
      if (fearlessMode || !result) return null;
      const t = result.steps.find((x) => x.champ === id && x.i < st.sel);
      return t ? `déjà ${t.kind === "ban" ? "banni" : "pris"} à l'étape ${t.i + 1}` : null;
    }
    const matches = () => {
      const k = fold(query.value);
      return champs.filter((c) => (gridRole == null || roleShare(gridRole, c.id) >= E.DEFAULTS.minShare) && (!k || c.k.includes(k) || c.k2.includes(k)))
        .sort((a, b) => (k ? (b.k.startsWith(k) || b.k2.startsWith(k)) - (a.k.startsWith(k) || a.k2.startsWith(k)) : 0));
    };
    function paintGrid() {
      const show = new Set(matches().map((c) => c.id));
      grid.querySelectorAll("[data-c]").forEach((b) => {
        const id = +b.dataset.c, why = blocked(id);
        b.hidden = !show.has(id);
        b.classList.toggle("off", !!why);
        b.title = cname(id) + (why ? ` · ${why}` : "");
      });
      const s = E.ORDER[st.sel];
      $("dg-for").textContent = fearlessMode ? "Ajouter au fearless" : `${s.kind === "ban" ? "Bannir" : "Prendre"} : ${stepLabel(st.sel)}`;
      root.querySelectorAll("[data-gr]").forEach((b) => b.classList.toggle("on", b.dataset.gr === (gridRole == null ? "" : String(gridRole))));
      $("d-fl-pick").textContent = fearlessMode ? "terminé" : "+ ajouter des champions";
    }
    function take(id) {
      const why = blocked(id);
      if (why) { say(`${cname(id)} : ${why}.`); return; }
      say("");
      query.value = "";
      if (fearlessMode) { addFearless([id]); return; }
      const s = E.ORDER[st.sel];
      // the role filter also says which role it is played in, if that role is open
      const open = gridRole != null && s.kind === "pick" && !result.steps.some((x) => x.kind === "pick" && x.side === s.side && x.role === gridRole && x.i < st.sel);
      play(st.sel, id, open ? gridRole : null);
    }
    grid.onclick = (e) => { const b = e.target.closest("[data-c]"); if (b) take(+b.dataset.c); };
    query.oninput = () => { say(query.value.trim() && !matches().length ? `Aucun champion ne correspond à « ${query.value.trim()} »${gridRole != null ? " dans ce rôle" : ""}.` : ""); paintGrid(); };
    query.onkeydown = (e) => {
      if (e.key === "Escape") { query.value = ""; query.oninput(); }
      if (e.key !== "Enter" || !query.value.trim()) return;
      const m = matches();
      if (m.length) take(m[0].id); else query.oninput();
    };
    root.querySelectorAll("[data-gr]").forEach((b) => (b.onclick = () => { gridRole = b.dataset.gr === "" ? null : +b.dataset.gr; query.oninput(); }));

    // average win rate over the possible continuations, from the first open step
    const projected = (r) => { const now = nextOpen(0); return ourP(now == null || r.steps[now].final == null ? r.breakdown.total : r.steps[now].final); };
    function paintCost(free) {
      const d = 100 * (projected(result) - projected(free)), name = [TEMPO_FR.filter(([k]) => k === st.tempo).map(([, l]) => l.split(" :")[0].toLowerCase())[0], st.target != null ? STYLE_FR[st.target].toLowerCase() : null].filter(Boolean).join(" + ");
      $("d-cost").innerHTML = `Plan <b>${name}</b> : ${d < -0.75 ? `coûte environ <b>${num(-d)}${NB}pts</b> de win rate par rapport à la meilleure draft libre.` : "ne coûte presque rien par rapport à la meilleure draft libre."}`;
    }

    // ---------- painting ----------
    const select = (i) => { st.sel = i; fearlessMode = false; say(""); save(); paint(); };
    function paint() {
      const S = result.steps, b = result.breakdown, p = ourP(b.total);
      const played = S.filter((s) => s.locked).length, now = nextOpen(0);
      const stepOf = (side, role) => S.find((s) => s.kind === "pick" && s.side === side && s.role === role);
      const state = (s) => `${s.i === st.sel ? "sel" : ""} ${s.locked ? "locked" : "pred"}`;
      $("d-now").innerHTML = `${now == null ? "<b>Draft terminée</b>" : `<b>Étape ${now + 1}/20 : ${esc(stepLabel(now))}</b>`} · ${played} jouée${played > 1 ? "s" : ""} · notre win rate ${now == null ? "" : "projeté "}<b title="${now == null ? "" : "moyenne de plusieurs suites possibles"}">${pct(projected(result))}</b>`;
      $("d-cost").textContent = plan() && now != null ? "Plan de jeu : calcul du coût…" : "";
      $("d-undo").disabled = !past.length;
      $("d-reset").disabled = !Object.keys(st.locks).length;

      const cell = (s) => {
        const bad = s.conflict && st.locks[s.i];
        return `<button class="dstep s${s.side} ${s.kind} ${state(s)} ${bad ? "conflict" : ""} ${s.i === now ? "now" : ""}" data-step="${s.i}" title="${s.i + 1}. ${esc(stepLabel(s.i))}${bad ? " · saisie impossible" : ""}${s.champ != null ? ` : ${esc(cname(s.champ))} (${s.locked ? "joué" : "prévu"})` : ""}">
        <span class="lb"><i>${s.i + 1}</i> ${shortLabel(s.i)}</span>${s.champ != null ? champImg(s.champ, "ic") : `<span class="ic"></span>`}<span class="pr">${s.final == null ? "" : pct(ourP(s.final))}</span></button>`;
      };
      $("d-seq").innerHTML = PHASES.map(([name, a, z]) => `<div class="dphase" style="flex:${z - a}"><div class="kicker">${name}</div><div class="cells">${S.slice(a, z).map(cell).join("")}</div></div>`).join("");

      const slot = (s, side, role) => {
        if (!s || s.champ == null) return `<div class="dslot s${side} empty"></div>`;
        const vs = stepOf(1 - side, role), pl = comfort[side][E.ROLES[role]].player;
        const timing = vs && vs.champ != null ? (vs.i > s.i ? `<span class="tm blind" title="pris avant son vis-à-vis : l'adversaire a pu le contrer">à l'aveugle</span>` : `<span class="tm counter" title="pris après son vis-à-vis (${esc(cname(vs.champ))})">en réponse</span>`) : "";
        return `<button class="dslot s${side} ${state(s)}" data-step="${s.i}">
          ${champImg(s.champ, "ic lg")}<span class="nm"><b>${esc(cname(s.champ))}</b>
          <span class="sub2">${s.locked ? "" : "prévu · "}${esc(stepLabel(s.i))} ${timing}${pl ? ` · ${esc(pl)}` : ""} ${level(side, E.ROLES[role], s.champ)}</span></span></button>`;
      };
      const head = (side) => `<div class="dteam s${side} ${side === ours ? "us" : ""}"><div class="kicker">Côté ${sideFR(side)} · ${who(side)}</div>
        <div class="tn">${esc(teamName(side))}</div><div class="pc">${pct(side === ours ? p : 1 - p)}</div>
        <div class="dbans">${S.filter((s) => s.kind === "ban" && s.side === side && s.champ != null).map((s) => `<button class="dban ${state(s)}" data-step="${s.i}" title="${esc(stepLabel(s.i))} : ${esc(cname(s.champ))}">${champImg(s.champ, "ic")}</button>`).join("")}</div></div>`;
      $("d-board").innerHTML = `${now == null ? "" : `<p class="caption dline">La suite la plus probable selon le simulateur : une ligne possible parmi d'autres, son win rate peut s'écarter de la moyenne ci-dessus.</p>`}
        ${head(0)}<div class="dmid"><div class="kicker">Lane · notre WR</div></div>${head(1)}
        ${E.ROLES.map((role, ri) => {
          const l = b.lanes[ri];
          const lw = l.lane == null ? null : E.expit(sg * l.lane);
          return `${slot(stepOf(0, ri), 0, ri)}
            <div class="dmid"><span class="rl">${ROLE_FR[role]}</span>${lw == null ? "" : `<b class="${l.games < THIN ? "" : lw >= 0.52 ? "good" : lw <= 0.48 ? "bad" : ""}">${pct(lw)}</b>${l.games < THIN ? thin(l.games) : `<span class="sec">${l.games.toLocaleString("fr-FR") + NB}g</span>`}`}</div>
            ${slot(stepOf(1, ri), 1, ri)}`;
        }).join("")}`;

      $("d-fl-n").textContent = st.fearless.length ? ` · ${st.fearless.length} champion${st.fearless.length > 1 ? "s" : ""} indisponible${st.fearless.length > 1 ? "s" : ""}` : "";
      $("d-fl").innerHTML = st.fearless.map((c) => `<span class="flc">${champImg(c, "ic sm")}${esc(cname(c))} <button class="linklike" data-flrm="${c}" title="retirer" aria-label="retirer ${esc(cname(c))}">×</button></span>`).join("");
      root.querySelectorAll("[data-flrm]").forEach((x) => (x.onclick = () => change(() => { st.fearless = st.fearless.filter((c) => c !== +x.dataset.flrm); })));

      paintDetail();
      paintGrid();
      paintAnalysis(b, p);
      root.querySelectorAll("[data-step]").forEach((el) => (el.onclick = () => select(+el.dataset.step)));
    }

    // why an entry could not be applied as asked (the past decided otherwise)
    function conflictText(s) {
      const c = s.conflict, l = st.locks[s.i];
      if (!c || !l) return "";
      if (c.reason === "taken") return `Saisie impossible : ${esc(cname(l.champ))} a déjà été ${E.ORDER[c.step].kind === "ban" ? "banni" : "pris"} à l'étape ${c.step + 1} (${esc(stepLabel(c.step))}). Cette étape est jouée par le simulateur ; corrige l'étape ${c.step + 1} si ce n'est pas ce qui s'est passé.`;
      if (c.reason === "excluded") return `Saisie impossible : ${esc(cname(l.champ))} est dans la liste fearless / bans en plus.`;
      if (c.reason === "role") return `${ROLE_FR[E.ROLES[l.role]]} déjà pris par ce côté : ${esc(cname(l.champ))} joue ${ROLE_FR[E.ROLES[s.role]]}.`;
      return "";
    }
    // a flex pick entered earlier may sit in the role this champion really plays
    function swapHint(s) {
      if (s.kind !== "pick" || !s.locked) return null;
      const main = E.ROLES.map((_, ri) => roleGames(ri, s.champ)).reduce((m, g, ri, a) => (g > a[m] ? ri : m), 0);
      if (main === s.role || roleGames(main, s.champ) < 3 * roleGames(s.role, s.champ)) return null;
      const other = result.steps.find((x) => x.kind === "pick" && x.side === s.side && x.role === main && x.locked);
      return other ? { main, other } : null;
    }

    function paintDetail() {
      const s = result.steps[st.sel];
      const el = $("d-detail");
      if (!s) { el.innerHTML = ""; return; }
      const pick = s.kind === "pick", opp = 1 - s.side, mine = s.side === ours;
      const lock = st.locks[s.i];
      const best = s.alts[0], ties = s.alts.filter((a) => a.tie).length;
      const rows = s.alts.map((a) => {
        const chosen = a.champ === s.champ && a.role === s.role;
        const face = pick && a.face.length ? a.face.slice(0, 2) : [];
        const seen = face.length ? laneSeen(a.role, a.champ, face[0][0]) : null;
        return `<tr class="${chosen ? "chosen" : ""} ${a.tie ? "tie" : ""}"><td>${champ(a.champ)}${pick ? ` ${tempoMark(a.role, a.champ)}` : ""}</td>
          ${pick ? `<td>${ROLE_FR[E.ROLES[a.role]]}</td><td class="lvc">${level(s.side, E.ROLES[a.role], a.champ) || `<span class="muted">–</span>`}</td><td class="face">${face.map(([c]) => `<span title="${esc(cname(c))}">${champImg(c, "ic sm")}</span>`).join("") || "–"}${seen != null ? thin(seen) : ""}</td>` : ""}
          ${mine ? "" : `<td class="n">${pct(a.likely)}</td>`}
          <td class="n"><b>${pct(ourP(a.final))}</b></td><td>${a.tie ? (ties > 1 ? `<span class="eq">équivalente</span>` : `<span class="eq">meilleure</span>`) : `<span class="sec">${pts(sg * (a.final - best.final))}</span>`}</td>
          <td>${chosen && s.locked ? `<span class="muted small">joué</span>` : `<button class="linklike" data-take="${a.champ}" data-role="${pick ? a.role : ""}">${s.kind === "ban" ? "bannir" : "prendre"}</button>`}</td></tr>`;
      }).join("");
      const swap = swapHint(s);
      const sty = pick && s.champ != null ? styleOf(s.champ) : null;
      const advice = s.locked ? `<b>${esc(cname(s.champ))}</b> : joué`
        : mine ? (ties > 1 ? `${ties} options se valent : prends celle que ton joueur préfère` : `Une option se détache : <b>${esc(cname(best.champ))}</b>`)
        : `Ce qu'ils devraient ${pick ? "prendre" : "bannir"} : <b>${s.alts.slice().sort((a, b) => b.likely - a.likely).slice(0, 3).map((a) => esc(cname(a.champ))).join(", ")}</b>`;
      el.innerHTML = `<div class="dd-head"><h3>${esc(stepLabel(s.i))}</h3><span>${advice}</span></div>
        ${conflictText(s) ? `<p class="err">${conflictText(s)}</p>` : ""}
        ${swap ? `<p class="caption">${esc(cname(s.champ))} joue surtout ${ROLE_FR[E.ROLES[swap.main]]}, où ${esc(cname(swap.other.champ))} est placé. <button class="linklike" id="dd-swap">Échanger leurs rôles</button></p>` : ""}
        ${lock ? `<div class="dd-ctl">${pick && s.locked ? `<label>Rôle <select id="dd-role">${E.ROLES.map((r, ri) => `<option value="${ri}" ${s.role === ri ? "selected" : ""}>${ROLE_FR[r]}</option>`).join("")}</select></label>` : ""}<button class="btn ghost" id="dd-free">Effacer cette étape</button></div>` : ""}
        ${!pick && them.teamBans && them.teamBans.length && mine ? `<p class="caption">Bans conseillés par le rapport : ${them.teamBans.slice(0, 6).map((x) => `<button class="linklike chipbtn" data-take="${x.champ}" data-role="" title="${esc(x.player)} · ${x.g} g · ${pct(x.wr)}">${champImg(x.champ, "ic sm")}${esc(cname(x.champ))}</button>`).join(" ")}</p>` : ""}
        <div class="tbl-wrap"><table class="dalts"><tr><th>Champion</th>${pick ? `<th>Rôle</th><th>Niveau</th><th title="le vis-à-vis le plus fréquent dans les suites jouées">Face à</th>` : ""}${mine ? "" : `<th class="n" title="parmi les options étudiées">Probable</th>`}<th class="n">Notre WR</th><th>Écart</th><th></th></tr>${rows}</table></div>
        ${sty ? `<div class="dd-style"><span class="muted small">Style de ${esc(cname(s.champ))} (0–5)${styleOver()[s.champ] ? " · modifié" : ""} :</span>
          ${STYLE_FR.map((n, k) => `<label>${n} <input type="number" min="0" max="5" step="0.5" value="${sty[k]}" data-sty="${k}"></label>`).join("")}
          ${styleOver()[s.champ] ? `<button class="linklike" id="dd-sty-reset">par défaut</button>` : ""}</div>` : ""}`;

      if ($("dd-swap")) $("dd-swap").onclick = () => setRole(s, swap.main);
      if ($("dd-role")) $("dd-role").onchange = (e) => setRole(s, +e.target.value);
      if ($("dd-free")) $("dd-free").onclick = () => change(() => { delete st.locks[s.i]; });
      el.querySelectorAll("[data-take]").forEach((x) => (x.onclick = () => {
        const why = blocked(+x.dataset.take);
        if (why) { say(`${cname(+x.dataset.take)} : ${why}.`); return; }
        play(s.i, +x.dataset.take, x.dataset.role === "" ? null : +x.dataset.role);
      }));
      el.querySelectorAll("[data-sty]").forEach((x) => (x.onchange = () => {
        const o = styleOver();
        const v = styleOf(s.champ).slice();
        v[+x.dataset.sty] = Math.max(0, Math.min(5, Math.round(2 * (+x.value || 0)) / 2));
        o[s.champ] = v; store.set("draftStyles", o); run();
      }));
      if ($("dd-sty-reset")) $("dd-sty-reset").onclick = () => { const o = styleOver(); delete o[s.champ]; store.set("draftStyles", o); run(); };
    }

    // our win rate by game length: one line against the 50 % mark, numbers below
    const CW = window.innerWidth < 700 ? 340 : 640, CH = 200, CL = 40, CR = 12, CT = 12, CB = 26;
    function curveScale(b) {
      const v = b.curve.map((c) => ({ t: c.t, p: ourP(c.v) }));
      const half = Math.max(0.1, Math.ceil(Math.max(...v.map((c) => Math.abs(c.p - 0.5))) * 20 + 0.2) / 20);
      const x = (t) => CL + ((t - v[0].t) / (v[v.length - 1].t - v[0].t)) * (CW - CL - CR), y = (q) => CT + ((0.5 + half - q) / (2 * half)) * (CH - CT - CB);
      return { v, half, x, y };
    }
    function curveHtml(b, p) {
      const { v, half, x, y } = curveScale(b), first = v[0].p, last = v[v.length - 1].p;
      let cross = null;
      for (let i = 1; i < v.length; i++) if ((v[i - 1].p - 0.5) * (v[i].p - 0.5) < 0) cross = v[i - 1].t + (v[i].t - v[i - 1].t) * (0.5 - v[i - 1].p) / (v[i].p - v[i - 1].p);
      const gap = Math.abs(last - first), ticks = v.filter((c, i) => i % 2 === 0);
      const text = gap < 0.04 ? "Notre avantage ne dépend presque pas de la durée de la game."
        : cross != null ? (last > first ? `Ils sont devant au début ; nous à partir de <b>${Math.round(cross)}${NB}min</b> : tenir et jouer la game longue.` : `Nous sommes devant jusqu'à <b>${Math.round(cross)}${NB}min</b>, eux ensuite : il faut finir avant.`)
        : last > first ? `${last > 0.5 ? "Devant tout du long, et de plus en plus" : "Derrière tout du long, mais de moins en moins"} : la game longue nous arrange.` : `${last > 0.5 ? "Devant tout du long, mais de moins en moins" : "Derrière tout du long, et de plus en plus"} : la game courte nous arrange.`;
      const grid = [0.5 + half, 0.5 + half / 2, 0.5, 0.5 - half / 2, 0.5 - half];
      return `<div class="sub"><h3>Selon la durée de la game</h3><span class="muted">notre win rate si la game finit vers cette minute</span></div>
        <p class="dcurve-say">${text}</p>
        <div class="dcurve" id="d-curve"><svg viewBox="0 0 ${CW} ${CH}" role="img" aria-label="Notre win rate selon la durée : ${ticks.map((c) => `${c.t} min ${pct(c.p)}`).join(", ")}">
          ${grid.map((q) => `<line x1="${CL}" x2="${CW - CR}" y1="${y(q)}" y2="${y(q)}" class="${q === 0.5 ? "mid" : "g"}"/><text x="${CL - 6}" y="${y(q) + 4}" text-anchor="end">${pct(q)}</text>`).join("")}
          ${ticks.filter((c, i) => CW > 400 || i % 2 === 0).map((c) => `<text x="${x(c.t)}" y="${CH - 6}" text-anchor="${c === v[0] ? "start" : c === v[v.length - 1] ? "end" : "middle"}">${c.t}${NB}min</text>`).join("")}
          <polyline points="${v.map((c) => `${x(c.t)},${y(c.p)}`).join(" ")}" class="line s${ours}"/>
          <g class="cur" hidden><line y1="${CT}" y2="${CH - CB}" class="hair"/><circle r="4.5" class="dot s${ours}"/></g></svg><div class="dcurve-tip" hidden></div></div>
        <table class="dcurve-t"><tr><th>Fin vers</th>${ticks.map((c) => `<th class="n">${c.t}${NB}min</th>`).join("")}</tr><tr><td>Notre WR</td>${ticks.map((c) => `<td class="n">${pct(c.p)}</td>`).join("")}</tr></table>
        <p class="caption">Appris sur des games ranked. En équipe, l'effet va dans le même sens mais est environ deux fois plus faible (mesuré sur 41${NB}000 games pro).</p>`;
    }
    function hookCurve(b) {
      const box = $("d-curve");
      if (!box) return;
      const { v, x, y } = curveScale(b), svg = box.querySelector("svg"), g = box.querySelector(".cur"), tip = box.querySelector(".dcurve-tip");
      svg.onpointermove = (e) => {
        const r = svg.getBoundingClientRect(), u = ((e.clientX - r.left) / r.width) * CW;
        const c = v.reduce((m, q) => (Math.abs(x(q.t) - u) < Math.abs(x(m.t) - u) ? q : m));
        g.removeAttribute("hidden"); tip.hidden = false;
        g.querySelector("line").setAttribute("x1", x(c.t)); g.querySelector("line").setAttribute("x2", x(c.t));
        g.querySelector("circle").setAttribute("cx", x(c.t)); g.querySelector("circle").setAttribute("cy", y(c.p));
        tip.innerHTML = `<b>${pct(c.p)}</b> si la game finit vers ${c.t}${NB}min`;
        tip.style.left = `${Math.min(82, Math.max(18, (x(c.t) / CW) * 100))}%`; tip.style.top = `${(y(c.p) / CH) * 100}%`;
      };
      svg.onpointerleave = () => { g.setAttribute("hidden", ""); tip.hidden = true; };
    }

    function paintAnalysis(b, p) {
      const T = b.totals, mine = b.team[ours], other = b.team[theirs];
      const beats = (x, y) => (x === 1 && y === 0) || (x === 2 && y === 1) || (x === 0 && y === 2);
      const lean = (t) => (t.tempo > 1.2 * E.TEMPO ? "late" : t.tempo < -1.2 * E.TEMPO ? "early" : "régulière");
      const verdict = mine.main === other.main ? `Même style des deux côtés (${STYLE_FR[mine.main]}).`
        : beats(mine.main, other.main) ? `Notre ${STYLE_FR[mine.main]} bat leur ${STYLE_FR[other.main]}.` : `Leur ${STYLE_FR[other.main]} bat notre ${STYLE_FR[mine.main]}.`;
      const bars = (t, cls) => STYLE_FR.map((n, k) => `<div class="sbar"><span>${n}</span><i class="${cls}" style="width:${Math.round(t.raw[k] * 100)}%"></i><em>${num(t.raw[k] * 5, 1)}</em></div>`).join("");
      // the first and last tenth of 5,948 real games
      const front = (t) => (t.tank < 8400 ? "peu de frontline" : t.tank > 9800 ? "grosse frontline" : "frontline correcte");
      const shape = (t) => `Dégâts ${pct(1 - t.ap)} AD / ${pct(t.ap)} AP${t.ap < 0.2 || t.ap > 0.8 ? ` <span class="bad">(presque un seul type)</span>` : ""} · ${front(t)}`;
      const syn = (side) => b.syn[side].filter((x) => x.value != null).map((x) => `<li>${champImg(x.a, "ic sm")}${esc(cname(x.a))} + ${champImg(x.b, "ic sm")}${esc(cname(x.b))} <span class="${x.value > 0.03 ? "good" : x.value < -0.03 ? "bad" : "sec"}">${pts(x.value)}</span></li>`).join("");
      const foes = (side) => b.counters[side].map((x) => { const [c, v] = side ? [x.b, x.a] : [x.a, x.b]; return `<li>${champImg(c, "ic sm")}${esc(cname(c))} contre ${champImg(v, "ic sm")}${esc(cname(v))} <span class="${side === ours ? "good" : "bad"}">${pts(sg * x.value)}</span></li>`; }).join("") || `<li class="muted">Rien de marquant.</li>`;
      const part = (l, v) => `<tr><td>${l}</td><td class="n"><b class="${sg * v > 0.01 ? "good" : sg * v < -0.01 ? "bad" : ""}">${pts(sg * v)}</b></td></tr>`;
      const full = result.picks[0].concat(result.picks[1]).every((c) => c >= 0);
      $("d-analysis").innerHTML = `
        <div class="sub"><h3>Pourquoi ${pct(p)}</h3><span class="muted">contribution de chaque critère à notre win rate (points autour de 50${NB}%)</span></div>
        <div class="dgrid">
          <table class="dparts">${part("Matchups de lane", T.lane)}${part("Niveau des joueurs", T.comfort)}${part("Synergies (duos u.gg)", T.syn)}${part("Contres hors lane et autres duos", T.team)}
            <tr class="tot"><td>Total</td><td class="n"><b>${pct(p)}</b></td></tr></table>
          <div class="dstyles">
            <div><div class="kicker">${esc(teamName(ours))} · ${STYLE_FR[mine.main]}${st.target != null ? ` (visé : ${STYLE_FR[st.target]})` : ""}</div>${bars(mine, "us")}<p class="caption">${full ? `${shape(mine)} · compo ${lean(mine)}` : ""}</p></div>
            <div><div class="kicker">${esc(teamName(theirs))} · ${STYLE_FR[other.main]}</div>${bars(other, "them")}<p class="caption">${full ? `${shape(other)} · compo ${lean(other)}` : ""}</p></div>
            <p class="caption">${verdict} Le style d'une équipe est celui où elle dépasse le plus une équipe moyenne. Sur 2 millions de games, un style qui contre l'autre vaut environ 1${NB}point ; il est déjà compté dans les contres hors lane.</p>
          </div>
        </div>
        ${full ? curveHtml(b, p) : ""}
        <div class="dgrid">
          <div><div class="sub"><h3>Nos contres hors lane</h3></div><ul class="dsyn">${foes(ours)}</ul></div>
          <div><div class="sub"><h3>Leurs contres hors lane</h3></div><ul class="dsyn">${foes(theirs)}</ul></div>
        </div>
        <div class="dgrid">
          <div><div class="sub"><h3>Nos duos</h3></div><ul class="dsyn">${syn(ours) || `<li class="muted">–</li>`}</ul></div>
          <div><div class="sub"><h3>Leurs duos</h3></div><ul class="dsyn">${syn(theirs) || `<li class="muted">–</li>`}</ul></div>
        </div>
        <p class="caption">Duos u.gg : top–jungle, mid–jungle, jungle–support, ADC–support, comparés à ce que les deux champions font chacun de leur côté. Niveau des joueurs : games sur le champion au rôle (main + smurfs), sinon dans un autre rôle ou maîtrise ; un champion jamais joué coûte environ 7${NB}points par rapport à un champion bien maîtrisé.</p>`;
      hookCurve(b);
    }

    // ---------- settings ----------
    $("d-us").onchange = (e) => { st.us = e.target.value || null; save(); renderDraft(file); };
    root.querySelectorAll("[data-side]").forEach((b) => (b.onclick = () => { st.side = +b.dataset.side; save(); renderDraft(file); }));
    $("d-target").onchange = (e) => { st.target = e.target.value === "" ? null : +e.target.value; save(); run(); };
    $("d-tempo").onchange = (e) => { st.tempo = e.target.value || null; save(); run(); };
    $("d-tier").onchange = (e) => { st.tier = e.target.value; save(); renderDraft(file); };
    $("d-real").onchange = (e) => { st.realPools = e.target.checked; save(); run(); };
    $("d-reset").onclick = () => change(() => { st.locks = {}; st.sel = 0; });
    $("d-undo").onclick = undo;
    document.onkeydown = (e) => {
      if (!root.isConnected) { document.onkeydown = null; return; }
      const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.value !== "" && e.target.type !== "range" && e.target.type !== "checkbox";
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && !typing) { e.preventDefault(); undo(); }
    };
    function addFearless(ids) {
      change(() => {
        ids.forEach((c) => { if (c != null && c >= 0 && !st.fearless.includes(c)) st.fearless.push(c); });
        Object.keys(st.locks).forEach((j) => { if (st.fearless.includes(st.locks[j].champ)) delete st.locks[j]; });
      });
    }
    $("d-fl-pick").onclick = () => { fearlessMode = !fearlessMode; say(""); paintGrid(); if (fearlessMode) query.focus(); };
    $("d-fl-game").onclick = () => {
      if (!result) return;
      change(() => {
        [...result.picks[0], ...result.picks[1]].forEach((c) => { if (c >= 0 && !st.fearless.includes(c)) st.fearless.push(c); });
        st.locks = {}; st.sel = 0;
      });
    };
    $("d-fl-clear").onclick = () => change(() => { st.fearless = []; });
    root.querySelectorAll("[data-w]").forEach((r) => (r.oninput = () => {
      st.weights[r.dataset.w] = +r.value;
      $(`w-${r.dataset.w}`).textContent = "×" + num(+r.value);
      save(); runSoon();
    }));
    run();
  }

  route();
})();
