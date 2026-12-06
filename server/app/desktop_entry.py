# -*- coding: utf-8 -*-
"""Windows 桌面版后端入口，供 PyInstaller 打包。"""
from __future__ import annotations

import multiprocessing
import os

import uvicorn

from main import app


def main() -> None:
    multiprocessing.freeze_support()
    host = os.getenv("VIDEO2_HOST", "127.0.0.1")
    port = int(os.getenv("VIDEO2_PORT", "8765"))
    uvicorn.run(app, host=host, port=port, log_level="info")


if __name__ == "__main__":
    main()
