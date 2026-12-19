# -*- coding: utf-8 -*-
"""视频任务接口。"""
from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from api.auth import require_access_token
from generators.newapi_models import spec_for
from relay_config import get_base_url, get_capabilities, get_provider_name
from services.task_recovery import TaskRecoveryError, recover_task
from storage.database import (
    create_task,
    get_audio_reference,
    get_reference,
    get_task,
    get_video_reference,
    list_tasks,
    requeue_failed_task,
    reuse_task,
)

router = APIRouter(prefix="/api/v1", tags=["video-tasks"])


class CreateVideoTaskRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=200000)
    model: str = Field(min_length=1, max_length=160)
    duration: int = Field(ge=1, le=60)
    aspect_ratio: str = Field(default="9:16", max_length=16)
    resolution: str = Field(default="720p", max_length=16)
    reference_ids: list[str] = Field(default_factory=list)
    reference_video_ids: list[str] = Field(default_factory=list)
    reference_audio_ids: list[str] = Field(default_factory=list)


def _validate_media(ids: list[str], getter, label: str, cap: int) -> None:
    if len(ids) > cap:
        raise HTTPException(status_code=400, detail=f"当前模型最多支持 {cap} 个{label}")
    for media_id in ids:
        if not getter(media_id):
            raise HTTPException(status_code=400, detail=f"{label}不存在：{media_id}")


def _validate_references(reference_ids: list[str], cap: int) -> None:
    if len(reference_ids) > cap:
        raise HTTPException(status_code=400, detail=f"当前模型最多支持 {cap} 张参考图")
    for reference_id in reference_ids:
        if not get_reference(reference_id):
            raise HTTPException(status_code=400, detail=f"参考图不存在：{reference_id}")


def _validate_submit_body(body: CreateVideoTaskRequest) -> dict:
    spec = spec_for(body.model)
    from model_catalog import (
        prompt_max_chars_for_active,
        ref_image_cap_for_active,
        resolution_duration_options,
    )
    # 提示词上限按模型能力走（网关 prompt_max_chars），缺字段按 30000。
    prompt_cap = prompt_max_chars_for_active(body.model)
    if len(body.prompt) > prompt_cap:
        raise HTTPException(
            status_code=400,
            detail=f"模型 {body.model} 提示词最多 {prompt_cap} 字符，当前 {len(body.prompt)} 字符",
        )
    allowed_durations = resolution_duration_options(
        body.model,
        body.resolution,
        [int(value) for value in (spec.get("durations") or [])],
    )
    if allowed_durations and body.duration not in allowed_durations:
        supported = "、".join(str(value) for value in allowed_durations)
        resolution_hint = f"在 {body.resolution} 下" if body.resolution else ""
        raise HTTPException(
            status_code=400,
            detail=(
                f"模型 {body.model} {resolution_hint}不支持 {body.duration} 秒；"
                f"当前清晰度可选时长：{supported} 秒"
            ),
        )
    _validate_references(
        body.reference_ids,
        ref_image_cap_for_active(body.model, int(spec.get("ref_image_cap") or 1)),
    )

    capabilities = get_capabilities()
    if body.reference_video_ids:
        if not capabilities.get("ref_video"):
            raise HTTPException(status_code=400, detail="当前供应商能力未启用参考视频")
        from generators.ref_video import relay_ref_video_cap, relay_supports_ref_video
        if not relay_supports_ref_video(body.model):
            raise HTTPException(status_code=400, detail=f"模型 {body.model} 暂不支持参考视频")
        cap = relay_ref_video_cap(body.model) or 5
        _validate_media(body.reference_video_ids, get_video_reference, "参考视频", cap)

    if body.reference_audio_ids:
        if not capabilities.get("ref_audio"):
            raise HTTPException(status_code=400, detail="当前供应商能力未启用参考音频")
        from generators.ref_audio import audio_can_standalone, relay_ref_audio_cap
        audio_cap = relay_ref_audio_cap(body.model)
        if audio_cap <= 0:
            raise HTTPException(
                status_code=400,
                detail=f"模型 {body.model} 未声明参考音频能力（capabilities.ref_audio_cap）",
            )
        if not body.reference_ids and not body.reference_video_ids and not audio_can_standalone(body.model):
            raise HTTPException(
                status_code=400,
                detail="Seedance 2.0 的参考音频必须搭配至少一张参考图或参考视频；2.5 可单独使用音频",
            )
        _validate_media(body.reference_audio_ids, get_audio_reference, "参考音频", audio_cap)
    return spec


