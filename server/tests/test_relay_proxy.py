# -*- coding: utf-8 -*-
"""同行监控受控代理：白名单、鉴权、转发上限、状态码与响应体透传（不访问真实网络，不消耗供应商额度）。"""
from __future__ import annotations

import json
import os
import tempfile

os.environ["VIDEO2_ACCESS_TOKEN"] = "test-token"
os.environ["RELAY_API_KEY"] = "test-relay-key"
os.environ["RELAY_BASE_URL"] = "https://relay.invalid"
os.environ["VIDEO2_DATA_DIR"] = tempfile.mkdtemp(prefix="video2-test-proxy-")

import httpx
import pytest
import relay_config
from api import relay_proxy
from fastapi.testclient import TestClient

from main import app

HEADERS = {"Authorization": "Bearer test-token"}
BASE = "https://relay.test"
KEY = "sk-test"
REAL_ASYNC_CLIENT = httpx.AsyncClient
CHAT_BODY = {"model": "deepseek-chat", "messages": [{"role": "user", "content": "x"}]}


def _use_provider(monkeypatch, base_url: str = f"{BASE}/v1/", api_key: str = KEY):
    """把当前供应商指到测试地址；地址故意带 /v1，验证转发前会归一化。"""
    for module in (relay_config, relay_proxy):
        monkeypatch.setattr(module, "get_base_url", lambda: base_url)
        monkeypatch.setattr(module, "get_api_key", lambda: api_key)


def _mock_upstream(monkeypatch, handler):
    """把代理发出的 httpx 请求交给 handler，不访问真实网络。始终基于真实的 AsyncClient，重复调用互不干扰。"""
    def post_only(request: httpx.Request) -> httpx.Response:
        # 服务启动时的模型目录刷新也会经过这里，那不是被测对象，直接回空。
        if request.method != "POST":
            return httpx.Response(200, json={})
        return handler(request)

    def async_client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(post_only)
        return REAL_ASYNC_CLIENT(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", async_client_factory)


@pytest.fixture(autouse=True)
def _no_real_network(monkeypatch):
    """本文件的测试一律不访问真实网络：服务启动时的模型目录刷新也会被拦下。"""
    _mock_upstream(monkeypatch, lambda request: httpx.Response(200, json={}))


def _capture_warnings(monkeypatch):
    """记下代理模块写出的告警日志原文。"""
    seen = []
    original = relay_proxy.logger.warning

    def warning(message, *args, **kwargs):
        seen.append(message % args if args else message)
        original(message, *args, **kwargs)

    monkeypatch.setattr(relay_proxy.logger, "warning", warning)
    return seen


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
        seen.append(request.url.path)
        return httpx.Response(200, json={})

    _use_provider(monkeypatch)
    _mock_upstream(monkeypatch, handler)
    search = {"path": "/v1/data/douyin/search", "payload": {"keyword": "x"}}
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
        assert client.post("/api/v1/relay/data", json=search, headers=HEADERS).status_code == 200
        assert client.post("/api/v1/relay/data", json=search).status_code == 401
    assert seen == ["/v1/data/douyin/search"]


def test_relay_data_bounds_the_payload(monkeypatch):
    forwarded = []

    def handler(request: httpx.Request) -> httpx.Response:
        forwarded.append((request.url.path, json.loads(request.content.decode("utf-8"))))
        return httpx.Response(200, json={})

    _use_provider(monkeypatch)
    _mock_upstream(monkeypatch, handler)
    works = "/v1/data/douyin/account/works"
    batch = "/v1/data/douyin/accounts/works"
    search = "/v1/data/douyin/search"
    realtime = "/v1/data/douyin/search/realtime"
    detail = "/v1/data/douyin/work/detail"
    rejected = [
        (works, {}),
        (works, {"unique_id": "a", "max": 51}),
        (works, {"unique_id": "a", "max": 0}),
        (works, {"unique_id": "a", "page": 51}),
        (works, {"unique_id": "a", "page": "2"}),
        (works, {"unique_id": 123}),
        (works, {"unique_id": "a", "cursor": "x"}),
        (batch, {"accounts": []}),
        (batch, {"accounts": "a"}),
        (batch, {"accounts": ["a"]}),
        (batch, {"accounts": [{"unique_id": "a"}] * 21}),
        (batch, {"accounts": [{"unique_id": "a", "token": "x"}]}),
        (search, {}),
        (search, {"keyword": "x" * 101}),
        (search, {"keyword": "x", "days": 7}),
        (realtime, {"keyword": "x", "sort": "hot"}),
        (realtime, {"keyword": "x", "days": 3}),
        (detail, {}),
        (detail, {"work_url": "https://" + "a" * 500}),
    ]
    accepted = [
        (works, {"unique_id": "a", "max": 50, "page": 50}),
        (batch, {"accounts": [{"unique_id": "a"}] * 20, "max": 50}),
        (realtime, {"keyword": "爆款", "sort": "general", "days": 30}),
        (detail, {"work_url": "https://v.douyin.com/abc/"}),
    ]
    with TestClient(app) as client:
        for path, payload in rejected:
            response = client.post(
                "/api/v1/relay/data", json={"path": path, "payload": payload}, headers=HEADERS
            )
            assert response.status_code == 400, (path, payload)
        # 被拒绝的请求一条都不能到上游。
        assert forwarded == []
        for path, payload in accepted:
            response = client.post(
                "/api/v1/relay/data", json={"path": path, "payload": payload}, headers=HEADERS
            )
            assert response.status_code == 200, (path, payload)
    assert forwarded == accepted


def test_relay_data_requires_key(monkeypatch):
    _use_provider(monkeypatch, api_key="")
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/relay/data",
            json={"path": "/v1/data/douyin/work/detail", "payload": {"work_id": "7412345678901234567"}},
            headers=HEADERS,
        )
        assert response.status_code == 400
        assert "API Key" in response.json()["detail"]


