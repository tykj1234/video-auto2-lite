# -*- coding: utf-8 -*-
"""核对已提交上游的失败任务，并在上游成功时捞回成片。"""
from __future__ import annotations

import json
import time

from generators.newapi_generator import NewApiVideoGenerator
from model_pricing import cost_from_usage
from paths import OUTPUTS_DIR
from relay_config import get_base_url
from storage.database import get_task, update_task


class TaskRecoveryError(RuntimeError):
    pass


def _provider_task_id(task: dict) -> str:
    provider_id = str(task.get("provider_task_id") or "").strip()
    if not provider_id:
        raise TaskRecoveryError("该任务没有上游 task_id，无法核对")
    snapshot = str(task.get("provider_base_url") or "").rstrip("/")
    current = get_base_url().rstrip("/")
    if snapshot and current and snapshot != current:
        raise TaskRecoveryError(
            f"任务创建时的供应商是 {snapshot}，当前是 {current}；请切回原供应商再核对"
        )
    return provider_id


async def recover_task(task_id: str, *, refresh_url: bool = False) -> dict:
    task = get_task(task_id)
    if not task:
        raise TaskRecoveryError("任务不存在")

    # 已有本地成片：缺地址时补地址；refresh_url=True 时强制向上游换一个新签名地址。
    if task.get("status") == "succeeded" and task.get("output_path"):
        if task.get("video_url") and not refresh_url:
            return {"status": "succeeded", "recovered": False, "task": task}
        provider_id = _provider_task_id(task)
        generator = NewApiVideoGenerator()
        result = await generator.query_existing_task(
            provider_id, task["model"], download=False,
        )
        if result["status"] != "succeeded":
            raise TaskRecoveryError(
                f"上游任务状态为 {result['status']}，暂时无法获取视频地址"
            )
        video_url = result.get("video_url") or generator.last_video_url
        if not video_url:
            raise TaskRecoveryError("上游任务已完成，但没有返回视频地址")
        update_task(task_id, video_url=video_url)
        return {"status": "succeeded", "recovered": False, "task": get_task(task_id)}

    provider_id = _provider_task_id(task)
    generator = NewApiVideoGenerator()
    result = await generator.query_existing_task(provider_id, task["model"])
    status = result["status"]
    if status in ("queued", "running"):
        return {"status": status, "recovered": False, "task": task}
    if status == "failed":
        update_task(
            task_id,
            status="failed",
            error=f"上游任务失败：{result.get('error') or '未知错误'}",
            finished_at=time.strftime("%Y-%m-%d %H:%M:%S"),
        )
        return {"status": "failed", "recovered": False, "task": get_task(task_id)}
    if status != "succeeded":
        return {"status": status, "recovered": False, "task": task}

    output = result["output"]
    output_path = OUTPUTS_DIR / f"{task_id}.mp4"
    output.save(str(output_path))
    usage = output.usage if isinstance(output.usage, dict) else {}
    total_tokens = int(usage.get("total_tokens") or 0)
    total_seconds = float(usage.get("total_seconds") or usage.get("duration") or 0)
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
        output_path=str(output_path),
        video_url=result.get("video_url") or generator.last_video_url or None,
        error=None,
        usage_json=json.dumps(usage, ensure_ascii=False) if usage else None,
        total_tokens=total_tokens,
        total_seconds=total_seconds,
        cost_estimate=cost,
        finished_at=time.strftime("%Y-%m-%d %H:%M:%S"),
    )
    return {"status": "succeeded", "recovered": True, "task": get_task(task_id)}
