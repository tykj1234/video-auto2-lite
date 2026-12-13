# -*- coding: utf-8 -*-
"""多 worker 并发：提交后由空闲 worker 立即接手，跑满才排队。"""
from __future__ import annotations

import threading
from types import SimpleNamespace

from services import task_worker
from services.task_worker import DEFAULT_WORKERS, MAX_WORKERS, clamp_workers, worker_count
from storage import database


def test_clamp_workers_bounds():
    assert clamp_workers(1) == 1
    assert clamp_workers(0) == 1
    assert clamp_workers(99) == MAX_WORKERS
    assert clamp_workers("bad") == DEFAULT_WORKERS


def test_set_worker_count_persists_for_restart(monkeypatch, tmp_path):
    """界面上改并发数后落盘，重启服务沿用上次选择。"""
    settings_file = tmp_path / "worker_settings.json"
    monkeypatch.setattr(task_worker, "_SETTINGS_FILE", settings_file)
    monkeypatch.setattr(task_worker, "apply_worker_count", lambda value: task_worker.clamp_workers(value))
    assert task_worker.set_worker_count(6) == 6
    assert task_worker._load_saved_count() == 6


def test_worker_count_defaults_and_clamps(monkeypatch):
    # 应用启动可能已把 _target_count 设上，这里先归零，只看环境默认值。
    monkeypatch.setattr(task_worker, "_target_count", 0)
    monkeypatch.setattr("config.settings", SimpleNamespace(worker_concurrency=5))
    assert worker_count() == 5
    # 下限 1、上限 10，非法值回退默认 3
    monkeypatch.setattr("config.settings", SimpleNamespace(worker_concurrency=0))
    assert worker_count() == 1
    monkeypatch.setattr("config.settings", SimpleNamespace(worker_concurrency=99))
    assert worker_count() == 10
    monkeypatch.setattr("config.settings", SimpleNamespace(worker_concurrency="bad"))
    assert worker_count() == 3


def test_claim_next_task_is_atomic_across_threads(monkeypatch, tmp_path):
    """多 worker 同时认领不会拿到同一条任务。"""
    monkeypatch.setattr(database, "DB_PATH", tmp_path / "relay.db")
    database.init_db()
    for index in range(3):
        database.create_task(
            model="doubao-seedance-2-0-mini",
            prompt=f"task-{index}",
            duration=5,
            aspect_ratio="9:16",
            resolution="720p",
            reference_ids=[],
        )

    claimed: list[str] = []
    lock = threading.Lock()

    def take() -> None:
        task = database.claim_next_task()
        if task:
            with lock:
                claimed.append(task["id"])

    threads = [threading.Thread(target=take) for _ in range(3)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert len(claimed) == 3
    assert len(set(claimed)) == 3
    assert database.claim_next_task() is None
