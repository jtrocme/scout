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
import os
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
RETRY = 300        # after a failed build, wait this long before trying again on its own
MAX_MISSING = 0.05  # a table is still usable with up to 5 % of the files missing
GIVE_UP = 12       # u.gg is considered down after this many failures and no success

MIN_MATCHUP = 8    # games for a matchup to be kept
MIN_CHAMP = 50     # games for a champion to count in a role
MIN_DUO = 15       # games for a duo to be kept

_DIR = CACHE / "ugg"
_lock = threading.Lock()
_versions: dict = {"t": 0, "data": None}
BUILD: dict = {"running": False, "done": 0, "total": 0, "error": None, "failed_at": 0.0}


def _write(fp, data) -> None:
    """Write JSON in one go: a reader never sees half a file."""
    fp.parent.mkdir(parents=True, exist_ok=True)
    tmp = fp.with_name(f"{fp.name}.{threading.get_ident()}.tmp")
    tmp.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
    for attempt in range(5):
        try:
            os.replace(tmp, fp)
            return
        except PermissionError:  # Windows: someone is reading the old file
            if attempt == 4:
                tmp.unlink(missing_ok=True)
                raise
            time.sleep(0.1)


def _patch_key(name: str) -> list[int]:
    """"16_9" sorts before "16_10"."""
    return [int(x) for x in name.split("_") if x.isdigit()]


def _patches(kind: str) -> list[tuple[str, str]]:
    """The two most recent patches that have `kind`, as (patch, file version), newest first."""
    with _lock:
        if not _versions["data"] or time.time() - _versions["t"] > 6 * 3600:
            fp = _DIR / "versions.json"
            try:
                r = requests.get(VERSIONS, timeout=15, headers=UA)
                r.raise_for_status()
                _versions["data"] = r.json()
                _write(fp, _versions["data"])
            except Exception:
                if not fp.exists():
                    raise RuntimeError("u.gg injoignable : impossible de lire la liste des patchs.")
                _versions["data"] = json.loads(fp.read_text(encoding="utf-8"))
            _versions["t"] = time.time()
        data = _versions["data"]
    patches = sorted((p for p in data if data[p].get(kind)), key=_patch_key, reverse=True)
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
    _write(fp, out)
    return out


def _matrix_path(tier: str, patches: list[str]):
    return _DIR / "matrix" / f"{'+'.join(patches)}_{tier}.json"


def matrix(tier: str = "emerald_plus", retry: bool = False) -> dict | None:
    """The draft table for one elo, or None if there is none yet (see BUILD:
    being built, or failed). `retry` tries again now after a failure.

    {"patches": [...], "tier": tier, "missing": n files u.gg did not give,
     "roles": {ROLE: {"games": n, "champs": {id: [wins, games, {opp: [wins, games]}]}}},
     "duos":  {ROLE: {id: {partner: [wins, games]}}}}   # partner role: see PAIRS in draft.js
    Wins are always the champion's own."""
    tier = tier if tier in TIERS else "emerald_plus"
    names = [p for p, _ in _patches("matchups")]
    fp = _matrix_path(tier, names)
    if fp.exists():
        data = json.loads(fp.read_text(encoding="utf-8"))
        if data.get("missing") or time.time() - fp.stat().st_mtime > FRESH:
            _start_build(retry)  # serve this table meanwhile
        return data
    _start_build(retry)
    # a table from an older patch still beats waiting
    old = sorted((_DIR / "matrix").glob(f"*_{tier}.json"), key=lambda f: _patch_key(f.name.split("+")[0]))
    return json.loads(old[-1].read_text(encoding="utf-8")) if old else None


def _start_build(retry: bool = False):
    with _lock:
        if BUILD["running"]:
            return
        if not retry and time.time() - BUILD["failed_at"] < RETRY:
            return  # keep the error visible instead of hammering u.gg
        BUILD.update(running=True, done=0, total=0, error=None, failed_at=0.0)
    threading.Thread(target=_build, daemon=True).start()


def _fetch_all(jobs: list) -> tuple[dict, list]:
    """Read every file, twice if needed: ({job: data}, [jobs that failed])."""
    files: dict = {}

    def one(job):
        kind, c, p, v, newest = job
        if not files and len(failed) >= GIVE_UP:
            return  # u.gg is down, no point in trying hundreds of files
        try:
            files[job] = _load(kind, c, p, v, newest)
        except Exception as e:
            failed.append((job, e))
        with _lock:
            BUILD["done"] = len(files)

    failed: list = []
    with ThreadPoolExecutor(8) as ex:
        list(ex.map(one, jobs))
    if failed and files:
        again, failed = [j for j, _ in failed], []
        with ThreadPoolExecutor(4) as ex:
            list(ex.map(one, again))
    return files, failed


def _merge(files: dict, tid: str) -> tuple[dict, dict]:
    """Add up the patches of one elo: (roles, duos) as in matrix()."""
    roles: dict = {r: {"games": 0, "champs": {}} for r in ROLE_ID}
    duos: dict = {r: {} for r in ROLE_ID}
    for (kind, c, *_), data in files.items():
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
    for r in roles.values():
        r["champs"] = {c: [w, g, {o: m for o, m in vs.items() if m[1] >= MIN_MATCHUP}]
                       for c, (w, g, vs) in r["champs"].items() if g >= MIN_CHAMP}
        r["games"] = sum(e[1] for e in r["champs"].values())
    for role, d in duos.items():
        duos[role] = {c: {m: x for m, x in ms.items() if x[1] >= MIN_DUO} for c, ms in d.items()}
    return roles, duos


def _build():
    try:
        champs = sorted(int(c) for c in get_static().champs)
        patches = [p for p, _ in _patches("matchups")]
        jobs = [(kind, c, p, v, i == 0) for kind in ("matchups", "champion_duos")
                for i, (p, v) in enumerate(_patches(kind)) for c in champs]
        BUILD["total"] = len(jobs)
        files, failed = _fetch_all(jobs)
        missing = len(jobs) - len(files)
        if missing > MAX_MISSING * len(jobs):
            raise RuntimeError(f"{missing} fichiers sur {len(jobs)} n'ont pas pu être lus"
                               + (f" ({failed[-1][1]})" if failed else ""))
        for tier, tid in TIERS.items():
            roles, duos = _merge(files, tid)
            _write(_matrix_path(tier, patches), {
                "patches": [p.replace("_", ".") for p in patches], "tier": tier,
                "missing": missing, "roles": roles, "duos": duos})
        if missing:
            BUILD["failed_at"] = time.time()  # usable, but try again later for the rest
    except Exception as e:  # shown to the user
        BUILD.update(error=f"Données u.gg indisponibles : {e}", failed_at=time.time())
    finally:
        BUILD["running"] = False
