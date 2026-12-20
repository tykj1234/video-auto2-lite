# -*- coding: utf-8 -*-
"""同行监控受控代理：供应商 Key 只留在后端，渲染层经此转发抖音数据与对话请求。"""
from __future__ import annotations

import logging
import time
from typing import Any, Optional, Tuple

import httpx
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from api.auth import require_access_token
from relay_config import get_api_key, get_base_url, normalize_base_url

logger = logging.getLogger("video2.relay-proxy")

router = APIRouter(prefix="/api/v1", tags=["relay-proxy"])

# 同行监控用到的供应商数据接口；白名单以外的路径一律拒绝。
DATA_PATH_ALLOWLIST = frozenset({
    "/v1/data/douyin/account/works",
    "/v1/data/douyin/accounts/works",
    "/v1/data/douyin/search",
    "/v1/data/douyin/search/realtime",
    "/v1/data/douyin/work/detail",
})
CHAT_PATH = "/v1/chat/completions"
DATA_BATCH_WORKS_PATH = "/v1/data/douyin/accounts/works"
DATA_TIMEOUT = httpx.Timeout(connect=10.0, read=40.0, write=30.0, pool=10.0)
# 批量同步一次最多 20 个账号，上游耗时明显更长。
BATCH_DATA_TIMEOUT = httpx.Timeout(connect=10.0, read=150.0, write=30.0, pool=10.0)
CHAT_TIMEOUT = httpx.Timeout(connect=10.0, read=100.0, write=30.0, pool=10.0)


class RelayDataRequest(BaseModel):
    path: str = Field(min_length=1, max_length=200)
    payload: dict = Field(default_factory=dict)


class RelayChatRequest(BaseModel):
    body: dict


def _active_target() -> Tuple[str, str]:
    # 与 relay_client 一致：允许根地址或 OpenAI 风格的 /v1 地址。
    base = normalize_base_url(get_base_url())
    if not base:
        raise HTTPException(status_code=400, detail="请先在「设置 → 供应商」保存供应商地址")
    api_key = str(get_api_key() or "").strip()
    if not api_key:
        raise HTTPException(status_code=400, detail="请先保存供应商 API Key")
    if not base.startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="供应商地址必须以 http:// 或 https:// 开头")
    return base, api_key


def _network_reason(exc: httpx.HTTPError) -> str:
    if isinstance(exc, httpx.TimeoutException):
        return "连接供应商超时，请稍后重试"
    if isinstance(exc, httpx.ConnectError):
        return "无法连接供应商，请检查网络或供应商地址"
    return str(exc)[:200] or exc.__class__.__name__


async def _post_upstream(path: str, payload: dict, timeout: httpx.Timeout) -> dict:
    """转发并原样返回上游状态码与响应体；上游 4xx/5xx 不抛错，由界面沿用既有文案映射。"""
    base, api_key = _active_target()
    started = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.post(
                f"{base}{path}",
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
                json=payload,
            )
    except httpx.HTTPError as exc:
        logger.warning("relay proxy failed path=%s error=%s", path, exc)
        raise HTTPException(status_code=502, detail=_network_reason(exc)) from exc

    elapsed_ms = int((time.perf_counter() - started) * 1000)
    try:
        body: Optional[Any] = response.json()
    except ValueError:
        body = None
    charged = body.get("charged_cents") if isinstance(body, dict) else None
    logger.info(
        "relay proxy path=%s status=%s elapsed_ms=%s charged_cents=%s",
        path,
        response.status_code,
        elapsed_ms,
        charged,
    )
    if response.status_code >= 400:
        logger.warning(
            "relay proxy upstream error path=%s status=%s body=%s",
            path,
            response.status_code,
            str(body)[:300],
        )
    return {"status": response.status_code, "body": body}


@router.post("/relay/data", dependencies=[Depends(require_access_token)])
async def relay_data(request: RelayDataRequest):
    path = str(request.path or "").strip()
    if path not in DATA_PATH_ALLOWLIST:
        raise HTTPException(status_code=400, detail="不允许的数据接口路径")
    timeout = BATCH_DATA_TIMEOUT if path == DATA_BATCH_WORKS_PATH else DATA_TIMEOUT
    return await _post_upstream(path, dict(request.payload or {}), timeout)


@router.post("/relay/chat", dependencies=[Depends(require_access_token)])
async def relay_chat(request: RelayChatRequest):
    body = dict(request.body or {})
    if not str(body.get("model") or "").strip():
        raise HTTPException(status_code=400, detail="缺少对话模型")
    messages = body.get("messages")
    if not isinstance(messages, list) or not messages:
        raise HTTPException(status_code=400, detail="缺少对话内容")
    if body.get("stream"):
        raise HTTPException(status_code=400, detail="不支持流式对话")
    return await _post_upstream(CHAT_PATH, body, CHAT_TIMEOUT)


@router.get("/relay/catalog", dependencies=[Depends(require_access_token)])
def relay_catalog():
    """当前供应商的模型目录缓存（含对话模型与价格），供同行监控估算 AI 费用。"""
    from model_catalog import models_for_active

    response = JSONResponse(
        {
            "base_url": normalize_base_url(get_base_url()),
            "has_api_key": bool(get_api_key()),
            "models": models_for_active(),
        }
    )
    response.headers["Cache-Control"] = "no-store"
    return response
