# -*- coding: utf-8 -*-
"""单 Worker 视频任务执行器。"""
from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
from pathlib import Path

from generators.newapi_generator import NewApiVideoGenerator
from model_pricing import cost_from_usage
from relay_config import get_base_url
from paths import OUTPUTS_DIR
from storage.database import (
    claim_next_task,
    get_audio_reference,
    get_reference,
    get_video_reference,
    update_task,
)

logger = logging.getLogger("video2.worker")
_stop_event = threading.Event()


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
            error=str(exc)[:2000],
            finished_at=time.strftime("%Y-%m-%d %H:%M:%S"),
        )


def _loop() -> None:
    while not _stop_event.is_set():
        task = claim_next_task()
        if not task:
            _stop_event.wait(1.0)
            continue
        logger.info("[worker] picked task %s model=%s", task["id"], task["model"])
        _run_task(task)


def start_worker() -> None:
    _stop_event.clear()
    from relay_config import get_api_key
    if not get_api_key():
        logger.warning("[worker] 中转 API Key 未配置，任务会失败")
    thread = threading.Thread(target=_loop, name="video2-worker", daemon=True)
    thread.start()


def stop_worker() -> None:
    _stop_event.set()
