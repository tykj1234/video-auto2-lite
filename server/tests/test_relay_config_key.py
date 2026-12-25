# -*- coding: utf-8 -*-
"""供应商 API Key 的保存与读取规则：夹着空格、换行或中文的 Key 不入库、不使用，报错和日志里不出现 Key（不访问真实网络）。"""
from __future__ import annotations

import asyncio
import copy
import json
import os
import tempfile
from types import SimpleNamespace

os.environ["VIDEO2_ACCESS_TOKEN"] = "test-token"
os.environ["RELAY_API_KEY"] = "test-relay-key"
os.environ["RELAY_BASE_URL"] = "https://relay.invalid"
os.environ["VIDEO2_DATA_DIR"] = tempfile.mkdtemp(prefix="video2-test-key-")

import httpx
import pytest
import relay_balance
import relay_config
from relay_client import RelayClientError, fetch_models
from relay_config import (
    activate_provider_profile,
    create_provider_profile,
    get_api_key,
    get_public_config,
    has_illegal_secret_chars,
    list_provider_profiles,
    redact_secret,
    update_provider_profile,
)
from services import task_worker

REAL_ASYNC_CLIENT = httpx.AsyncClient
KEY = "sk-secret-123"
BAD_KEYS = [
    "sk-a sk-b",  # 中间有空格
    "sk-a\nsk-b",  # 换行
    "sk-a\tb",  # 制表符
    "sk-a\x00b",  # 控制字符
    "sk-密钥",
    "sk-a\u00a0b",  # 不断开的空格
]


@pytest.fixture(autouse=True)
def _own_provider_state():
    """每个测试都从一份干净的供应商列表和配置文件开始，跑完还原，不干扰别的测试文件。"""
    saved = copy.deepcopy(relay_config._state)
    path = relay_config._STATE_FILE
    original = path.read_bytes() if path.exists() else None
    relay_config._state.clear()
    relay_config._state.update({"active_provider_id": None, "providers": [], "source": "test"})
    yield
    relay_config._state.clear()
    relay_config._state.update(saved)
    if original is None:
        path.unlink(missing_ok=True)
    else:
        path.write_bytes(original)


def _capture_warnings(monkeypatch):
    """记下配置模块写出的告警日志原文。"""
    seen = []
    original = relay_config.logger.warning

    def warning(message, *args, **kwargs):
        seen.append(message % args if args else message)
        original(message, *args, **kwargs)

    monkeypatch.setattr(relay_config.logger, "warning", warning)
    return seen


