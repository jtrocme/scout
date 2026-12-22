"""Learn from public ranked games what u.gg does not give, for the draft simulator:

- scaling: how much better (or worse) a champion does in a role when the game is longer;
- counters: how each champion does against every enemy OUTSIDE its lane;
- allies: how each pair of champions does together, outside the four u.gg duos.

    python tools/ratings.py                    # check on later games, then write scoutlib/ratings.json
    python tools/ratings.py --styles           # also nudge scoutlib/styles.json (at most 1 point per run)
    python tools/ratings.py --data some/folder # where the games are kept (default: cache/ranked, ~250 MB)

Games: huggingface.co/datasets/rubiogarciaf/DSCI6523_LeagueofLegends (2.2 M ranked games,
May-July 2026, licence "educational use only"). Only champions, roles, length and result
are read, never the players' ids. Needs numpy, scipy and pyarrow. About 5 minutes, plus
the download the first time.

Everything is learnt on the first 62 % of the days and checked on the others.
"""
import argparse
import io
import json
import os
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import requests
import scipy.sparse as sp
from scipy.optimize import minimize

ROOT = Path(__file__).resolve().parent.parent
DATASET = "rubiogarciaf/DSCI6523_LeagueofLegends"
HUB = "https://huggingface.co"
ROLES = ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"]
UGG_DUOS = {(0, 1), (1, 2), (1, 4), (3, 4)}  # already counted from u.gg
MEAN, SD = 30.6, 6.9  # game length, minutes
CHUNK = 220_000


# ------------------------------------------------------------------ games
class Remote(io.RawIOBase):
    """A file on the web read by pieces: only the columns we want are downloaded."""

    def __init__(self, url, size):
        self.url, self.size, self.pos, self.http = url, size, 0, requests.Session()

    def seekable(self): return True
    def readable(self): return True
    def tell(self): return self.pos

    def seek(self, offset, whence=0):
        self.pos = offset + (0, self.pos, self.size)[whence]
        return self.pos

    def read(self, n=-1):
        n = self.size - self.pos if n < 0 else min(n, self.size - self.pos)
        if n <= 0:
            return b""
        for _ in range(4):
            r = self.http.get(self.url, headers={"Range": f"bytes={self.pos}-{self.pos + n - 1}"}, timeout=40)
            if r.status_code == 206 and len(r.content) == n:
                self.pos += n
                return r.content
        raise OSError(f"{self.url}: {r.status_code}")

    def readinto(self, b):
        d = self.read(len(b))
        b[:len(d)] = d
        return len(d)


def columns():
    return ["gameId", "gameDuration", "bwin"] + [f"{s}{r}_{x}" for s in "br" for r in range(1, 6) for x in ("teamPosition", "championId")]


def download(folder: Path):
    folder.mkdir(parents=True, exist_ok=True)
    tree = requests.get(f"{HUB}/api/datasets/{DATASET}/tree/main", params={"recursive": "true"}, timeout=30).json()

    def one(f):
        out = folder / f["path"]
        if out.exists():
            return
        src = pq.ParquetFile(pa.PythonFile(Remote(f"{HUB}/datasets/{DATASET}/resolve/main/{f['path']}", f["size"]), "r"))
        tmp = out.with_name(out.name + ".tmp")
        pq.write_table(src.read(columns=columns()), tmp)
        os.replace(tmp, out)

    files = [f for f in tree if re.fullmatch(r"\d\d-\d\d-\d{4}\.parquet", f["path"])]
    with ThreadPoolExecutor(6) as ex:
        list(ex.map(one, files))