def test_relay_data_reports_unusable_provider_settings(monkeypatch):
    search = {"path": "/v1/data/douyin/search", "payload": {"keyword": "x"}}
    _use_provider(monkeypatch, base_url="", api_key=KEY)
    with TestClient(app) as client:
        no_base = client.post("/api/v1/relay/data", json=search, headers=HEADERS)
    assert no_base.status_code == 400
    assert "供应商地址" in no_base.json()["detail"]
    _use_provider(monkeypatch, base_url="ftp://relay.test", api_key=KEY)
    with TestClient(app) as client:
        bad_scheme = client.post("/api/v1/relay/data", json=search, headers=HEADERS)
    assert bad_scheme.status_code == 400
    assert "http://" in bad_scheme.json()["detail"]


def test_relay_data_rejects_key_with_control_characters(monkeypatch):
    forwarded = []

    def handler(request: httpx.Request) -> httpx.Response:
        forwarded.append(request.url.path)
        return httpx.Response(200, json={})

    # 以前存进库里的 Key 可能夹着换行：发出去只会得到一条带 Key 的报错，这里直接拦下。
    _use_provider(monkeypatch, api_key=f"{KEY}\ninjected")
    _mock_upstream(monkeypatch, handler)
    with TestClient(app) as client:
        for url, body in (
            ("/api/v1/relay/data", {"path": "/v1/data/douyin/search", "payload": {"keyword": "x"}}),
            ("/api/v1/relay/chat", {"body": CHAT_BODY}),
        ):
            response = client.post(url, json=body, headers=HEADERS)
            assert response.status_code == 400, url
            assert "重新保存" in response.json()["detail"], url
            assert KEY not in response.text
    assert forwarded == []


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


def test_relay_data_turns_non_json_upstream_response_into_empty_body(monkeypatch):
    _use_provider(monkeypatch)
    _mock_upstream(monkeypatch, lambda request: httpx.Response(502, text="<html>bad gateway</html>"))
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/relay/data",
            json={"path": "/v1/data/douyin/search", "payload": {"keyword": "x"}},
            headers=HEADERS,
        )
    # 上游的错误网页不进渲染层，只带回状态码。
    assert response.json() == {"status": 502, "body": None}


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


