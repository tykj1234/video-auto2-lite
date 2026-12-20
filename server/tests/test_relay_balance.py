# -*- coding: utf-8 -*-
"""默认中转余额查询：白名单、解析、429 缓存回退。"""
from __future__ import annotations

import asyncio

import httpx

from default_relay import is_default_relay
from relay_balance import fetch_balance, redeem_code


def test_default_relay_whitelist():
    assert is_default_relay("newapi", "https://122.51.215.66")
    assert is_default_relay("newapi", "https://122.51.215.66/")
    assert not is_default_relay("generic", "https://122.51.215.66")
    assert not is_default_relay("newapi", "https://other.example")


def test_balance_hidden_for_other_provider(monkeypatch):
    monkeypatch.setattr("relay_balance.get_base_url", lambda: "https://other.example")
    monkeypatch.setattr("relay_balance.get_api_key", lambda: "sk-other")
    monkeypatch.setattr("relay_balance.get_provider_type", lambda: "newapi")
    result = asyncio.run(fetch_balance())
    assert result["supported"] is False
    assert result["balance"] is None


def test_balance_200_and_429_stale_cache(monkeypatch):
    from relay_balance import _CACHE

    _CACHE.clear()
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] == 1:
            return httpx.Response(
                200,
                json={
                    "object": "balance",
                    "service": "api-relay",
                    "currency": "CNY",
                    "balance": 20.0,
                    "available": 20.0,
                    "key_available": 20.0,
                },
            )
        return httpx.Response(
            429,
            json={"error": {"code": "rate_limit_exceeded", "message": "too many"}},
            headers={"Retry-After": "1"},
        )

    real_async_client = httpx.AsyncClient

    def async_client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_async_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", async_client_factory)
    monkeypatch.setattr("relay_balance.get_base_url", lambda: "https://122.51.215.66")
    monkeypatch.setattr("relay_balance.get_api_key", lambda: "sk-test")
    monkeypatch.setattr("relay_balance.get_provider_type", lambda: "newapi")

    first = asyncio.run(fetch_balance())
    assert first["ok"] is True
    assert first["balance"]["key_available"] == 20.0
    assert first["cached"] is False

    second = asyncio.run(fetch_balance(force=True))
    assert second["ok"] is True
    assert second["balance"]["key_available"] == 20.0
    assert second["stale"] is True
    assert second["error"]["code"] == "rate_limit_exceeded"
    assert second["error"]["retry_after"] == 1.0


def test_redeem_hidden_for_other_provider(monkeypatch):
    monkeypatch.setattr("relay_balance.get_base_url", lambda: "https://other.example")
    monkeypatch.setattr("relay_balance.get_api_key", lambda: "sk-other")
    monkeypatch.setattr("relay_balance.get_provider_type", lambda: "newapi")
    result = asyncio.run(redeem_code("RC-123"))
    assert result["supported"] is False
    assert result["ok"] is False
    assert result["redemption"] is None
    assert result["error"]["code"] == "not_default_relay"


def test_redeem_missing_key_and_empty_code(monkeypatch):
    monkeypatch.setattr("relay_balance.get_base_url", lambda: "https://122.51.215.66")
    monkeypatch.setattr("relay_balance.get_provider_type", lambda: "newapi")
    monkeypatch.setattr("relay_balance.get_api_key", lambda: "")
    missing = asyncio.run(redeem_code("RC-123"))
    assert missing["ok"] is False
    assert missing["error"]["code"] == "missing_api_key"

    monkeypatch.setattr("relay_balance.get_api_key", lambda: "sk-test")
    empty = asyncio.run(redeem_code("   "))
    assert empty["ok"] is False
    assert empty["error"]["code"] == "invalid_request"


def test_redeem_success_posts_code_and_clears_balance_cache(monkeypatch):
    from relay_balance import _CACHE, _cache_key

    base = "https://122.51.215.66"
    key = "sk-test"
    cache_key = _cache_key(base, key)
    _CACHE[cache_key] = {"at": 0, "balance": {"balance": 1.0}}
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["path"] = request.url.path
        seen["auth"] = request.headers.get("authorization")
        seen["body"] = request.content.decode("utf-8")
        return httpx.Response(
            200,
            json={
                "object": "redemption",
                "service": "api-relay",
                "currency": "CNY",
                "amount_cents": 1000,
                "amount": 10.0,
                "balance_cents": 2000,
                "balance": 20.0,
                "available_cents": 2000,
                "available": 20.0,
            },
        )

    real_async_client = httpx.AsyncClient

    def async_client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_async_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", async_client_factory)
    monkeypatch.setattr("relay_balance.get_base_url", lambda: base)
    monkeypatch.setattr("relay_balance.get_api_key", lambda: key)
    monkeypatch.setattr("relay_balance.get_provider_type", lambda: "newapi")

    result = asyncio.run(redeem_code(" RC-TEST "))

    assert result["supported"] is True
    assert result["ok"] is True
    assert result["redemption"]["amount"] == 10.0
    assert result["redemption"]["balance"] == 20.0
    assert seen["path"] == "/v1/redeem"
    assert seen["auth"] == f"Bearer {key}"
    assert '"code":"RC-TEST"' in seen["body"]
    assert cache_key not in _CACHE


def test_redeem_invalid_code_and_rate_limit(monkeypatch):
    responses = [
        httpx.Response(
            400,
            json={
                "error": {
                    "code": "invalid_code",
                    "message": "Invalid, used, or expired redemption code",
                }
            },
        ),
        httpx.Response(
            429,
            json={"error": {"code": "rate_limit_exceeded", "message": "Too many redemption attempts"}},
            headers={"Retry-After": "1"},
        ),
    ]
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        response = responses[calls["n"]]
        calls["n"] += 1
        return response

    real_async_client = httpx.AsyncClient

    def async_client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_async_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", async_client_factory)
    monkeypatch.setattr("relay_balance.get_base_url", lambda: "https://122.51.215.66")
    monkeypatch.setattr("relay_balance.get_api_key", lambda: "sk-test")
    monkeypatch.setattr("relay_balance.get_provider_type", lambda: "newapi")

    invalid = asyncio.run(redeem_code("RC-BAD"))
    assert invalid["ok"] is False
    assert invalid["error"]["code"] == "invalid_code"
    assert invalid["error"]["message"] == "兑换码无效、已使用或已过期"

    limited = asyncio.run(redeem_code("RC-BAD"))
    assert limited["ok"] is False
    assert limited["error"]["code"] == "rate_limit_exceeded"
    assert limited["error"]["retry_after"] == 1.0


def test_redeem_timeout_is_unknown_result(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    real_async_client = httpx.AsyncClient

    def async_client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_async_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", async_client_factory)
    monkeypatch.setattr("relay_balance.get_base_url", lambda: "https://122.51.215.66")
    monkeypatch.setattr("relay_balance.get_api_key", lambda: "sk-test")
    monkeypatch.setattr("relay_balance.get_provider_type", lambda: "newapi")

    result = asyncio.run(redeem_code("RC-TEST"))
    assert result["ok"] is False
    assert result["error"]["code"] == "redeem_timeout"
    assert "不要重复提交" in result["error"]["message"]
