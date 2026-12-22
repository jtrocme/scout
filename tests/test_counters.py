"""u.gg draft table: failures must be survivable and visible. No network.
Run: python -m unittest discover tests"""
import json
import sys
import tempfile
import time
import types
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from scoutlib import counters  # noqa: E402

CHAMPS = [str(i) for i in range(1, 41)]
PATCHES = {"16_10": {"matchups": "1.5", "champion_duos": "1.5"}, "16_9": {"matchups": "1.5", "champion_duos": "1.5"}}


def rows(kind, *_):
    tid, rid = next(iter(counters.TIERS.values())), next(iter(counters.ROLE_ID.values()))
    # matchups count the opponent's wins, duos the team's own
    return {tid: {str(rid): [[2, 40000, 100000]]}} if kind == "matchups" else {tid: {str(rid): [[2, 55000, 100000]]}}


class DraftTable(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        champs = {c: {"id": int(c), "key": c, "name": c} for c in CHAMPS}
        for p in (mock.patch.object(counters, "_DIR", Path(self.tmp.name)),
                  mock.patch.object(counters, "_patches", lambda kind: [(p, PATCHES[p][kind]) for p in PATCHES]),
                  mock.patch.object(counters, "get_static", lambda: types.SimpleNamespace(champs=champs))):
            p.start()
            self.addCleanup(p.stop)
        counters.BUILD.update(running=False, done=0, total=0, error=None, failed_at=0.0)

    def build(self, load, **kw):
        """Ask until the build settles; returns (table, times load was called)."""
        calls = []

        def counted(*a):
            calls.append(a)
            return load(*a)

        with mock.patch.object(counters, "_load", counted):
            table = counters.matrix(**kw)
            end = time.time() + 10
            while counters.BUILD["running"]:
                self.assertLess(time.time(), end, "build never ends")
                time.sleep(0.01)
            table = counters.matrix() or table
            for _ in range(5):  # polling must not start it all over
                counters.matrix()
            while counters.BUILD["running"]:
                time.sleep(0.01)
        return table, len(calls)

    def test_builds_a_table_with_the_champions_own_wins(self):
        table, _ = self.build(rows, tier=next(iter(counters.TIERS)))
        table = json.loads(next(Path(self.tmp.name).glob(f"matrix/*_{next(iter(counters.TIERS))}.json")).read_text(encoding="utf-8"))
        role = next(iter(counters.ROLE_ID))
        wins, games, vs = table["roles"][role]["champs"]["1"]
        self.assertAlmostEqual(wins / games, 0.6)
        self.assertAlmostEqual(vs["2"][0] / vs["2"][1], 0.6)
        self.assertEqual(table["missing"], 0)

    def test_ugg_down_shows_the_error_and_stops_asking(self):
        def down(*_):
            raise OSError("no network")
        table, calls = self.build(down)
        self.assertIsNone(table)
        self.assertIn("indisponibles", counters.BUILD["error"])
        self.assertLess(calls, 40)

    def test_retry_builds_again_after_a_failure(self):
        self.build(mock.Mock(side_effect=OSError("down")))
        table, _ = self.build(rows, retry=True)
        self.assertIsNotNone(table)
        self.assertIsNone(counters.BUILD["error"])

    def test_one_missing_file_keeps_the_rest(self):
        def flaky(kind, c, patch, *rest):
            if (kind, c, patch) == ("matchups", 7, "16_9"):
                raise OSError("404")
            return rows(kind)
        table, _ = self.build(flaky)
        self.assertEqual(table["missing"], 1)

    def test_newest_old_table_is_used_meanwhile(self):
        d = Path(self.tmp.name) / "matrix"
        d.mkdir(parents=True)
        for name in ("16_8+16_7", "16_9+16_8", "15_24+15_23", "16_7+16_6"):
            (d / f"{name}_emerald_plus.json").write_text(json.dumps({"patches": [name]}), encoding="utf-8")
        table, _ = self.build(mock.Mock(side_effect=OSError("down")))
        self.assertEqual(table["patches"], ["16_9+16_8"])
        self.assertLess(counters._patch_key("16_9"), counters._patch_key("16_10"))


if __name__ == "__main__":
    unittest.main()
