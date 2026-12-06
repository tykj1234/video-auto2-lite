# -*- coding: utf-8 -*-
"""服务端持久化日志：控制台之外同步写入 server/data/logs。"""
from __future__ import annotations

import logging
from logging.handlers import RotatingFileHandler
from pathlib import Path

from paths import LOGS_DIR

LOG_FILE = LOGS_DIR / "server.log"
_FORMAT = "%(asctime)s %(levelname)s [%(name)s] %(message)s"


def _file_handler() -> RotatingFileHandler:
    handler = RotatingFileHandler(
        LOG_FILE,
        maxBytes=10 * 1024 * 1024,
        backupCount=5,
        encoding="utf-8",
    )
    handler.setFormatter(logging.Formatter(_FORMAT))
    handler.setLevel(logging.INFO)
    return handler


def configure_logging() -> Path:
    """幂等配置；uvicorn 和应用 logger 都写入同一个文件。"""
    path = str(LOG_FILE)
    root = logging.getLogger()
    attached = any(
        isinstance(item, RotatingFileHandler)
        and str(getattr(item, "baseFilename", "")) == path
        for item in root.handlers
    )
    if not attached:
        handler = _file_handler()
        root.setLevel(logging.INFO)
        root.addHandler(handler)
        for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
            logger = logging.getLogger(name)
            logger.addHandler(handler)
            logger.setLevel(logging.INFO)
            logger.propagate = False
        logging.getLogger("video2").info("日志已初始化 file=%s", LOG_FILE)
    return LOG_FILE
