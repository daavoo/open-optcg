#!/bin/sh
# adapter -> generalist -> adapter -> ... for N rounds (default 1).
#   sh ml/cycle/loop.sh --rounds 2
set -eu
cd "$(dirname "$0")/.."
HF_HUB_OFFLINE=1 PYTHONPATH="$PWD" exec .venv/bin/python -u -m sys1.cycle loop "$@"
