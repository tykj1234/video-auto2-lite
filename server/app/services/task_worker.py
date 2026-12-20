# -*- coding: utf-8 -*-
"""视频任务执行器：多个 worker 线程并发认领任务，并发数运行时可调。"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import threading
import time
from pathlib import Path

from generators.newapi_generator import NewApiVideoGenerator
from model_pricing import cost_from_usage
from relay_config import get_api_key, get_base_url, redact_secret
from paths import DATA_DIR, OUTPUTS_DIR
from storage.database import (
    claim_next_task,
    get_audio_reference,
    get_reference,
    get_video_reference,
    update_task,
)

logger = logging.getLogger("video2.worker")
_stop_event = threading.Event()

MAX_WORKERS = 10
DEFAULT_WORKERS = 3
# 并发设置的落盘位置：重启后沿用用户上次的选择。
_SETTINGS_FILE = DATA_DIR / "worker_settings.json"
_LOCK = threading.RLock()
_threads: dict[int, threading.Thread] = {}
_target_count = 0


def _run_task(task: dict) -> None:
    task_id = task["id"]
    try:
        snapshot = str(task.get("provider_base_url") or "").rstrip("/")
        current = get_base_url().rstrip("/")
        if snapshot and current and snapshot != current:
            raise RuntimeError(
                f"任务创建时的供应商是 {snapshot}，当前已切换到 {current}；"
                "为避免串单，请切回原供应商后再执行"
            )
        references = []
        for reference_id in task.get("reference_ids") or []:
            reference = get_reference(reference_id)
            if not reference:
                raise RuntimeError(f"参考图不存在：{reference_id}")
            references.append(reference["path"])

        videos = []
        for video_id in task.get("reference_video_ids") or []:
            video = get_video_reference(video_id)
            if not video:
                raise RuntimeError(f"参考视频不存在：{video_id}")
            videos.append(video["path"])

        audios = []
        for audio_id in task.get("reference_audio_ids") or []:
            audio = get_audio_reference(audio_id)
            if not audio:
                raise RuntimeError(f"参考音频不存在：{audio_id}")
            audios.append(audio["path"])

        generator = NewApiVideoGenerator()

        def remember_provider_task(provider_id: str) -> None:
            update_task(task_id, provider_task_id=provider_id)
            logger.info("[worker] task %s provider_task_id=%s", task_id, provider_id)

        output = asyncio.run(
            generator.generate_single_video(
                prompt=task["prompt"],
                reference_image_paths=references,
                reference_videos=videos or None,
                reference_audio_paths=audios or None,
                duration_sec=task["duration"],
                aspect_ratio=task["aspect_ratio"],
                resolution=task["resolution"],
                model=task["model"],
                on_task_id=remember_provider_task,
            )
        )
        output_path = OUTPUTS_DIR / f"{task_id}.mp4"
        output.save(str(output_path))

        usage = output.usage if isinstance(output.usage, dict) else {}
        total_tokens = int(usage.get("total_tokens") or 0)
        total_seconds = float(
            usage.get("total_seconds") or usage.get("duration") or 0
        )
        cost = cost_from_usage(
            task["model"],
            task["resolution"],
            task["duration"],
            total_tokens=total_tokens,
            total_seconds=total_seconds,
            base_url=task.get("provider_base_url") or "",
        )
        update_task(
            task_id,
            status="succeeded",
            provider_task_id=generator.last_task_id or None,
            output_path=str(output_path),
            video_url=generator.last_video_url or None,
            error=None,
            usage_json=json.dumps(usage, ensure_ascii=False) if usage else None,
            total_tokens=total_tokens,
            total_seconds=total_seconds,
            cost_estimate=cost,
            finished_at=time.strftime("%Y-%m-%d %H:%M:%S"),
        )
    except Exception as exc:
        logger.exception("[worker] task %s failed", task_id)
        update_task(
            task_id,
            status="failed",
            # 失败原因会存库并显示在任务详情里，个别的上游报错会回显 Key，打码后再存。
            error=redact_secret(exc, get_api_key())[:2000],
            finished_at=time.strftime("%Y-%m-%d %H:%M:%S"),
        )


def _loop(index: int) -> None:
    while not _stop_event.is_set():
        if index >= _active_count():
            # 并发调小后多余线程原地待命，扩容时立刻可用。
            _stop_event.wait(0.5)
            continue
        task = claim_next_task()
        if not task:
            _stop_event.wait(1.0)
            continue
        logger.info("[worker] picked task %s model=%s", task["id"], task["model"])
        _run_task(task)


def clamp_workers(value) -> int:
    try:
        return max(1, min(MAX_WORKERS, int(value)))
    except (TypeError, ValueError):
        return DEFAULT_WORKERS


def _active_count() -> int:
    with _LOCK:
        return _target_count or DEFAULT_WORKERS


def worker_count() -> int:
    """当前生效的并发 worker 数。"""
    with _LOCK:
        if _target_count:
            return _target_count
    from config import settings

    return clamp_workers(settings.worker_concurrency)


def _load_saved_count() -> int:
    try:
        data = json.loads(_SETTINGS_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return 0
    if not isinstance(data, dict):
        return 0
    try:
        return clamp_workers(data.get("concurrency"))
    except (TypeError, ValueError):
        return 0


def _save_count(count: int) -> None:
    try:
        _SETTINGS_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = _SETTINGS_FILE.with_suffix(".json.tmp")
        tmp.write_text(
            json.dumps({"concurrency": count}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        os.replace(tmp, _SETTINGS_FILE)
    except OSError as exc:
        logger.warning("[worker] 并发设置写入失败 error=%s", exc)


def apply_worker_count(value) -> int:
    """把并发数应用到线程池：只增不减线程，缩容时多余线程待命。"""
    global _target_count
    count = clamp_workers(value)
    with _LOCK:
        _target_count = count
        for index in [i for i, thread in _threads.items() if not thread.is_alive()]:
            del _threads[index]
        index = 0
        while len(_threads) < count:
            while index in _threads:
                index += 1
            thread = threading.Thread(
                target=_loop, args=(index,), name=f"video2-worker-{index + 1}", daemon=True)
            _threads[index] = thread
            thread.start()
    logger.info("[worker] concurrency=%d threads=%d", count, len(_threads))
    return count


def set_worker_count(value) -> int:
    """界面修改并发数：立即生效并持久化。"""
    count = apply_worker_count(value)
    _save_count(count)
    return count


def start_worker() -> None:
    _stop_event.clear()
    from relay_config import get_api_key
    if not get_api_key():
        logger.warning("[worker] 中转 API Key 未配置，任务会失败")
    apply_worker_count(_load_saved_count() or worker_count())


def stop_worker() -> None:
    _stop_event.set()
