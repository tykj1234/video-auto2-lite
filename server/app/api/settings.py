# -*- coding: utf-8 -*-
"""中转 API 配置、供应商管理、连通性测试与模型同步。"""
from __future__ import annotations

import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from api.auth import require_access_token
from model_catalog import save_catalog_result
from services import task_worker
from relay_client import (
    RelayClientError,
    account_summary,
    fetch_model_stats,
    fetch_models,
    validate_candidate,
)
from relay_config import (
    activate_provider_profile,
    capabilities_for_type,
    create_provider_profile,
    delete_provider_profile,
    get_api_key,
    get_base_url,
    get_capabilities,
    get_model_ids,
    get_public_config,
    get_provider_secret,
    get_ref_mode,
    list_provider_profiles,
    save_provider_models,
    save_runtime_relay_config,
    update_provider_profile,
)

router = APIRouter(prefix="/api/v1", tags=["settings"])
logger = logging.getLogger("video2.settings")


class RelayConfigRequest(BaseModel):
    base_url: str = Field(min_length=1, max_length=500)
    api_key: str = Field(default="", max_length=1000)
    model_ids: list[str] = Field(default_factory=list, max_length=200)
    ref_mode: str = Field(default="multi", max_length=16)
    provider_name: str = Field(default="", max_length=120)
    provider_type: str = Field(default="newapi", max_length=20)


class RelayTestRequest(BaseModel):
    base_url: str = Field(default="", max_length=500)
    api_key: str = Field(default="", max_length=1000)


class RelayModelsRequest(BaseModel):
    save: bool = False


class ProviderCreateRequest(BaseModel):
    base_url: str = Field(min_length=1, max_length=500)
    api_key: str = Field(default="", max_length=1000)
    model_ids: list[str] = Field(default_factory=list, max_length=200)
    ref_mode: str = Field(default="multi", max_length=16)
    provider_name: str = Field(default="", max_length=120)
    provider_type: str = Field(default="newapi", max_length=20)
    activate: bool = True


class ProviderUpdateRequest(BaseModel):
    base_url: Optional[str] = Field(default=None, max_length=500)
    api_key: Optional[str] = Field(default=None, max_length=1000)
    model_ids: Optional[list[str]] = Field(default=None, max_length=200)
    ref_mode: Optional[str] = Field(default=None, max_length=16)
    provider_name: Optional[str] = Field(default=None, max_length=120)
    provider_type: Optional[str] = Field(default=None, max_length=20)
    # 退出登录用：清空已保存的 Key，地址和模型保留。
    clear_api_key: bool = False


class ProviderTestRequest(BaseModel):
    base_url: str = Field(default="", max_length=500)
    api_key: str = Field(default="", max_length=1000)


class ProviderModelsRequest(BaseModel):
    save: bool = False


class WorkerConcurrencyRequest(BaseModel):
    concurrency: int = Field(ge=1, le=10)


async def _synced_models(base_url: str, api_key: str, capabilities: dict) -> dict:
    result = await fetch_models(base_url, api_key)
    stats = await fetch_model_stats(base_url, api_key) if capabilities.get("task_stats") else {}
    for item in result["video_models"]:
        if not item.get("stats"):
            item["stats"] = stats.get(item["id"])
    return result


@router.get("/settings/relay", dependencies=[Depends(require_access_token)])
def get_relay_settings():
    return get_public_config()


@router.get("/settings/worker", dependencies=[Depends(require_access_token)])
def get_worker_settings():
    return {
        "concurrency": task_worker.worker_count(),
        "max": task_worker.MAX_WORKERS,
    }


@router.put("/settings/worker", dependencies=[Depends(require_access_token)])
def update_worker_settings(body: WorkerConcurrencyRequest):
    count = task_worker.set_worker_count(body.concurrency)
    logger.info("worker concurrency saved concurrency=%s", count)
    return {
        "ok": True,
        "concurrency": count,
        "max": task_worker.MAX_WORKERS,
    }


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


@router.get("/settings/providers", dependencies=[Depends(require_access_token)])
def get_providers():
    return list_provider_profiles()


@router.post("/settings/providers", dependencies=[Depends(require_access_token)])
def create_provider(body: ProviderCreateRequest):
    try:
        provider = create_provider_profile(
            base_url=body.base_url,
            api_key=body.api_key,
            model_ids=body.model_ids,
            ref_mode=body.ref_mode,
            provider_name=body.provider_name,
            provider_type=body.provider_type,
            activate=body.activate,
        )
    except (OSError, ValueError) as exc:
        logger.warning("create provider failed error=%s", exc)
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    logger.info(
        "provider created id=%s name=%s base_url=%s active=%s",
        provider["id"],
        provider["provider_name"],
        provider["base_url"],
        provider["active"],
    )
    return {
        "ok": True,
        "provider": provider,
        "settings": get_public_config(),
        **list_provider_profiles(),
    }


