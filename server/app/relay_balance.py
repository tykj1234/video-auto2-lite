# -*- coding: utf-8 -*-
"""默认中转余额查询与兑换码充值（GET /v1/balance、POST /v1/redeem）。

只有 VideoAuto2默认（newapi + 默认地址白名单）才允许请求；其他供应商直接返回
supported=false，绝不把它们的 Key 发到默认中转。
"""
from __future__ import annotations

import hashlib
import threading
import time
from typing import Optional

import httpx

from default_relay import is_default_relay
from relay_config import get_api_key, get_base_url, get_provider_type, redact_secret

CACHE_TTL_SECONDS = 5 * 60
_LOCK = threading.RLock()
_CACHE: dict[str, dict] = {}


def _cache_key(base_url: str, api_key: str) -> str:
    raw = f"{base_url.rstrip('/')}\n{api_key}".encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:20]


def _error(
    code: str,
    message: str,
    *,
    retry_after: Optional[float] = None,
) -> dict:
    return {
        "code": code,
        "message": message,
        "retry_after": retry_after,
    }


def _supported_false() -> dict:
    return {
        "supported": False,
        "ok": False,
        "balance": None,
        "cached": False,
        "stale": False,
        "warning": None,
        "error": _error(
            "not_default_relay",
            "仅 VideoAuto2默认 供应商支持余额查询",
        ),
    }


def _extract_error(response: httpx.Response) -> tuple[str, str]:
    try:
        payload = response.json()
    except ValueError:
        return "", (response.text or "").strip()[:200]
    error = payload.get("error") if isinstance(payload, dict) else None
    if isinstance(error, dict):
        return (
            str(error.get("code") or "").strip(),
            str(error.get("message") or "").strip(),
        )
    return "", ""


def _human_error(status: int, code: str, message: str) -> str:
    low = code.lower()
    mapping = {
        "invalid_api_key": "API Key 无效或不存在",
        "tenant_suspended": "租户已停用，请联系管理员",
        "key_pending": "API Key 待审核",
        "key_disabled": "API Key 已禁用",
        "key_expired": "API Key 已过期",
        "ip_not_allowed": "当前 IP 不在 Key 白名单",
        "region_mismatch": "当前地区被 Key 限制",
        "rate_limit_exceeded": "余额查询过于频繁",
        "internal_error": "余额暂不可用",
    }
    if low in mapping:
        return mapping[low]
    if message:
        return message
    if status >= 500:
        return "余额暂不可用"
    return f"余额查询失败（HTTP {status}）"


def _human_redeem_error(status: int, code: str, message: str) -> str:
    low = code.lower()
    mapping = {
        "invalid_code": "兑换码无效、已使用或已过期",
        "invalid_request": "请输入正确的兑换码",
        "invalid_api_key": "API Key 无效或不存在",
        "tenant_suspended": "租户已停用，请联系管理员",
        "key_pending": "API Key 待审核",
        "key_disabled": "API Key 已禁用",
        "key_expired": "API Key 已过期",
        "ip_not_allowed": "当前 IP 不在 Key 白名单",
        "region_mismatch": "当前地区被 Key 限制",
        "rate_limit_exceeded": "兑换操作过于频繁，请稍后再试",
        "internal_error": "充值服务暂时不可用",
    }
    if low in mapping:
        return mapping[low]
    if message:
        return message
    if status >= 500:
        return "充值服务暂时不可用"
    return f"充值失败（HTTP {status}）"


def _redeem_result(
    *,
    supported: bool,
    ok: bool,
    redemption: Optional[dict] = None,
    error: Optional[dict] = None,
) -> dict:
    return {
        "supported": supported,
        "ok": ok,
        "redemption": redemption,
        "error": error,
    }


def _retry_after(response: httpx.Response) -> Optional[float]:
    raw = response.headers.get("retry-after") or ""
    try:
        return max(0.0, float(raw))
    except ValueError:
        return None