@router.post("/video-tasks", status_code=202, dependencies=[Depends(require_access_token)])
def submit_video_task(body: CreateVideoTaskRequest):
    _validate_submit_body(body)
    task_id = create_task(
        model=body.model,
        prompt=body.prompt,
        duration=body.duration,
        aspect_ratio=body.aspect_ratio,
        resolution=body.resolution,
        reference_ids=body.reference_ids,
        reference_video_ids=body.reference_video_ids,
        reference_audio_ids=body.reference_audio_ids,
        provider_base_url=get_base_url(),
        provider_name=get_provider_name(),
    )
    return {"task_id": task_id, "status": "queued"}


@router.get("/video-tasks", dependencies=[Depends(require_access_token)])
def get_video_tasks(limit: int = 100):
    return {"tasks": list_tasks(limit=max(1, min(limit, 200)))}


@router.get("/video-tasks/{task_id}", dependencies=[Depends(require_access_token)])
def get_video_task(task_id: str):
    task = get_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    return task


@router.post("/video-tasks/{task_id}/retry", dependencies=[Depends(require_access_token)])
def retry_video_task(task_id: str):
    task = get_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    if task.get("status") != "failed":
        raise HTTPException(status_code=400, detail="只有失败任务可以重试")
    if task.get("provider_task_id"):
        raise HTTPException(
            status_code=409,
            detail="该任务已提交到上游，为避免重复扣费，请先核对上游任务状态",
        )
    if not requeue_failed_task(task_id):
        raise HTTPException(status_code=409, detail="任务状态已变化，请刷新后重试")
    return {"task_id": task_id, "status": "queued"}


@router.post("/video-tasks/{task_id}/reuse", dependencies=[Depends(require_access_token)])
def reuse_video_task(task_id: str, body: CreateVideoTaskRequest):
    """复用任务：用提交上来的新内容覆盖原任务并重新排队。

    任务 id 不变、created_at 不动，所以任务编号保持不变；失败、成功、
    排队中的任务都能复用（抽卡要能反复重跑），生成中的任务需等结束后再复用。
    """
    task = get_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    status = task.get("status")
    if status == "running" or (status == "queued" and task.get("provider_task_id")):
        raise HTTPException(status_code=409, detail="任务正在生成中，请等待结束后再复用")
    _validate_submit_body(body)
    if not reuse_task(
        task_id,
        model=body.model,
        prompt=body.prompt,
        duration=body.duration,
        aspect_ratio=body.aspect_ratio,
        resolution=body.resolution,
        reference_ids=body.reference_ids,
        reference_video_ids=body.reference_video_ids,
        reference_audio_ids=body.reference_audio_ids,
    ):
        raise HTTPException(status_code=409, detail="任务状态已变化，请刷新后重试")
    return {"task_id": task_id, "status": "queued"}


@router.post("/video-tasks/{task_id}/recover", dependencies=[Depends(require_access_token)])
async def recover_video_task(task_id: str, refresh_url: bool = False):
    try:
        return await recover_task(task_id, refresh_url=refresh_url)
    except TaskRecoveryError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)[:500]) from exc


@router.get("/video-tasks/{task_id}/download", dependencies=[Depends(require_access_token)])
def download_video_task(task_id: str):
    task = get_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    if task.get("status") != "succeeded" or not task.get("output_path"):
        raise HTTPException(status_code=400, detail="视频尚未生成成功")
    path = Path(task["output_path"])
    if not path.is_file():
        raise HTTPException(status_code=404, detail="视频文件不存在")
    return FileResponse(path, media_type="video/mp4", filename=f"{task_id}.mp4")
