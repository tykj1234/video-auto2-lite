# -*- coding: utf-8 -*-
"""模型能力接口。"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from api.auth import require_access_token
from generators.profiles import get_profile

router = APIRouter(prefix="/api/v1", tags=["models"])


def _models_payload():
    profile = get_profile("newapi")
    if not profile:
        return {"models": []}
    return {"models": [{**profile.describe(), "kind": profile.kind}]}


@router.get("/models", dependencies=[Depends(require_access_token)])
def list_models():
    return _models_payload()


@router.post("/models/refresh", dependencies=[Depends(require_access_token)])
async def refresh_models():
    """强制从上游刷新模型价格/能力缓存，并返回更新后的模型列表。"""
    from model_catalog import refresh_active_catalog
    from relay_config import get_api_key
    if not get_api_key():
        raise HTTPException(status_code=400, detail="请先保存中转 API Key")
    ok = await refresh_active_catalog(force=True)
    if not ok:
        raise HTTPException(
            status_code=400,
            detail="更新模型信息失败：请检查中转地址、API Key 或网络连接",
        )
    return _models_payload()
