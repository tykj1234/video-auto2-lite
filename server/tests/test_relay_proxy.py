# -*- coding: utf-8 -*-
"""同行监控受控代理：白名单、鉴权、状态码与响应体透传（不消耗供应商额度）。"""
from __future__ import annotations

import json
import os
import tempfile

os.environ["VIDEO2_ACCESS_TOKEN"] = "test-token"
os.environ["RELAY_API_KEY"] = "test-relay-key"
os.environ["VIDEO2_DATA_DIR"] = tempfile.mkdtemp(prefix="video2-test-proxy-")

import httpx
import relay_config
from api import relay_proxy
from fastapi.testclient import TestClient

from main import app

HEADERS = {"Authorization": "Bearer test-token"}
BASE = "https://relay.test"
KEY = "sk-test"


def _use_provider(monkeypatch, base_url: str = f"{BASE}/v1/", api_key: str = KEY):
    """把当前供应商指到测试地址；地址故意带 /v1，验证转发前会归一化。"""
    for module in (relay_config, relay_proxy):
        monkeypatch.setattr(module, "get_base_url", lambda: base_url)
        monkeypatch.setattr(module, "get_api_key", lambda: api_key)


def _mock_upstream(monkeypatch, handler):
    """把代理发出的 httpx 请求交给 handler，不访问真实网络。"""
    real_async_client = httpx.AsyncClient

    def async_client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_async_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", async_client_factory)


def test_relay_catalog_requires_token():
    with TestClient(app) as client:
        assert client.get("/api/v1/relay/catalog").status_code == 401
        response = client.get("/api/v1/relay/catalog", headers=HEADERS)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"


def test_relay_catalog_returns_cached_models(monkeypatch):
    from model_catalog import save_catalog_result

    _use_provider(monkeypatch, BASE, "catalog-key")
    save_catalog_result(
        BASE,
        "catalog-key",
        {
            "models": [
                {
                    "id": "deepseek-chat",
                    "is_video": False,
                    "pricing": {"mode": "token", "currency": "CNY", "price_1k": 0.002},
                }
            ],
            "catalog": {"schema_version": "1"},
        },
    )
    with TestClient(app) as client:
        response = client.get("/api/v1/relay/catalog", headers=HEADERS)
    assert response.status_code == 200
    payload = response.json()
    assert payload["base_url"] == BASE
    assert payload["has_api_key"] is True
    assert payload["models"]["deepseek-chat"]["pricing"]["price_1k"] == 0.002


def test_relay_data_rejects_unknown_path(monkeypatch):
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        # 只记录代理的转发；服务启动时的模型目录刷新也会经过这里。
        if request.method == "POST":
            seen.append(request.url.path)
        return httpx.Response(200, json={})

    _use_provider(monkeypatch)
    _mock_upstream(monkeypatch, handler)
    with TestClient(app) as client:
        for path in ("/v1/models", "/v1/data/douyin/../secret", "/v1/chat/completions"):
            response = client.post(
                "/api/v1/relay/data", json={"path": path, "payload": {}}, headers=HEADERS
            )
            assert response.status_code == 400, path
        # 空路径过不了请求体校验，同样到不了上游。
        assert client.post(
            "/api/v1/relay/data", json={"path": "", "payload": {}}, headers=HEADERS
        ).status_code == 422
        assert client.post(
            "/api/v1/relay/data", json={"path": "/v1/data/douyin/search"}, headers=HEADERS
        ).status_code == 200
        assert client.post(
            "/api/v1/relay/data", json={"path": "/v1/data/douyin/search"}
        ).status_code == 401
    assert seen == ["/v1/data/douyin/search"]


def test_relay_data_requires_key(monkeypatch):
    _use_provider(monkeypatch, api_key="")
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/relay/data",
            json={"path": "/v1/data/douyin/work/detail", "payload": {}},
            headers=HEADERS,
        )
        assert response.status_code == 400
        assert "API Key" in response.json()["detail"]


def test_relay_data_passes_through_status_and_body(monkeypatch):
    captured = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["auth"] = request.headers.get("Authorization")
        captured["json"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(
            402,
            json={"error": {"code": "insufficient_balance", "message": "余额不足"}},
        )

    _use_provider(monkeypatch)
    _mock_upstream(monkeypatch, handler)
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/relay/data",
            json={"path": "/v1/data/douyin/work/detail", "payload": {"work_id": "abc"}},
            headers=HEADERS,
        )
    # 上游报错也返回 200，状态码和响应体原样带回，由界面做文案映射。
    assert response.status_code == 200
    assert response.json() == {
        "status": 402,
        "body": {"error": {"code": "insufficient_balance", "message": "余额不足"}},
    }
    # 当前供应商填的是 /v1 结尾的地址，转发前要去掉，避免拼成 /v1/v1/…。
    assert captured["url"] == f"{BASE}/v1/data/douyin/work/detail"
    assert captured["auth"] == f"Bearer {KEY}"
    assert captured["json"] == {"work_id": "abc"}


def test_relay_data_network_error(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("boom", request=request)

    _use_provider(monkeypatch)
    _mock_upstream(monkeypatch, handler)
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/relay/data",
            json={"path": "/v1/data/douyin/search", "payload": {"keyword": "x"}},
            headers=HEADERS,
        )
    assert response.status_code == 502
    assert "无法连接供应商" in response.json()["detail"]


def test_relay_chat_validates_body():
    with TestClient(app) as client:
        streaming = client.post(
            "/api/v1/relay/chat",
            json={
                "body": {
                    "model": "deepseek-chat",
                    "messages": [{"role": "user", "content": "x"}],
                    "stream": True,
                }
            },
            headers=HEADERS,
        )
        assert streaming.status_code == 400
        assert "流式" in streaming.json()["detail"]
        no_model = client.post(
            "/api/v1/relay/chat",
            json={"body": {"messages": [{"role": "user", "content": "x"}]}},
            headers=HEADERS,
        )
        assert no_model.status_code == 400
        assert "对话模型" in no_model.json()["detail"]
        no_messages = client.post(
            "/api/v1/relay/chat",
            json={"body": {"model": "deepseek-chat", "messages": []}},
            headers=HEADERS,
        )
        assert no_messages.status_code == 400
        assert "对话内容" in no_messages.json()["detail"]
        # 不带访问令牌时先被鉴权拦下，到不了请求体校验。
        assert (
            client.post("/api/v1/relay/chat", json={"body": {"model": "m"}}).status_code == 401
        )


def test_relay_chat_forwards_body_and_returns_usage(monkeypatch):
    captured = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["auth"] = request.headers.get("Authorization")
        captured["json"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"role": "assistant", "content": "校对后的文案"}}],
                "usage": {"prompt_tokens": 120, "completion_tokens": 30, "total_tokens": 150},
            },
        )

    _use_provider(monkeypatch)
    _mock_upstream(monkeypatch, handler)
    body = {
        "model": "deepseek-chat",
        "messages": [
            {"role": "system", "content": "s"},
            {"role": "user", "content": "u"},
        ],
        "temperature": 0.2,
        "stream": False,
    }
    with TestClient(app) as client:
        response = client.post("/api/v1/relay/chat", json={"body": body}, headers=HEADERS)
    assert response.status_code == 200
    payload = response.json()
    assert payload["status"] == 200
    assert payload["body"]["usage"]["total_tokens"] == 150
    assert captured["url"] == f"{BASE}/v1/chat/completions"
    assert captured["auth"] == f"Bearer {KEY}"
    assert captured["json"] == body