def load(folder: Path, index: dict):
    """(champions [game, side, role], blue won, length, day), one row per game."""
    lut = np.full(5000, -1, np.int16)
    for cid, i in index.items():
        lut[cid] = i
    ids, C, y, D, day = [], [], [], [], []
    for f in sorted(folder.glob("*.parquet"), key=lambda f: (f.name[6:10], f.name[:5])):
        t = pq.read_table(f, columns=columns())
        c = np.stack([np.stack([lut[np.clip(t[f"{s}{r}_championId"].to_numpy().astype(int), 0, 4999)] for r in range(1, 6)], 1) for s in "br"], 1)
        minutes = t["gameDuration"].to_numpy() / 60
        ok = (minutes >= 15) & (c >= 0).all((1, 2))
        for s in "br":
            for r, role in enumerate(ROLES, 1):
                ok &= pa.compute.equal(t[f"{s}{r}_teamPosition"], role).to_numpy(zero_copy_only=False).astype(bool) if hasattr(pa, "compute") else np.array(t[f"{s}{r}_teamPosition"].to_pylist()) == role
        ids.append(t["gameId"].to_numpy()[ok]); C.append(c[ok]); y.append(t["bwin"].to_numpy()[ok].astype(np.float32))
        D.append(minutes[ok].astype(np.float32)); day.append(np.full(ok.sum(), len(day), np.int16))
    _, u = np.unique(np.concatenate(ids), return_index=True)
    u.sort()
    return tuple(np.concatenate(x)[u] for x in (C, y, D, day))


# --------------------------------------------------------------- statistics
def expit(x): return 1 / (1 + np.exp(-x))


def logistic(X, y, ridge=0.0, steps=4):
    """Logistic regression: (coefficients, standard errors)."""
    ridge, b = np.broadcast_to(np.asarray(ridge, float), (X.shape[1],)), np.zeros(X.shape[1])
    for _ in range(steps):
        p = expit(X @ b)
        w = p * (1 - p)
        H = X.T @ (X.multiply(w[:, None]).tocsr() if sp.issparse(X) else X * w[:, None])
        H = (H.toarray() if sp.issparse(H) else H) + np.diag(ridge + 1e-9)
        b = b + np.linalg.solve(H, X.T @ (y - p) - ridge * b)
    return b, np.sqrt(np.diag(np.linalg.inv(H)))


def design(C, N, weight=None):
    """One column per champion and role: +1 for blue, -1 for red."""
    n = len(C)
    v = np.tile(np.r_[np.ones(5), -np.ones(5)], n)
    if weight is not None:
        v = v * np.repeat(weight, 10)
    return sp.csr_matrix((v, (np.repeat(np.arange(n), 10), (C.astype(int) + np.arange(5) * N).ravel())), shape=(n, 5 * N))


def sample(mask, n, seed=0):
    i = np.where(mask)[0]
    return i if len(i) <= n else np.sort(np.random.default_rng(seed).choice(i, n, replace=False))


def chunks(n): return [slice(i, i + CHUNK) for i in range(0, n, CHUNK)]


class Styles:
    """Every champion gets a point in a plane; how far one team's point is turned from the
    other's is worth win rate. That is what a "A beats B beats C beats A" triangle is.
    Lane opponents are left out: lane matchups are counted elsewhere."""
    PLANE = np.array([[1, -1, 0], [1, 1, -2]]) / np.array([[2 ** .5], [6 ** .5]])
    TO_PLANE = PLANE.T * np.array([1.0, -1.0]) * 0.04  # rating points -> plane

    def __init__(self, C, y, offset, N):
        self.C, self.y, self.offset, self.N = C, y, offset, N
        self.share = np.array([np.bincount(C[:, :, r].ravel(), minlength=N) for r in range(5)], float)
        self.share /= self.share.sum(1)[:, None]

    def loss(self, V):
        T = (V[None] - (self.share @ V)[:, None, :]).astype(np.float32)
        total, G = 0.0, np.zeros((5, self.N, 2))
        for h in chunks(len(self.y)):
            c = self.C[h]
            a, b = [T[r][c[:, 0, r]] for r in range(5)], [T[r][c[:, 1, r]] for r in range(5)]
            A, B = sum(a), sum(b)
            cross = lambda u, v: u[:, 0] * v[:, 1] - u[:, 1] * v[:, 0]
            p = expit(self.offset[h] + cross(A, B) - sum(cross(u, v) for u, v in zip(a, b)))
            total -= np.log(np.where(self.y[h] == 1, p, 1 - p) + 1e-12).sum()
            e = p - self.y[h]
            for r in range(5):
                u, w, n = B - b[r], A - a[r], self.N
                G[r, :, 0] += np.bincount(c[:, 0, r], e * u[:, 1], n) - np.bincount(c[:, 1, r], e * w[:, 1], n)
                G[r, :, 1] += np.bincount(c[:, 1, r], e * w[:, 0], n) - np.bincount(c[:, 0, r], e * u[:, 0], n)
        return total, (G - self.share[:, :, None] * G.sum(1)[:, None, :]).sum(0)

    def learn(self, start, ridge):
        def f(x):
            d = x.reshape(self.N, 2) - start
            v, g = self.loss(x.reshape(self.N, 2))
            return v + ridge * (d ** 2).sum(), (g + 2 * ridge * d).ravel()
        return minimize(f, start.ravel(), jac=True, method="L-BFGS-B", options={"maxiter": 35}).x.reshape(self.N, 2)