def test_relay_data_network_error_kinds_use_fixed_messages(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/search"):
            raise httpx.ReadTimeout("slow", request=request)
        raise httpx.RemoteProtocolError("garbled response", request=request)

    _use_provider(monkeypatch)
    _mock_upstream(monkeypatch, handler)
    with TestClient(app) as client:
        timeout = client.post(
            "/api/v1/relay/data",
            json={"path": "/v1/data/douyin/search", "payload": {"keyword": "x"}},
            headers=HEADERS,
        )
        other = client.post(
            "/api/v1/relay/data",
            json={"path": "/v1/data/douyin/work/detail", "payload": {"work_id": "abc"}},
            headers=HEADERS,
        )
    assert timeout.status_code == 502
    assert "超时" in timeout.json()["detail"]
    assert other.status_code == 502
    assert "连接供应商失败" in other.json()["detail"]
    # 异常原文不外传。
    assert "garbled" not in other.text


def test_relay_errors_never_expose_the_key(monkeypatch):
    seen = _capture_warnings(monkeypatch)

    def handler(request: httpx.Request) -> httpx.Response:
        # 模拟 Key 里混入换行时底层库的报错，以及上游把 Key 回显在报错体里。
        if request.url.path.endswith("/search"):
            raise httpx.RemoteProtocolError(f"Illegal header value b'Bearer {KEY}'", request=request)
        return httpx.Response(500, json={"error": {"message": f"rejected key {KEY}"}})

    _use_provider(monkeypatch)
    _mock_upstream(monkeypatch, handler)
    with TestClient(app) as client:
        failed = client.post(
            "/api/v1/relay/data",
            json={"path": "/v1/data/douyin/search", "payload": {"keyword": "x"}},
            headers=HEADERS,
        )
        echoed = client.post(
            "/api/v1/relay/data",
            json={"path": "/v1/data/douyin/work/detail", "payload": {"work_id": "abc"}},
            headers=HEADERS,
        )
    assert failed.status_code == 502
    assert "连接供应商失败" in failed.json()["detail"]
    assert echoed.status_code == 200
    assert echoed.json()["status"] == 500
    # 返回给界面的文字和写进日志的文字里都不能出现 Key。
    assert KEY not in failed.text
    assert seen, "应当写了两条告警日志"
    assert all(KEY not in line for line in seen), seen
    assert any("error_type=RemoteProtocolError" in line for line in seen)
    assert any("rejected key ***" in line for line in seen)


def test_relay_chat_validates_body():
    with TestClient(app) as client:
        streaming = client.post(
            "/api/v1/relay/chat",
            json={"body": {**CHAT_BODY, "stream": True}},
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


def test_relay_chat_bounds_the_body(monkeypatch):
    forwarded = []

    def handler(request: httpx.Request) -> httpx.Response:
        forwarded.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(200, json={"choices": []})

    _use_provider(monkeypatch)
    _mock_upstream(monkeypatch, handler)
    one_message = {"role": "user", "content": "x"}
    rejected = [
        {**CHAT_BODY, "tools": [{"type": "function"}]},
        {**CHAT_BODY, "n": 5},
        {**CHAT_BODY, "model": "m" * 201},
        {**CHAT_BODY, "model": 123},
        {**CHAT_BODY, "messages": [one_message] * 21},
        {**CHAT_BODY, "messages": [{"role": "tool", "content": "x"}]},
        {**CHAT_BODY, "messages": [{"role": "user", "content": "x", "name": "extra"}]},
        {**CHAT_BODY, "messages": [{"role": "user", "content": 5}]},
        {**CHAT_BODY, "messages": [{"role": "user", "content": "x" * 20001}]},
        {**CHAT_BODY, "temperature": 3},
        {**CHAT_BODY, "top_p": 1.5},
        {**CHAT_BODY, "max_tokens": 100000},
    ]
    accepted = {**CHAT_BODY, "temperature": 1.5, "top_p": 0.9, "max_tokens": 4096, "stream": False}
    with TestClient(app) as client:
        for body in rejected:
            response = client.post("/api/v1/relay/chat", json={"body": body}, headers=HEADERS)
            assert response.status_code == 400, body
        assert forwarded == []
        response = client.post("/api/v1/relay/chat", json={"body": accepted}, headers=HEADERS)
    assert response.status_code == 200
    assert forwarded == [accepted]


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
