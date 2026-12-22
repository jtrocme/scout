"""Rebuild scoutlib/profiles.json from the games in cache/matches:
{champion: [share of magic damage (0 = all physical), damage taken + mitigated per minute]}.
Used by the draft simulator for team balance (AD/AP, frontline).

    python tools/profiles.py            # a champion keeps its old values under 30 games
"""
import collections
import gzip
import json
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "scoutlib" / "profiles.json"
MIN_GAMES = 30


def one(f):
    try:
        with gzip.open(f, "rt", encoding="utf-8") as h:
            i = json.load(h)
    except (OSError, ValueError):
        return []
    i = i.get("info", i)
    if i.get("mapId") != 11 or i.get("gameDuration", 0) < 900:
        return []
    m = i["gameDuration"] / 60
    return [(p["championId"], p.get("physicalDamageDealtToChampions", 0), p.get("magicDamageDealtToChampions", 0),
             (p.get("totalDamageTaken", 0) + p.get("damageSelfMitigated", 0)) / m) for p in i["participants"]]


def main():
    total = collections.defaultdict(lambda: [0, 0, 0, 0])
    games = 0
    with ProcessPoolExecutor(6) as ex:
        for r in ex.map(one, sorted((ROOT / "cache" / "matches").glob("*.json.gz")), chunksize=100):
            games += bool(r)
            for c, ad, ap, tank in r:
                x = total[c]
                x[0] += 1
                x[1] += ad
                x[2] += ap
                x[3] += tank
    static = max((ROOT / "cache" / "static").glob("champion_*.json"), key=lambda f: f.stat().st_mtime)
    names = {int(c["key"]): k for k, c in json.loads(static.read_text(encoding="utf-8"))["data"].items()}
    champs = json.loads(OUT.read_text(encoding="utf-8"))["champs"] if OUT.exists() else {}
    for c, (n, ad, ap, tank) in total.items():
        if c in names and n >= MIN_GAMES:
            champs[names[c]] = [round(ap / max(1, ad + ap), 2), round(tank / n)]
    lines = ",\n".join(f'    "{k}": [{v[0]:.2f}, {v[1]}]' for k, v in sorted(champs.items()))
    doc = (f"Mesuré sur {games} games du cache : [part de dégâts magiques (0 = tout physique, 1 = tout magique), "
           "dégâts encaissés + mitigés par minute]. Refaire : python tools/profiles.py")
    OUT.write_text(f'{{\n  "_doc": {json.dumps(doc, ensure_ascii=False)},\n  "champs": {{\n{lines}\n  }}\n}}\n', encoding="utf-8")
    print(f"{len(champs)} champions, {games} games")


if __name__ == "__main__":
    main()
