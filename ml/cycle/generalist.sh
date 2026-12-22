#!/bin/sh
# Continue the base one generation, facing the specialists.
set -eu
cd "$(dirname "$0")/.."
HF_HUB_OFFLINE=1 PYTHONPATH="$PWD" exec .venv/bin/python -u -m sys1.cycle generalist "$@"
