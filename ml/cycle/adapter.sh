#!/bin/sh
# One adapter per Leader over the current base, gated and exported.
#   sh ml/cycle/adapter.sh OP17-001 OP11-041
# With no Leader, every Leader that has a ranked deck and no adapter yet.
set -eu
cd "$(dirname "$0")/.."
HF_HUB_OFFLINE=1 PYTHONPATH="$PWD" exec .venv/bin/python -u -m sys1.cycle adapters "$@"
