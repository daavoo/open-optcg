"""Each card's input text for building frozen card vectors (`card_vectors.py`).

The text lists a card's functional facts from `cards.json`, followed by its
printed effect and Trigger when `printed-text.json` is present.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"

DEFAULT_PACK = Path(os.environ.get("SYS1_TEXT_PACK") or DATA / "printed-text.json")


def load_card_table(path: Path) -> dict[str, dict]:
    return json.loads(path.read_text())


def load_printed_text(path: Path | None = DEFAULT_PACK) -> dict[str, dict]:
    """Printed effect/trigger text keyed by card number."""
    if path is None:
        return {}
    if not path.exists():
        raise FileNotFoundError(
            f"Printed text file not found at {path}. "
            "Provide ml/data/printed-text.json or set SYS1_TEXT_PACK."
        )
    return json.loads(path.read_text())["cards"]


def card_text(number: str, facts: dict, printed: dict[str, dict]) -> str:
    """One card's input text: functional facts, then its printed words if known."""
    life = facts["category"].lower() == "leader"
    parts = [
        facts["name"],
        facts["category"].lower(),
        f"{'life' if life else 'cost'} {facts['cost']}",
    ]
    if facts["power"]:
        parts.append(f"power {facts['power']}")
    if facts["counter"]:
        parts.append(f"counter {facts['counter']}")
    parts.append("/".join(facts["colors"]).lower())
    if facts["types"]:
        parts.append("/".join(facts["types"]))
    if facts.get("attribute"):
        parts.append(f"<{facts['attribute']}>")
    if facts["keywords"]:
        parts.append(", ".join(k.lower() for k in facts["keywords"]))
    text = " | ".join(parts)
    words = printed.get(number)
    if words:
        if words.get("effect"):
            text += f"\n{words['effect']}"
        if words.get("trigger"):
            text += f"\n[Trigger] {words['trigger']}"
    return text
