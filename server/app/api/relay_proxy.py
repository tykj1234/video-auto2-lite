# -*- coding: utf-8 -*-
"""同行监控受控代理：供应商 Key 只留在后端，渲染层经此转发抖音数据与对话请求。"""
from __future__ import annotations

import logging
import time
from typing import Any, NoReturn, Optional, Tuple

import httpx
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from api.auth import require_access_token
from relay_config import (
    get_api_key,
    get_base_url,
    has_illegal_secret_chars,
    normalize_base_url,
    redact_secret,
)

logger = logging.getLogger("video2.relay-proxy")

router = APIRouter(prefix="/api/v1", tags=["relay-proxy"])

# 同行监控用到的供应商数据接口；白名单以外的路径一律拒绝。
DATA_WORKS_PATH = "/v1/data/douyin/account/works"
DATA_BATCH_WORKS_PATH = "/v1/data/douyin/accounts/works"
DATA_SEARCH_PATH = "/v1/data/douyin/search"
DATA_SEARCH_REALTIME_PATH = "/v1/data/douyin/search/realtime"
DATA_WORK_DETAIL_PATH = "/v1/data/douyin/work/detail"
DATA_PATH_ALLOWLIST = frozenset({
    DATA_WORKS_PATH,
    DATA_BATCH_WORKS_PATH,
    DATA_SEARCH_PATH,
    DATA_SEARCH_REALTIME_PATH,
    DATA_WORK_DETAIL_PATH,
})
CHAT_PATH = "/v1/chat/completions"
DATA_TIMEOUT = httpx.Timeout(connect=10.0, read=40.0, write=30.0, pool=10.0)
# 批量同步一次最多 20 个账号，上游耗时明显更长。
BATCH_DATA_TIMEOUT = httpx.Timeout(connect=10.0, read=150.0, write=30.0, pool=10.0)
CHAT_TIMEOUT = httpx.Timeout(connect=10.0, read=100.0, write=30.0, pool=10.0)

# 转发上限：这些接口按次计费，能花多少由后端兜底，不交给调用方决定。
ACCOUNT_KEYS = ("unique_id", "platform_uid", "short_id")
MAX_PAGE_SIZE = 50
MAX_PAGES = 50
MAX_BATCH_ACCOUNTS = 20
MAX_KEYWORD_LEN = 100
SEARCH_SORTS = ("like", "general")
SEARCH_DAYS = (0, 7, 30, 90)
DATA_FIELD_ALLOWLIST = {
    DATA_WORKS_PATH: frozenset(ACCOUNT_KEYS) | {"max", "page"},
    DATA_BATCH_WORKS_PATH: frozenset({"accounts", "max"}),
    DATA_SEARCH_PATH: frozenset({"keyword"}),
    DATA_SEARCH_REALTIME_PATH: frozenset({"keyword", "sort", "days"}),
    DATA_WORK_DETAIL_PATH: frozenset({"work_id", "work_url"}),
}
CHAT_ALLOWED_FIELDS = frozenset({"model", "messages", "temperature", "top_p", "max_tokens", "stream"})
CHAT_ROLES = ("system", "user", "assistant")
MAX_CHAT_MESSAGES = 20
MAX_MESSAGE_CHARS = 20000
MAX_MODEL_LEN = 200
MAX_TOKENS_LIMIT = 8192


class RelayDataRequest(BaseModel):
    path: str = Field(min_length=1, max_length=200)
    payload: dict = Field(default_factory=dict)


class RelayChatRequest(BaseModel):
    body: dict


def _reject(detail: str) -> NoReturn:
    raise HTTPException(status_code=400, detail=detail)


def _active_target() -> Tuple[str, str]:
    # 与 relay_client 一致：允许根地址或 OpenAI 风格的 /v1 地址。
    base = normalize_base_url(get_base_url())
    if not base:
        raise HTTPException(status_code=400, detail="请先在「设置 → 供应商与模型」保存供应商地址")
    api_key = str(get_api_key() or "").strip()
    if not api_key:
        raise HTTPException(status_code=400, detail="请先在「设置 → 供应商与模型」保存供应商 API Key")
    # 含空格、换行或中文的 Key 放不进请求头，发出去只会得到一条带 Key 的报错。
    if has_illegal_secret_chars(api_key):
        raise HTTPException(status_code=400, detail="供应商 API Key 里含有空格、换行或中文，请在「设置 → 供应商与模型」重新保存")
    if not base.startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="供应商地址必须以 http:// 或 https:// 开头")
    return base, api_key


def _network_reason(exc: httpx.HTTPError) -> str:
    # 异常文字可能带出请求头内容，一律不外传，只按异常类型给固定文案。
    if isinstance(exc, httpx.TimeoutException):
        return "连接供应商超时，请稍后重试"
    if isinstance(exc, httpx.ConnectError):
        return "无法连接供应商，请检查网络或供应商地址"
    return "连接供应商失败，请稍后重试"


def _check_text(payload: dict, field: str, max_len: int, *, required: bool = False) -> None:
    value = payload.get(field)
    if value is None or value == "":
        if required:
            _reject(f"缺少 {field}")
        return
    if not isinstance(value, str) or len(value) > max_len:
        _reject(f"{field} 格式不正确")


