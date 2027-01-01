"""Unit tests for 2-stage meta-weighted variant selection and cycle integration."""

from __future__ import annotations

import json
import math
import tempfile
import unittest
from pathlib import Path

from sys1 import best_variants, cycle


def _make_game(base: str, build: str, opp: str, rep: int, order: str, build_won: bool) -> dict:
    if order == "p1":
        winner = "p1" if build_won else "p2"
    else:
        winner = "p2" if build_won else "p1"
    return {
        "spec": {"base": base, "build": build, "opponent": opp, "rep": rep, "order": order},
        "winner": winner,
        "truncated": False,
    }


class TestBestVariants(unittest.TestCase):
    def test_weighted_paired_difference_and_win_rate_stratified(self) -> None:
        # oppA has weight 0.9, oppB has weight 0.1.
        # On oppA, `a` wins both seats of both reps (+1.0). On oppB, `a` loses both (-1.0).
        a = {
            "oppA|0|p1": 1, "oppA|0|p2": 1, "oppA|1|p1": 1, "oppA|1|p2": 1,
            "oppB|0|p1": 0, "oppB|0|p2": 0, "oppB|1|p1": 0, "oppB|1|p2": 0,
        }
        b = {
            "oppA|0|p1": 0, "oppA|0|p2": 0, "oppA|1|p1": 0, "oppA|1|p2": 0,
            "oppB|0|p1": 1, "oppB|0|p2": 1, "oppB|1|p1": 1, "oppB|1|p2": 1,
        }
        weights = {"oppA": 0.9, "oppB": 0.1}

        u_diff, u_se, u_n = best_variants.weighted_paired_difference(a, b, None)
        self.assertAlmostEqual(u_diff, 0.0, places=9)
        self.assertEqual(u_se, 0.0)
        self.assertEqual(u_n, 4)

        w_diff, w_se, w_n = best_variants.weighted_paired_difference(a, b, weights)
        self.assertAlmostEqual(w_diff, 0.8, places=9)
        self.assertEqual(w_se, 0.0)
        self.assertEqual(w_n, 4)

        wr_a = best_variants.weighted_win_rate(a, weights)
        wr_b = best_variants.weighted_win_rate(b, weights)
        self.assertAlmostEqual(wr_a["win_rate"] - wr_b["win_rate"], w_diff, places=9)

    def test_weighted_paired_difference_unstratified_fallback(self) -> None:
        # 1 pair per opponent (Stage 1 screen with screen_games=2).
        a = {"oppA|0|p1": 1, "oppA|0|p2": 1, "oppB|0|p1": 0, "oppB|0|p2": 1}
        b = {"oppA|0|p1": 0, "oppA|0|p2": 0, "oppB|0|p1": 0, "oppB|0|p2": 1}
        weights = {"oppA": 0.75, "oppB": 0.25}
        diff, se, n = best_variants.weighted_paired_difference(a, b, weights)
        self.assertAlmostEqual(diff, 0.75, places=9)
        self.assertEqual(n, 2)
        self.assertTrue(math.isfinite(se) and se > 0.0)

    def test_summarise_promotion_threshold_and_shippable(self) -> None:
        base = "OP18-060#0"
        v_clear = "OP18-060#4"
        v_noisy = "OP18-060#8"
        games = []
        for rep in range(3):
            for opp in ("OP18-079#0", "ST38-001#0"):
                for order in ("p1", "p2"):
                    games.append(_make_game(base, base, opp, rep, order, False))
                    games.append(_make_game(base, v_clear, opp, rep, order, True))
                    won_noisy = (rep == 0 and order == "p1") or (rep == 2 and order == "p2")
                    games.append(_make_game(base, v_noisy, opp, rep, order, won_noisy))

        decks, truncated = best_variants.summarise(
            [base], {base: [v_clear, v_noisy]}, games, {base},
            opponent_weights={"OP18-079#0": 0.6, "ST38-001#0": 0.4},
            min_se=2.0,
        )
        self.assertEqual(truncated, 0)
        self.assertEqual(len(decks), 1)
        self.assertEqual(decks[0]["best"], v_clear)
        self.assertTrue(decks[0]["clear"])

        # Same games when base is not shippable must NOT promote.
        decks_unshipped, _ = best_variants.summarise(
            [base], {base: [v_clear, v_noisy]}, games, set(),
            opponent_weights={"OP18-079#0": 0.6, "ST38-001#0": 0.4},
            min_se=2.0,
        )
        self.assertFalse(decks_unshipped[0]["clear"])

    def test_summarise_holds_noisy_variant(self) -> None:
        base = "ST37-001#0"
        v_noisy = "ST37-001#3"
        games = [
            _make_game(base, base, "A#0", 0, "p1", True),
            _make_game(base, base, "A#0", 0, "p2", False),
            _make_game(base, base, "A#0", 1, "p1", False),
            _make_game(base, base, "A#0", 1, "p2", False),
            _make_game(base, v_noisy, "A#0", 0, "p1", True),
            _make_game(base, v_noisy, "A#0", 0, "p2", False),
            _make_game(base, v_noisy, "A#0", 1, "p1", True),
            _make_game(base, v_noisy, "A#0", 1, "p2", False),
        ]
        decks, _ = best_variants.summarise([base], {base: [v_noisy]}, games, {base}, min_se=2.0)
        self.assertEqual(decks[0]["best"], v_noisy)
        self.assertAlmostEqual(decks[0]["builds"][0]["diff"], 0.25, places=9)
        self.assertFalse(decks[0]["clear"])

    def test_select_finalists_and_apply_defaults_update(self) -> None:
        stage1_decks = [
            {
                "base": "OP18-060#0",
                "builds": [
                    {"build": "OP18-060#4", "shipped": False, "diff": 0.20},
                    {"build": "OP18-060#8", "shipped": False, "diff": 0.15},
                    {"build": "OP18-060#0", "shipped": True, "diff": 0.00},
                    {"build": "OP18-060#2", "shipped": False, "diff": -0.05},
                    {"build": "OP18-060#9", "shipped": False, "diff": -0.10},
                ],
            }
        ]
        self.assertEqual(
            best_variants.select_finalists(stage1_decks, 2),
            {"OP18-060#0": ["OP18-060#4", "OP18-060#8"]},
        )

        decks_confirm = [
            {"base": "OP18-060#0", "best": "OP18-060#4", "clear": True},
            {"base": "ST37-001#0", "best": "ST37-001#5", "clear": False},
        ]
        with tempfile.TemporaryDirectory() as tmp:
            defaults_path = Path(tmp) / "defaults.json"
            defaults_path.write_text(json.dumps({"ST37-001": 0, "OP18-060": 0}, indent=2) + "\n")

            # Partial runs never mutate defaults.json.
            self.assertEqual(best_variants.apply_defaults_update(defaults_path, decks_confirm, partial=True), {})
            self.assertEqual(json.loads(defaults_path.read_text()), {"ST37-001": 0, "OP18-060": 0})

            changed = best_variants.apply_defaults_update(defaults_path, decks_confirm, partial=False)
            self.assertEqual(changed, {"OP18-060": [0, 4]})
            self.assertEqual(json.loads(defaults_path.read_text()), {"OP18-060": 4, "ST37-001": 0})
            self.assertEqual(list(json.loads(defaults_path.read_text()).keys()), ["OP18-060", "ST37-001"])

    def test_cycle_recipes_include_valid_variants(self) -> None:
        cycle.check_recipes()
        self.assertIn("variants", cycle.RECIPES)
        self.assertGreater(cycle.VARIANTS["top"], 0)
        self.assertEqual(cycle.VARIANTS["screen-games"] % 2, 0)
        self.assertEqual(cycle.VARIANTS["games"] % 2, 0)


if __name__ == "__main__":
    unittest.main()