def enemy_sum(C, E): return sum(E[C[:, 0, r], C[:, 1, t]] for r in range(5) for t in range(5) if r != t)


def ally_sum(C, A):
    return sum(A[C[:, 0, r], C[:, 0, t]] - A[C[:, 1, r], C[:, 1, t]] for r in range(5) for t in range(r + 1, 5) if (r, t) not in UGG_DUOS)


def pairs(C, y, offset, V, N):
    """(counters, allies) in log-odds. A pair seen little stays close to what the two
    champions' styles predict (counters) or to zero (allies)."""
    base = np.outer(V[:, 0], V[:, 1]) - np.outer(V[:, 1], V[:, 0])
    foe, foe_n, ally, ally_n = (np.zeros(N * N) for _ in range(4))
    for h in chunks(len(y)):
        c = C[h].astype(np.int64)
        e_all = y[h] - expit(offset[h])
        e = y[h] - expit(offset[h] + enemy_sum(c, base))
        for r in range(5):
            for t in range(5):
                if r != t:
                    i = c[:, 0, r] * N + c[:, 1, t]
                    foe += np.bincount(i, e, N * N)
                    foe_n += np.bincount(i, None, N * N)
                if r < t and (r, t) not in UGG_DUOS:
                    for s, sign in ((0, 1), (1, -1)):
                        i = c[:, s, r] * N + c[:, s, t]
                        ally += np.bincount(i, sign * e_all, N * N)
                        ally_n += np.bincount(i, None, N * N)
    foe, foe_n, ally, ally_n = (x.reshape(N, N) for x in (foe, foe_n, ally, ally_n))
    return (base + (foe - foe.T) / (0.25 * (foe_n + foe_n.T) + 1600),
            0.9 * (ally + ally.T) / (0.25 * (ally_n + ally_n.T) + 2700))


def scaling(C, y, D, N):
    """Per role and champion, log-odds gained per SD (6.9 min) of extra game length."""
    z = (D - MEAN) / SD
    X = sp.hstack([sp.csr_matrix(np.column_stack([np.ones(len(y)), z])), design(C, N), design(C, N, z)]).tocsr()
    b, _ = logistic(X, y, np.r_[0, 0, np.full(5 * N, 100.0), np.full(5 * N, 200.0)], 3)
    return b[2 + 5 * N:].reshape(5, N)


def length_shape(offset, longer, D, y):
    """How the scaling gap really plays out: flat in short games, turning between 25 and
    33 min, flat again after 37. [[minute, multiple of the scaling gap]...]"""
    out = []
    for lo, hi in ((15, 19), (19, 23), (23, 25), (25, 27), (27, 29), (29, 31), (31, 33), (33, 35), (35, 38), (38, 46)):
        k = (D >= lo) & (D < hi)
        b, _ = logistic(np.column_stack([np.ones(k.sum()), offset[k], longer[k]]).astype(float), y[k], steps=5)
        out.append([round(float(D[k].mean()), 1), round(float(b[2]), 2)])
    return out


