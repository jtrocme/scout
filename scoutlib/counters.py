"""Champion matchups and duos from u.gg's public stats files, for the draft.

u.gg publishes, per champion and patch:
- `matchups`: every lane opponent (wins, games, gold lead at 15), from the
  OPPONENT's side;
- `champion_duos`: the usual duo partner (top/mid -> jungler, jungler ->
  support, ADC <-> support), wins from the champion's own team.

`matrix(tier)` reads both for every champion, merges the last two patches so a
fresh patch still has enough games, and keeps one compact table per elo on
disk. Nothing here touches the Riot API or the rate limiter.
"""
from __future__ import annotations

import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import requests

from .riot import CACHE
from .static import get_static

VERSIONS = "https://static.bigbrain.gg/assets/lol/riot_patch_update/prod/ugg/ugg-api-versions.json"
FILES = "https://stats2.u.gg/lol/1.5/{kind}/{patch}/ranked_solo_5x5/{champ}/{ver}.json"
UA = {"User-Agent": "Mozilla/5.0 (scout-lol)"}

WORLD = "12"
TIERS = {  # our name -> u.gg id
    "emerald_plus": "17", "platinum_plus": "10", "diamond_plus": "11",
    "master_plus": "14", "all": "8",
}
ROLE_ID = {"JUNGLE": "1", "UTILITY": "2", "BOTTOM": "3", "TOP": "4", "MIDDLE": "5"}
ROLE_OF = {v: k for k, v in ROLE_ID.items()}
FRESH = 24 * 3600  # re-read the newest patch after this long

MIN_MATCHUP = 8    # games for a matchup to be kept
MIN_CHAMP = 50     # games for a champion to count in a role
MIN_DUO = 15       # games for a duo to be kept

_DIR = CACHE / "ugg"
_lock = threading.Lock()
_versions: dict = {"t": 0, "data": None}
BUILD: dict = {"running": False, "done": 0, "total": 0, "error": None}


def _patches(kind: str) -> list[tuple[str, str]]:
    """The two most recent patches that have `kind`, as (patch, file version), newest first."""
    with _lock:
        if not _versions["data"] or time.time() - _versions["t"] > 6 * 3600:
            fp = _DIR / "versions.json"
            try:
                r = requests.get(VERSIONS, timeout=15, headers=UA)
                r.raise_for_status()
                _versions["data"] = r.json()
                _DIR.mkdir(parents=True, exist_ok=True)
                fp.write_text(json.dumps(_versions["data"]), encoding="utf-8")
            except Exception:
                if not fp.exists():
                    raise RuntimeError("u.gg injoignable : impossible de lire la liste des patchs.")
                _versions["data"] = json.loads(fp.read_text(encoding="utf-8"))
            _versions["t"] = time.time()
        data = _versions["data"]
    key = lambda p: [int(x) for x in p.split("_") if x.isdigit()]
    patches = sorted((p for p in data if data[p].get(kind)), key=key, reverse=True)
    return [(p, data[p][kind]) for p in patches[:2]]


def _load(kind: str, champ: int, patch: str, ver: str, newest: bool) -> dict | None:
    """{tier id: {role id: [[other champ, wins, games], ...]}} for the world, or None.

    For matchups the wins are the opponent's, for duos they are the team's."""
    sub = "" if kind == "matchups" else "duos/"  # matchups keep their old cache path
    fp = _DIR / patch / f"{sub}{champ}.json"
    if fp.exists() and (not newest or time.time() - fp.stat().st_mtime < FRESH):
        return json.loads(fp.read_text(encoding="utf-8"))
    try:
        r = requests.get(FILES.format(kind=kind, patch=patch, champ=champ, ver=ver), timeout=30, headers=UA)
        if r.status_code in (403, 404):
            return None
        r.raise_for_status()
        world = r.json().get(WORLD, {})
    except Exception:
        if fp.exists():  # stale beats nothing
            return json.loads(fp.read_text(encoding="utf-8"))
        raise
    keep = set(TIERS.values())
    out = {t: {role: [x[:3] for x in v[0]] for role, v in roles.items()}
           for t, roles in world.items() if t in keep}
    fp.parent.mkdir(parents=True, exist_ok=True)
    fp.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    return out


