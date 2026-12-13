# -*- coding: utf-8 -*-
"""video2 服务端配置。密钥只从环境变量读取，不写入仓库。"""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()


@dataclass(frozen=True)
class Settings:
    relay_base_url: str = os.getenv("RELAY_BASE_URL", "").rstrip("/")
    relay_api_key: str = os.getenv("RELAY_API_KEY", "").strip()
    access_token: str = os.getenv("VIDEO2_ACCESS_TOKEN", "").strip()
    host: str = os.getenv("VIDEO2_HOST", "127.0.0.1")
    port: int = int(os.getenv("VIDEO2_PORT", "8765"))
    data_dir: Path = Path(os.getenv("VIDEO2_DATA_DIR", str(Path(__file__).resolve().parents[1] / "data")))
    log_dir: str = os.getenv("VIDEO2_LOG_DIR", "").strip()
    newapi_ref_mode: str = os.getenv("NEWAPI_REF_MODE", "multi")
    poll_interval: float = float(os.getenv("VIDEO2_POLL_INTERVAL", "6"))
    task_timeout: int = int(os.getenv("VIDEO2_TASK_TIMEOUT", "1380"))
    # 同时在跑的视频任务数：提交后立即被空闲 worker 接手，跑满才排队。
    worker_concurrency: int = int(os.getenv("VIDEO2_WORKER_CONCURRENCY", "3"))


settings = Settings()

# 复用迁移过来的中转生成器：统一从 video2 配置注入，避免读取旧 wb_settings。
os.environ.setdefault("NEWAPI_BASE_URL", settings.relay_base_url)
os.environ.setdefault("NEWAPI_API_KEY", settings.relay_api_key)
os.environ.setdefault("NEWAPI_REF_MODE", settings.newapi_ref_mode)
