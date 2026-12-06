# -*- coding: utf-8 -*-
"""首次启动时生成 server/.env，避免把固定令牌写进仓库。"""
from __future__ import annotations

import secrets
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ENV = ROOT / ".env"
EXAMPLE = ROOT / ".env.example"


def main() -> None:
    if ENV.exists():
        return
    token = secrets.token_urlsafe(32)
    text = EXAMPLE.read_text(encoding="utf-8") if EXAMPLE.exists() else ""
    lines = []
    for line in text.splitlines():
        if line.startswith("VIDEO2_ACCESS_TOKEN="):
            line = f"VIDEO2_ACCESS_TOKEN={token}"
        lines.append(line)
    if not any(line.startswith("VIDEO2_ACCESS_TOKEN=") for line in lines):
        lines.append(f"VIDEO2_ACCESS_TOKEN={token}")
    ENV.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"已生成 {ENV}") 


if __name__ == "__main__":
    main()
