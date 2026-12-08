# -*- coding: utf-8 -*-
"""默认中转余额查询接口。"""
from __future__ import annotations

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse

from api.auth import require_access_token
from relay_balance import fetch_balance

router = APIRouter(prefix="/api/v1", tags=["relay-balance"])


@router.get("/relay/balance", dependencies=[Depends(require_access_token)])
async def get_relay_balance(force: bool = False):
    response = JSONResponse(await fetch_balance(force=force))
    response.headers["Cache-Control"] = "no-store"
    return response
