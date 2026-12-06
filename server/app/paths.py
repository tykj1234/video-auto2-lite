# -*- coding: utf-8 -*-
"""video2 数据目录。源码和部署形态都只使用这一处路径入口。"""
from __future__ import annotations

from pathlib import Path

from config import settings


def data_subdir(name: str) -> Path:
    path = settings.data_dir / name
    path.mkdir(parents=True, exist_ok=True)
    return path


DATA_DIR = settings.data_dir
UPLOADS_DIR = data_subdir("uploads")
OUTPUTS_DIR = data_subdir("outputs")
LOGS_DIR = data_subdir("logs")
DB_PATH = DATA_DIR / "video2.db"
