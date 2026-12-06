# -*- coding: utf-8 -*-
"""中转 API 配置、连通性测试与模型同步。"""
from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from api.auth import require_access_token
from generators.fengping_models import spec_for
from model_pricing import pricing_for
from relay_client import (
    RelayClientError,
    account_summary,
    fetch_model_stats,
    fetch_models,
    validate_candidate,
)
from relay_config import (
    get_api_key,
    get_base_url,
    get_capabilities,
    get_model_ids,
    get_provider_type,
    get_public_config,
    get_ref_mode,
    save_runtime_relay_config,
)

router = APIRouter(prefix="/api/v1", tags=["settings"])
logger = logging.getLogger("video2.settings")


class RelayConfigRequest(BaseModel):
    base_url: str = Field(min_length=1, max_length=500)
    api_key: str = Field(default="", max_length=1000)
    model_ids: list[str] = Field(default_factory=list, max_length=200)
    ref_mode: str = Field(default="multi", max_length=16)
    provider_name: str = Field(default="", max_length=120)
    provider_type: str = Field(default="fengping", max_length=20)


class RelayTestRequest(BaseModel):
    base_url: str = Field(default="", max_length=500)
    api_key: str = Field(default="", max_length=1000)


class RelayModelsRequest(BaseModel):
    save: bool = False


@router.get("/settings/relay", dependencies=[Depends(require_access_token)])
def get_relay_settings():
    return get_public_config()


@router.put("/settings/relay", dependencies=[Depends(require_access_token)])
def update_relay_settings(body: RelayConfigRequest):
    try:
        saved = save_runtime_relay_config(
            base_url=body.base_url,
            api_key=body.api_key,
            model_ids=body.model_ids,
            ref_mode=body.ref_mode,
            provider_name=body.provider_name,
            provider_type=body.provider_type,
        )
    except (OSError, ValueError) as exc:
        logger.warning("save relay config failed error=%s", exc)
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    logger.info(
        "relay config saved base_url=%s key_set=%s models=%s",
        saved["base_url"],
        saved["has_api_key"],
        len(saved["model_ids"]),
    )
    return {"ok": True, "settings": saved}


@router.post("/settings/relay/test", dependencies=[Depends(require_access_token)])
async def test_relay(body: RelayTestRequest):
    try:
        base, key = validate_candidate(
            body.base_url or get_base_url(), body.api_key, get_api_key()
        )
        result = await fetch_models(base, key)
    except RelayClientError as exc:
        logger.warning("relay test failed base=%s error=%s", body.base_url or get_base_url(), exc)
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    logger.info(
        "relay test ok base=%s latency_ms=%s models=%s video_models=%s",
        result["base_url"],
        result["latency_ms"],
        result["model_count"],
        result["video_model_count"],
    )
    return {**result, "message": account_summary(result)}


@router.post("/settings/relay/models", dependencies=[Depends(require_access_token)])
async def sync_relay_models(body: RelayModelsRequest):
    base = get_base_url()
    key = get_api_key()
    if not key:
        raise HTTPException(status_code=400, detail="请先保存中转 API Key")
    try:
        result = await fetch_models(base, key)
    except RelayClientError as exc:
        logger.warning("relay model sync failed base=%s error=%s", base, exc)
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    capabilities = get_capabilities()
    stats = await fetch_model_stats(base, key) if capabilities.get("task_stats") else {}
    for item in result["video_models"]:
        spec = spec_for(item["id"])
        resolutions = list(spec.get("resolutions") or ["720p"])
        durations = list(spec.get("durations") or [5, 10])
        item["pricing"] = (
            pricing_for(item["id"], resolutions[0], durations[0])
            if capabilities.get("pricing") == "local"
            else None
        )
        item["stats"] = stats.get(item["id"])

    video_ids = [item["id"] for item in result["video_models"]]
    logger.info(
        "relay model sync ok base=%s models=%s video_models=%s stats_models=%s save=%s",
        base,
        result["model_count"],
        len(video_ids),
        len(stats),
        body.save,
    )
    if body.save and video_ids:
        save_runtime_relay_config(
            base_url=base,
            model_ids=video_ids,
            ref_mode=get_ref_mode(),
        )
    elif body.save and not video_ids:
        raise HTTPException(
            status_code=400,
            detail="中转返回了模型，但没有识别到视频模型；未覆盖现有模型配置",
        )
    return {
        **result,
        "saved_model_ids": get_model_ids() if body.save else [],
        "message": account_summary(result),
    }