def _check_int(payload: dict, field: str, low: int, high: int) -> None:
    value = payload.get(field)
    if value is None:
        return
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        _reject(f"{field} 超出允许范围")


def _check_choice(payload: dict, field: str, options: Tuple[Any, ...]) -> None:
    value = payload.get(field)
    if value is not None and (isinstance(value, bool) or value not in options):
        _reject(f"{field} 超出允许范围")


def _check_account_input(item: Any) -> None:
    if not isinstance(item, dict):
        _reject("账号参数格式不正确")
    for key, value in item.items():
        if key not in ACCOUNT_KEYS or not isinstance(value, str) or not 1 <= len(value) <= 64:
            _reject("账号参数格式不正确")


def _check_data_payload(path: str, payload: dict) -> None:
    """每个接口只放行客户端会用到的字段和取值，其余一律拒绝，不转发给供应商。"""
    allowed = DATA_FIELD_ALLOWLIST[path]
    for key in payload:
        if key not in allowed:
            _reject("数据接口请求里有不支持的字段")
    if path in (DATA_WORKS_PATH, DATA_BATCH_WORKS_PATH):
        _check_int(payload, "max", 1, MAX_PAGE_SIZE)
    if path == DATA_WORKS_PATH:
        _check_int(payload, "page", 1, MAX_PAGES)
        # 翻页参数上面已经查过，这里只看账号标识。
        _check_account_input({key: payload[key] for key in ACCOUNT_KEYS if key in payload})
        if not any(payload.get(key) for key in ACCOUNT_KEYS):
            _reject("缺少账号标识")
    elif path == DATA_BATCH_WORKS_PATH:
        accounts = payload.get("accounts")
        if not isinstance(accounts, list) or not 1 <= len(accounts) <= MAX_BATCH_ACCOUNTS:
            _reject("批量账号数量超出允许范围")
        for item in accounts:
            _check_account_input(item)
    elif path in (DATA_SEARCH_PATH, DATA_SEARCH_REALTIME_PATH):
        _check_text(payload, "keyword", MAX_KEYWORD_LEN, required=True)
        if path == DATA_SEARCH_REALTIME_PATH:
            _check_choice(payload, "sort", SEARCH_SORTS)
            _check_choice(payload, "days", SEARCH_DAYS)
    else:
        if not payload.get("work_id") and not payload.get("work_url"):
            _reject("缺少作品标识")
        _check_text(payload, "work_id", 32)
        _check_text(payload, "work_url", 500)


def _check_chat_body(body: dict) -> None:
    """对话只放行校对/改写用到的几个参数，并限制条数和长度。"""
    for key in body:
        if key not in CHAT_ALLOWED_FIELDS:
            _reject("对话请求里有不支持的字段或参数")
    model = body.get("model")
    if model is None or (isinstance(model, str) and not model.strip()):
        _reject("缺少对话模型")
    if not isinstance(model, str) or len(model) > MAX_MODEL_LEN:
        _reject("对话模型名不正确")
    if body.get("stream"):
        _reject("不支持流式对话")
    messages = body.get("messages")
    if not isinstance(messages, list) or not messages:
        _reject("缺少对话内容")
    if len(messages) > MAX_CHAT_MESSAGES:
        _reject("对话内容条数超出允许范围")
    for message in messages:
        if (
            not isinstance(message, dict)
            or set(message) - {"role", "content"}
            or message.get("role") not in CHAT_ROLES
            or not isinstance(message.get("content"), str)
            or len(message["content"]) > MAX_MESSAGE_CHARS
        ):
            _reject("对话内容格式不正确")
    for field, low, high in (("temperature", 0.0, 2.0), ("top_p", 0.0, 1.0)):
        value = body.get(field)
        if value is not None and (
            isinstance(value, bool) or not isinstance(value, (int, float)) or not low <= value <= high
        ):
            _reject("对话参数超出允许范围")
    tokens = body.get("max_tokens")
    if tokens is not None and (
        isinstance(tokens, bool) or not isinstance(tokens, int) or not 1 <= tokens <= MAX_TOKENS_LIMIT
    ):
        _reject("对话参数超出允许范围")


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
        # 只记异常类型：异常文字可能带出请求头里的 Key。
        logger.warning("relay proxy failed path=%s error_type=%s", path, type(exc).__name__)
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
        # 上游报错体可能回显请求内容，写日志前先把 Key 换成星号。
        logger.warning(
            "relay proxy upstream error path=%s status=%s body=%s",
            path,
            response.status_code,
            redact_secret(str(body), api_key)[:300],
        )
    return {"status": response.status_code, "body": body}


@router.post("/relay/data", dependencies=[Depends(require_access_token)])
async def relay_data(request: RelayDataRequest):
    path = str(request.path or "").strip()
    if path not in DATA_PATH_ALLOWLIST:
        raise HTTPException(status_code=400, detail="不允许的数据接口路径")
    payload = dict(request.payload or {})
    _check_data_payload(path, payload)
    timeout = BATCH_DATA_TIMEOUT if path == DATA_BATCH_WORKS_PATH else DATA_TIMEOUT
    return await _post_upstream(path, payload, timeout)


@router.post("/relay/chat", dependencies=[Depends(require_access_token)])
async def relay_chat(request: RelayChatRequest):
    body = dict(request.body or {})
    _check_chat_body(body)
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