def _matrix_path(tier: str, patches: list[str]):
    return _DIR / "matrix" / f"{'+'.join(patches)}_{tier}.json"


def matrix(tier: str = "emerald_plus") -> dict | None:
    """The draft table for one elo, or None while it is being built (see BUILD).

    {"patches": [...], "tier": tier,
     "roles": {ROLE: {"games": n, "champs": {id: [wins, games, {opp: [wins, games]}]}}},
     "duos":  {ROLE: {id: {partner: [wins, games]}}}}   # partner role: see ROLE_PAIR in the UI
    Wins are always the champion's own."""
    tier = tier if tier in TIERS else "emerald_plus"
    names = [p for p, _ in _patches("matchups")]
    fp = _matrix_path(tier, names)
    if fp.exists():
        if time.time() - fp.stat().st_mtime > FRESH:
            _start_build()  # serve the old table meanwhile
        return json.loads(fp.read_text(encoding="utf-8"))
    # an older table (previous patch) still beats waiting
    old = sorted((_DIR / "matrix").glob(f"*_{tier}.json")) if (_DIR / "matrix").exists() else []
    _start_build()
    return json.loads(old[-1].read_text(encoding="utf-8")) if old else None


def _start_build():
    with _lock:
        if BUILD["running"]:
            return
        BUILD.update(running=True, done=0, total=0, error=None)
    threading.Thread(target=_build, daemon=True).start()


def _build():
    try:
        champs = sorted(int(c) for c in get_static().champs)
        jobs = [(kind, c, p, v, i == 0) for kind in ("matchups", "champion_duos")
                for i, (p, v) in enumerate(_patches(kind)) for c in champs]
        BUILD["total"] = len(jobs)
        files: dict = {}

        def one(job):
            kind, c, p, v, newest = job
            try:
                files[job] = _load(kind, c, p, v, newest)
            finally:
                BUILD["done"] += 1

        with ThreadPoolExecutor(8) as ex:
            list(ex.map(one, jobs))

        patches = [p for p, _ in _patches("matchups")]
        for tier, tid in TIERS.items():
            roles: dict = {r: {"games": 0, "champs": {}} for r in ROLE_ID}
            duos: dict = {r: {} for r in ROLE_ID}
            for (kind, c, p, v, newest), data in files.items():
                for rid, rows in ((data or {}).get(tid) or {}).items():
                    role = ROLE_OF.get(rid)
                    if not role:
                        continue
                    if kind == "matchups":
                        e = roles[role]["champs"].setdefault(c, [0, 0, {}])
                        for opp, opp_wins, games, *_ in rows:  # older cache files also hold gold
                            e[0] += games - opp_wins  # the file counts the opponent's wins
                            e[1] += games
                            m = e[2].setdefault(opp, [0, 0])
                            m[0] += games - opp_wins
                            m[1] += games
                    else:
                        d = duos[role].setdefault(c, {})
                        for mate, wins, games, *_ in rows:
                            m = d.setdefault(mate, [0, 0])
                            m[0] += wins
                            m[1] += games
            for role, r in roles.items():
                r["champs"] = {c: [w, g, {o: m for o, m in vs.items() if m[1] >= MIN_MATCHUP}]
                               for c, (w, g, vs) in r["champs"].items() if g >= MIN_CHAMP}
                r["games"] = sum(e[1] for e in r["champs"].values())
            for role, d in duos.items():
                duos[role] = {c: {m: x for m, x in ms.items() if x[1] >= MIN_DUO} for c, ms in d.items()}
            out = {"patches": [p.replace("_", ".") for p in patches], "tier": tier, "roles": roles, "duos": duos}
            fp = _matrix_path(tier, patches)
            fp.parent.mkdir(parents=True, exist_ok=True)
            fp.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    except Exception as e:  # shown to the user
        BUILD["error"] = f"Données u.gg indisponibles : {e}"
    finally:
        BUILD["running"] = False
