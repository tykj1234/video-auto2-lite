# -*- coding: utf-8 -*-
"""默认中转余额查询：白名单、解析、429 缓存回退。"""
from __future__ import annotations

import asyncio

import httpx

from default_relay import is_default_relay
from relay_balance import fetch_balance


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