@router.put("/settings/providers/{provider_id}", dependencies=[Depends(require_access_token)])
def update_provider(provider_id: str, body: ProviderUpdateRequest):
    try:
        provider = update_provider_profile(
            provider_id,
            base_url=body.base_url,
            api_key=body.api_key,
            model_ids=body.model_ids,
            ref_mode=body.ref_mode,
            provider_name=body.provider_name,
            provider_type=body.provider_type,
            clear_api_key=body.clear_api_key,
        )
    except (OSError, ValueError) as exc:
        logger.warning("update provider failed id=%s error=%s", provider_id, exc)
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {
        "ok": True,
        "provider": provider,
        "settings": get_public_config(),
        **list_provider_profiles(),
    }


@router.delete("/settings/providers/{provider_id}", dependencies=[Depends(require_access_token)])
def delete_provider(provider_id: str):
    try:
        profiles = delete_provider_profile(provider_id)
    except (OSError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True, "settings": get_public_config(), **profiles}


@router.post("/settings/providers/{provider_id}/activate", dependencies=[Depends(require_access_token)])
def activate_provider(provider_id: str):
    try:
        provider = activate_provider_profile(provider_id)
    except (OSError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    logger.info("provider activated id=%s name=%s", provider["id"], provider["provider_name"])
    return {
        "ok": True,
        "provider": provider,
        "settings": get_public_config(),
        **list_provider_profiles(),
    }


@router.post("/settings/providers/{provider_id}/test", dependencies=[Depends(require_access_token)])
async def test_provider(provider_id: str, body: ProviderTestRequest):
    try:
        profile = get_provider_secret(provider_id)
        base, key = validate_candidate(
            body.base_url or profile["base_url"],
            body.api_key,
            profile["api_key"],
        )
        result = await fetch_models(base, key)
        save_catalog_result(base, key, result)
    except (RelayClientError, ValueError) as exc:
        logger.warning("provider test failed id=%s error=%s", provider_id, exc)
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    logger.info(
        "provider test ok id=%s base=%s latency_ms=%s models=%s video_models=%s",
        provider_id,
        result["base_url"],
        result["latency_ms"],
        result["model_count"],
        result["video_model_count"],
    )
    return {**result, "provider_id": provider_id, "message": account_summary(result)}


@router.post("/settings/providers/{provider_id}/models", dependencies=[Depends(require_access_token)])
async def sync_provider_models(provider_id: str, body: ProviderModelsRequest):
    try:
        profile = get_provider_secret(provider_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    if not profile["api_key"]:
        raise HTTPException(status_code=400, detail="请先保存该供应商的中转 API Key")
    capabilities = capabilities_for_type(profile["provider_type"])
    try:
        result = await _synced_models(profile["base_url"], profile["api_key"], capabilities)
        save_catalog_result(profile["base_url"], profile["api_key"], result)
    except RelayClientError as exc:
        logger.warning("provider model sync failed id=%s error=%s", provider_id, exc)
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    video_ids = [item["id"] for item in result["video_models"]]
    if body.save and not video_ids:
        raise HTTPException(
            status_code=400,
            detail="中转返回了模型，但没有识别到视频模型；未覆盖现有模型配置",
        )
    saved_ids = save_provider_models(provider_id, video_ids)["model_ids"] if body.save else []
    logger.info(
        "provider model sync ok id=%s base=%s models=%s video_models=%s save=%s",
        provider_id,
        profile["base_url"],
        result["model_count"],
        len(video_ids),
        body.save,
    )
    return {
        **result,
        "provider_id": provider_id,
        "saved_model_ids": saved_ids,
        "message": account_summary(result),
    }


@router.post("/settings/relay/test", dependencies=[Depends(require_access_token)])
async def test_relay(body: RelayTestRequest):
    try:
        base, key = validate_candidate(
            body.base_url or get_base_url(), body.api_key, get_api_key()
        )
        result = await fetch_models(base, key)
        save_catalog_result(base, key, result)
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
        result = await _synced_models(base, key, get_capabilities())
        save_catalog_result(base, key, result)
    except RelayClientError as exc:
        logger.warning("relay model sync failed base=%s error=%s", base, exc)
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    video_ids = [item["id"] for item in result["video_models"]]
    logger.info(
        "relay model sync ok base=%s models=%s video_models=%s save=%s",
        base,
        result["model_count"],
        len(video_ids),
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
