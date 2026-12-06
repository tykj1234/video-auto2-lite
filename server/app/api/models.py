# -*- coding: utf-8 -*-
"""模型能力接口。"""
from __future__ import annotations

from fastapi import APIRouter, Depends

from api.auth import require_access_token
from generators.profiles import get_profile

router = APIRouter(prefix="/api/v1", tags=["models"])


@router.get("/models", dependencies=[Depends(require_access_token)])
def list_models():
    profile = get_profile("fengping")
    if not profile:
        return {"models": []}
    return {"models": [{**profile.describe(), "kind": profile.kind}]}