async def fetch_balance(*, force: bool = False) -> dict:
    base = get_base_url().rstrip("/")
    provider_type = get_provider_type()
    if not is_default_relay(provider_type, base):
        return _supported_false()

    api_key = get_api_key()
    if not api_key:
        return {
            "supported": True,
            "ok": False,
            "balance": None,
            "cached": False,
            "stale": False,
            "warning": None,
            "error": _error("missing_api_key", "请先填写默认中转的 API Key"),
        }

    cache_key = _cache_key(base, api_key)
    now = time.time()
    with _LOCK:
        cached = _CACHE.get(cache_key)
    cached_balance = cached.get("balance") if isinstance(cached, dict) else None
    cached_at = float(cached.get("at") or 0) if isinstance(cached, dict) else 0.0
    fresh = bool(cached_balance) and (now - cached_at) < CACHE_TTL_SECONDS
    if fresh and not force:
        return {
            "supported": True,
            "ok": True,
            "balance": cached_balance,
            "cached": True,
            "stale": False,
            "warning": None,
            "error": None,
        }

    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(10.0)) as client:
            response = await client.get(
                f"{base}/v1/balance",
                headers={"Authorization": f"Bearer {api_key}"},
            )
    except httpx.HTTPError as exc:
        # 异常文字可能带出请求头里的 Key，打码后再拼进提示。
        return {
            "supported": True,
            "ok": False,
            "balance": None,
            "cached": False,
            "stale": False,
            "warning": None,
            "error": _error(
                "balance_unavailable", f"余额暂不可用：{redact_secret(exc, api_key)}"
            ),
        }

    if response.status_code == 200:
        try:
            payload = response.json()
        except ValueError:
            return {
                "supported": True,
                "ok": False,
                "balance": None,
                "cached": False,
                "stale": False,
                "warning": None,
                "error": _error("invalid_response", "余额接口返回的不是合法 JSON"),
            }
        if not isinstance(payload, dict):
            return {
                "supported": True,
                "ok": False,
                "balance": None,
                "cached": False,
                "stale": False,
                "warning": None,
                "error": _error("invalid_response", "余额接口返回格式不正确"),
            }
        with _LOCK:
            _CACHE[cache_key] = {"at": now, "balance": payload}
        return {
            "supported": True,
            "ok": True,
            "balance": payload,
            "cached": False,
            "stale": False,
            "warning": None,
            "error": None,
        }

    code, message = _extract_error(response)
    human = _human_error(response.status_code, code, message)
    retry_after = _retry_after(response)

    if response.status_code == 429 and cached_balance:
        return {
            "supported": True,
            "ok": True,
            "balance": cached_balance,
            "cached": True,
            "stale": True,
            "warning": f"{human}，显示上次查询结果",
            "error": _error("rate_limit_exceeded", human, retry_after=retry_after),
        }

    return {
        "supported": True,
        "ok": False,
        "balance": None,
        "cached": False,
        "stale": False,
        "warning": None,
        "error": _error(
            code or ("rate_limit_exceeded" if response.status_code == 429 else "balance_unavailable"),
            human,
            retry_after=retry_after,
        ),
    }


async def redeem_code(code: str) -> dict:
    base = get_base_url().rstrip("/")
    provider_type = get_provider_type()
    if not is_default_relay(provider_type, base):
        return _redeem_result(
            supported=False,
            ok=False,
            error=_error("not_default_relay", "仅卧龙AI默认供应商支持兑换码充值"),
        )

    api_key = get_api_key()
    if not api_key:
        return _redeem_result(
            supported=True,
            ok=False,
            error=_error("missing_api_key", "请先填写默认供应商的 API Key"),
        )

    value = str(code or "").strip()
    if not value:
        return _redeem_result(
            supported=True,
            ok=False,
            error=_error("invalid_request", "请输入兑换码"),
        )

    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(15.0)) as client:
            response = await client.post(
                f"{base}/v1/redeem",
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
                json={"code": value},
            )
    except httpx.TimeoutException:
        return _redeem_result(
            supported=True,
            ok=False,
            error=_error("redeem_timeout", "充值请求超时，请先刷新余额确认是否到账，不要重复提交"),
        )
    except httpx.HTTPError as exc:
        return _redeem_result(
            supported=True,
            ok=False,
            error=_error(
                "redeem_unavailable",
                f"充值服务暂时不可用：{redact_secret(exc, api_key)}",
            ),
        )

    if response.status_code == 200:
        try:
            payload = response.json()
        except ValueError:
            return _redeem_result(
                supported=True,
                ok=False,
                error=_error("invalid_response", "充值接口返回的不是合法 JSON"),
            )
        if not isinstance(payload, dict):
            return _redeem_result(
                supported=True,
                ok=False,
                error=_error("invalid_response", "充值接口返回格式不正确"),
            )
        # 兑换成功后清掉余额缓存，避免紧接着查询还显示旧余额。
        with _LOCK:
            _CACHE.pop(_cache_key(base, api_key), None)
        return _redeem_result(supported=True, ok=True, redemption=payload)

    err_code, message = _extract_error(response)
    human = _human_redeem_error(response.status_code, err_code, message)
    retry_after = _retry_after(response)
    return _redeem_result(
        supported=True,
        ok=False,
        error=_error(
            err_code or ("rate_limit_exceeded" if response.status_code == 429 else "redeem_failed"),
            human,
            retry_after=retry_after,
        ),
    )