# --------------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--data", type=Path, default=ROOT / "cache" / "ranked")
    ap.add_argument("--styles", action="store_true", help="nudge styles.json too")
    a = ap.parse_args()
    if not list(a.data.glob("*.parquet")):
        print("Téléchargement des games…", flush=True)
        download(a.data)
    static = max((ROOT / "cache" / "static").glob("champion_*.json"), key=lambda f: f.stat().st_mtime)
    champs = sorted((int(c["key"]), k) for k, c in json.loads(static.read_text(encoding="utf-8"))["data"].items())
    names, N = [k for _, k in champs], len(champs)
    C, y, D, day = load(a.data, {cid: i for i, (cid, _) in enumerate(champs)})
    train = day < np.sort(day)[int(0.62 * len(day))]
    late = sample(~train, 600_000)
    print(f"{len(y)} games, {train.sum()} pour apprendre", flush=True)

    s = sample(train, 500_000)
    b, _ = logistic(sp.hstack([sp.csr_matrix(np.ones((len(s), 1))), design(C[s], N)]).tocsr(), y[s], np.r_[0, np.full(5 * N, 100.0)], 3)
    B = b[1:].reshape(5, N)
    offset = (b[0] + sum(B[r][C[:, 0, r]] - B[r][C[:, 1, r]] for r in range(5))).astype(np.float32)

    style_file = ROOT / "scoutlib" / "styles.json"
    text = style_file.read_text(encoding="utf-8")
    now = json.loads(text)["champs"]
    mine = np.array([now.get(k, [1, 1, 1]) for k in names], float)
    S = Styles(C[train], y[train], offset[train], N)
    start = (mine - mine.mean(0)) @ S.TO_PLANE
    V = S.learn(start, 60)
    share = S.share.mean(0)
    V -= share @ V
    print("Styles appris", flush=True)

    def check(name, cols, yy):
        X = np.column_stack([np.ones(len(yy))] + cols).astype(float)
        b, e = logistic(X, yy)
        k = len(cols)
        print(f"  {name:28s} échelle {b[k]:.2f} +/- {1.96 * e[k]:.2f}  ({25 * cols[-1].std() * b[k]:.1f} pts pour un écart typique)", flush=True)

    print("Vérification sur les games suivantes (échelle 1 = exactement comme appris) :")
    foe, ally = pairs(C[train], y[train], offset[train], V, N)
    slope = scaling(C[s], y[s], D[s], N)
    c = C[late].astype(int)
    longer = sum(slope[r][c[:, 0, r]] - slope[r][c[:, 1, r]] for r in range(5))
    check("contres hors lane", [offset[late], ally_sum(c, ally), enemy_sum(c, foe)], y[late])
    check("autres duos", [offset[late], enemy_sum(c, foe), ally_sum(c, ally)], y[late])
    check("early / late", [offset[late], longer, longer * (D[late] - MEAN) / SD], y[late])

    shape = length_shape(offset[late], longer, D[late], y[late])
    print("Effet selon la durée :", " ".join(f"{t:g}min {v:+.2f}" for t, v in shape), flush=True)

    foe, ally = pairs(C, y, offset, V, N)  # final values: every game
    s = sample(np.ones(len(y), bool), 900_000, 3)
    slope = scaling(C[s], y[s], D[s], N)
    seen = np.array([np.bincount(C[:, :, r].ravel(), minlength=N) for r in range(5)])
    upper = lambda M: [[int(round(1000 * M[i, j])) for j in range(i + 1, N)] for i in range(N - 1)]
    out = {
        "_doc": "Appris sur des games ranked publiques par tools/ratings.py, en log-odds x 1000. scaling : par role, "
                "gain quand la game dure 6,9 min de plus (null : trop peu de games). counters[i][j] : champion i contre "
                "champion i+1+j hors lane. shape : [minute, multiple de scaling]. allies : pareil, ensemble dans la meme equipe.",
        "games": len(y), "from": sorted(f.name for f in a.data.glob("*.parquet"))[0][:10], "to": sorted(f.name for f in a.data.glob("*.parquet"))[-1][:10],
        "mean": MEAN, "sd": SD, "shape": shape, "champs": names,
        "scaling": {k: [int(round(1000 * slope[r, i])) if seen[r, i] >= 500 else None for r in range(5)] for i, k in enumerate(names)},
        "counters": upper(foe), "allies": upper(ally),
    }
    dest = ROOT / "scoutlib" / "ratings.json"
    dest.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{dest.name} : {dest.stat().st_size // 1024} Ko")

    if a.styles:
        d = (S.learn(start, 300) - start) @ np.linalg.pinv(S.TO_PLANE)
        new = np.round(2 * np.clip(mine + np.clip(d - d.mean(1)[:, None], -1, 1), 0, 5)) / 2
        for k, v in zip(names, new):
            line = "[" + ", ".join(f"{x:g}" for x in v) + "]"
            text = re.sub(rf'("{re.escape(k)}": )\[[^\]]*\]', lambda m: m[1] + line, text)
        json.loads(text)
        style_file.write_text(text, encoding="utf-8")
        print(f"styles.json : {(new != mine).any(1).sum()} champions ajustés")


if __name__ == "__main__":
    main()
