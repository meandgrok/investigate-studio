#!/usr/bin/env python3
"""Investigate Studio -> The Deck Host. Something Mattered Here."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

PROD = Path(__file__).resolve().parent
SYS = PROD / "kd1_sys"
DECK = PROD.parents[2] / "Maker_CC" / "ROM_DECK" / "shell" / "deck_host.py"
PORT = os.environ.get("KD1_PORT", "43142")
URL = f"http://127.0.0.1:{PORT}/"
HEALTH = f"http://127.0.0.1:{PORT}/api/health"


def main() -> int:
    if not (SYS / "server.py").is_file():
        print("server missing", file=sys.stderr)
        return 1
    if not DECK.is_file():
        print(f"Deck Host missing: {DECK}", file=sys.stderr)
        return 1
    cmd = [
        sys.executable, str(DECK),
        "--title", "Investigate Studio",
        "--profile", "desk",
        "--width", os.environ.get("KD1_WIDTH", "960"),
        "--height", os.environ.get("KD1_HEIGHT", "720"),
        "--url", URL,
        "--health", HEALTH,
        "--health-timeout", "20",
        "--spawn", f"{sys.executable} server.py",
        "--spawn-cwd", str(SYS),
    ]
    print("Investigate Studio - smh.kd1 - Deck Host")
    return subprocess.call(cmd)


if __name__ == "__main__":
    raise SystemExit(main())