def _mock_upstream(monkeypatch, handler):
    def async_client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return REAL_ASYNC_CLIENT(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", async_client_factory)


def test_key_characters_rule():
    for key in BAD_KEYS:
        assert has_illegal_secret_chars(key), repr(key)
    for key in ("", "sk-test", "sk-proj-ABC_123-.~+=", "x" * 1000):
        assert not has_illegal_secret_chars(key), repr(key)


def test_bad_key_is_rejected_when_saving():
    provider = create_provider_profile(base_url="https://relay.test", api_key="  sk-ok  ")
    assert provider["has_api_key"] is True
    assert get_api_key() == "sk-ok"
    for key in BAD_KEYS:
        with pytest.raises(ValueError, match="不能有空格"):
            create_provider_profile(base_url="https://relay.test", api_key=key)
        with pytest.raises(ValueError, match="不能有空格"):
            update_provider_profile(provider["id"], api_key=key)
    # 被拒绝的 Key 既没有新建供应商，也没有改掉原来的 Key。
    assert len(relay_config._state["providers"]) == 1
    assert get_api_key() == "sk-ok"


def test_bad_saved_key_is_ignored_after_restart(monkeypatch):
    seen = _capture_warnings(monkeypatch)
    relay_config._STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    relay_config._STATE_FILE.write_text(
        json.dumps(
            {
                "active_provider_id": "p_bad",
                "providers": [
                    {
                        "id": "p_bad",
                        "provider_name": "坏 Key",
                        "base_url": "https://relay.test",
                        "api_key": "sk-bad\ninjected",
                        "model_ids": [],
                        "ref_mode": "multi",
                        "updated_at": "",
                    },
                    {
                        "id": "p_ok",
                        "provider_name": "好 Key",
                        "base_url": "https://relay.test",
                        "api_key": "sk-ok",
                        "model_ids": [],
                        "ref_mode": "multi",
                        "updated_at": "",
                    },
                ],
            }
        ),
        encoding="utf-8",
    )
    relay_config.load_runtime_relay_config()
    # 坏 Key 当作没填：各个功能都会提示“未配置 API Key”，而不是把它发出去。
    assert get_api_key() == ""
    assert get_public_config()["has_api_key"] is False
    assert "sk-bad" not in json.dumps(list_provider_profiles(), ensure_ascii=False)
    assert seen, "应当留一条提示重新保存 Key 的告警"
    assert all("sk-bad" not in line for line in seen), seen
    activate_provider_profile("p_ok")
    assert get_api_key() == "sk-ok"


def test_environment_key_with_illegal_characters_is_ignored(monkeypatch):
    monkeypatch.setattr(
        relay_config,
        "settings",
        SimpleNamespace(
            relay_base_url="https://relay.test",
            relay_api_key="sk-env\ninjected",
            newapi_ref_mode="multi",
        ),
    )
    relay_config._seed_environment_provider()
    assert get_api_key() == ""


def test_redact_secret():
    assert (
        redact_secret(f"Illegal header value b'Bearer {KEY}'", KEY)
        == "Illegal header value b'Bearer ***'"
    )
    # 异常文字里的换行是转义后的写法，同样要替换掉。
    escaped = "sk-secret\n123"
    assert (
        redact_secret("Illegal header value b'Bearer sk-secret\\n123'", escaped)
        == "Illegal header value b'Bearer ***'"
    )
    assert redact_secret(f"rejected key {KEY}", KEY) == "rejected key ***"
    # 太短的值不替换，免得把普通文字也换掉。
    assert redact_secret("abc abc", "abc") == "abc abc"
    assert redact_secret("plain", "") == "plain"
    assert redact_secret(None, KEY) == "None"


def test_model_list_network_error_does_not_expose_the_key(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.RemoteProtocolError(
            f"Illegal header value b'Bearer {KEY}\\n'", request=request
        )

    _mock_upstream(monkeypatch, handler)
    with pytest.raises(RelayClientError) as caught:
        asyncio.run(fetch_models("https://relay.test", f"{KEY}\n"))
    assert "连接中转失败" in str(caught.value)
    assert KEY not in str(caught.value)


def test_model_list_upstream_error_does_not_expose_the_key(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            500,
            json={"error": {"code": "server_error", "message": f"token {KEY} is banned"}},
        )

    _mock_upstream(monkeypatch, handler)
    with pytest.raises(RelayClientError) as caught:
        asyncio.run(fetch_models("https://relay.test", KEY))
    assert "HTTP 500" in str(caught.value)
    assert "***" in str(caught.value)
    assert KEY not in str(caught.value)


def test_model_list_forbidden_error_does_not_expose_the_key(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            403,
            json={"error": {"code": "unknown_code", "message": f"key {KEY} rejected"}},
        )

    _mock_upstream(monkeypatch, handler)
    with pytest.raises(RelayClientError) as caught:
        asyncio.run(fetch_models("https://relay.test", KEY))
    assert "HTTP 403" in str(caught.value)
    assert KEY not in str(caught.value)


def test_balance_network_error_does_not_expose_the_key(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.RemoteProtocolError(
            f"Illegal header value b'Bearer {KEY}\\n'", request=request
        )

    _mock_upstream(monkeypatch, handler)
    monkeypatch.setattr(relay_balance, "get_base_url", lambda: "https://122.51.215.66")
    monkeypatch.setattr(relay_balance, "get_api_key", lambda: KEY)
    monkeypatch.setattr(relay_balance, "get_provider_type", lambda: "newapi")
    result = asyncio.run(relay_balance.fetch_balance())
    assert result["ok"] is False
    assert result["error"]["code"] == "balance_unavailable"
    assert KEY not in json.dumps(result, ensure_ascii=False)


def test_task_failure_reason_does_not_keep_the_key(monkeypatch):
    seen = {}

    class FailingGenerator:
        def generate_single_video(self, **kwargs):
            raise RuntimeError(f"上游拒绝：token {KEY} is banned")

    monkeypatch.setattr(task_worker, "NewApiVideoGenerator", FailingGenerator)
    monkeypatch.setattr(task_worker, "get_api_key", lambda: KEY)
    monkeypatch.setattr(task_worker, "update_task", lambda task_id, **fields: seen.update(fields))
    task_worker._run_task(
        {
            "id": "vt_test",
            "provider_base_url": "",
            "prompt": "x",
            "reference_ids": [],
            "reference_video_ids": [],
            "reference_audio_ids": [],
            "duration": 5,
            "aspect_ratio": "16:9",
            "resolution": "720p",
            "model": "m",
        }
    )
    # 失败原因会存库并显示在任务详情里，里面不能带 Key。
    assert seen["status"] == "failed"
    assert "***" in seen["error"]
    assert KEY not in seen["error"]


def test_logout_clears_key_but_keeps_address_and_models():
    provider = create_provider_profile(
        base_url="https://relay.test",
        api_key="sk-ok",
        model_ids=["m1", "m2"],
        provider_name="卧龙AI",
    )
    updated = relay_config.update_provider_profile(provider["id"], clear_api_key=True)
    assert updated["has_api_key"] is False
    assert updated["api_key_masked"] == ""
    stored = relay_config._find_provider(provider["id"])
    assert stored["api_key"] == ""
    # 退出登录只清 Key，供应商地址和已选模型保留，重新登录不用重新拉模型。
    assert stored["base_url"] == "https://relay.test"
    assert stored["model_ids"] == ["m1", "m2"]
    assert stored["provider_name"] == "卧龙AI"
    assert get_api_key() == ""
    # 退出后再以空 Key 更新（界面留空表示保持不变）不会把旧 Key 写回。
    relay_config.update_provider_profile(provider["id"], api_key="")
    assert relay_config._find_provider(provider["id"])["api_key"] == ""
