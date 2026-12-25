# -*- coding: utf-8 -*-
"""不消耗中转额度的 Lite API 冒烟测试。"""
from __future__ import annotations

import base64
import os
import tempfile
import time

os.environ["VIDEO2_ACCESS_TOKEN"] = "test-token"
os.environ["RELAY_API_KEY"] = "test-relay-key"
os.environ["VIDEO2_DATA_DIR"] = tempfile.mkdtemp(prefix="video2-test-")
os.environ["NEWAPI_REF_MODE"] = "multi"

from fastapi.testclient import TestClient

from api import settings as settings_api
from generators.newapi_generator import NewApiVideoGenerator
from interfaces.video_output import VideoOutput
from main import app
from generators.newapi_models import spec_for
from model_pricing import cost_from_pricing
from relay_client import _auth_error_message
from relay_config import get_api_key, get_base_url

HEADERS = {"Authorization": "Bearer test-token"}
PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


async def _fake_generate(self, **kwargs):
    self.last_task_id = "mock-provider-task"
    self.last_usage = {"total_tokens": 1234, "total_seconds": 5}
    return VideoOutput(
        fmt="bytes",
        ext="mp4",
        data=b"fake-mp4-bytes",
        usage=self.last_usage,
    )


def test_health_and_auth():
    with TestClient(app) as client:
        assert client.get("/api/health").status_code == 200
        assert client.get("/api/v1/models").status_code == 401
        response = client.get("/api/v1/models", headers=HEADERS)
        assert response.status_code == 200
        assert response.json()["models"][0]["kind"] == "newapi"


def test_upload_create_poll_download(monkeypatch):
    from model_catalog import save_catalog_result
    from relay_config import get_api_key, get_base_url

    save_catalog_result(
        get_base_url(),
        get_api_key(),
        {
            "models": [
                {
                    "id": "doubao-seedance-2-0-mini",
                    "pricing": {
                        "mode": "token",
                        "currency": "CNY",
                        "price_1k": 0.01,
                        "label": "¥0.01/1K Token",
                    },
                }
            ],
            "catalog": {"schema_version": "1"},
        },
    )
    monkeypatch.setattr(NewApiVideoGenerator, "generate_single_video", _fake_generate)
    with TestClient(app) as client:
        upload = client.post(
            "/api/v1/reference-images",
            headers=HEADERS,
            files={"file": ("ref.png", PNG_1X1, "image/png")},
        )
        assert upload.status_code == 200, upload.text
        reference_id = upload.json()["reference_id"]

        created = client.post(
            "/api/v1/video-tasks",
            headers=HEADERS,
            json={
                "prompt": "图片1中的人物缓慢转头",
                "model": "doubao-seedance-2-0-mini",
                "duration": 5,
                "aspect_ratio": "9:16",
                "resolution": "720p",
                "reference_ids": [reference_id],
            },
        )
        assert created.status_code == 202, created.text
        task_id = created.json()["task_id"]

        deadline = time.time() + 10
        task = None
        while time.time() < deadline:
            task = client.get(f"/api/v1/video-tasks/{task_id}", headers=HEADERS).json()
            if task["status"] in ("succeeded", "failed"):
                break
            time.sleep(0.1)
        assert task and task["status"] == "succeeded", task
        assert task["total_tokens"] == 1234
        assert task["total_seconds"] == 5
        assert task["cost_estimate"] == 0.0123
        assert task["provider_task_id"] == "mock-provider-task"

        downloaded = client.get(f"/api/v1/video-tasks/{task_id}/download", headers=HEADERS)
        assert downloaded.status_code == 200
        assert downloaded.content == b"fake-mp4-bytes"


def test_relay_settings_mask_key_and_keep_existing_key():
    with TestClient(app) as client:
        before = client.get("/api/v1/settings/relay", headers=HEADERS)
        assert before.status_code == 200, before.text
        assert before.json()["has_api_key"] is True
        assert before.json()["api_key_masked"] != get_api_key()

        saved = client.put(
            "/api/v1/settings/relay",
            headers=HEADERS,
            json={
                "base_url": "https://relay.example/",
                "api_key": "",
                "model_ids": ["doubao-seedance-2-0-mini"],
                "ref_mode": "multi",
            },
        )
        assert saved.status_code == 200, saved.text
        assert saved.json()["settings"]["api_key_masked"] != get_api_key()
        assert get_base_url() == "https://relay.example"
        assert get_api_key() == "test-relay-key"


def test_relay_model_sync_filters_video_models(monkeypatch):
    async def fake_fetch(base_url, api_key):
        models = [
            {"id": "doubao-seedance-2-0-mini", "owned_by": "api-relay", "is_video": True},
            {"id": "seedream-4.0", "owned_by": "api-relay", "is_video": False},
        ]
        return {
            "ok": True,
            "base_url": base_url,
            "latency_ms": 12,
            "model_count": 2,
            "video_model_count": 1,
            "models": models,
            "video_models": models[:1],
        }

    monkeypatch.setattr(settings_api, "fetch_models", fake_fetch)
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/settings/relay/models",
            headers=HEADERS,
            json={"save": True},
        )
        assert response.status_code == 200, response.text
        assert response.json()["saved_model_ids"] == ["doubao-seedance-2-0-mini"]

        models = client.get("/api/v1/models", headers=HEADERS)
        assert models.status_code == 200
        values = [item["value"] for item in models.json()["models"][0]["models"]]
        assert values == ["doubao-seedance-2-0-mini"]


def test_refresh_models_forces_catalog_update(monkeypatch):
    import relay_client
    from relay_config import save_runtime_relay_config

    save_runtime_relay_config(
        base_url="https://relay.example",
        api_key="test-relay-key",
        model_ids=["doubao-seedance-2-0-mini"],
        ref_mode="multi",
    )

    async def fake_fetch(base_url, api_key):
        return {
            "ok": True,
            "base_url": base_url,
            "latency_ms": 8,
            "model_count": 1,
            "video_model_count": 1,
            "models": [
                {
                    "id": "doubao-seedance-2-0-mini",
                    "owned_by": "api-relay",
                    "is_video": True,
                    "pricing": {
                        "mode": "per_request",
                        "currency": "CNY",
                        "unit": "次",
                        "amount": 9,
                        "label": "¥9.00/次",
                    },
                }
            ],
            "video_models": [],
        }

    monkeypatch.setattr(relay_client, "fetch_models", fake_fetch)
    with TestClient(app) as client:
        response = client.post("/api/v1/models/refresh", headers=HEADERS)
        assert response.status_code == 200, response.text
        models = response.json()["models"][0]["models"]
        assert models[0]["value"] == "doubao-seedance-2-0-mini"
        assert models[0]["pricing"]["label"] == "¥9.00/次"


def test_relay_auth_error_messages_are_actionable():
    assert "待平台审核" in _auth_error_message(403, "key_pending", "pending approval")
    assert "IP 白名单" in _auth_error_message(403, "ip_not_allowed", "")
    assert "无效" in _auth_error_message(401, "invalid_api_key", "")


def test_reference_media_upload_endpoints(monkeypatch):
    import model_catalog
    monkeypatch.setattr(
        model_catalog,
        "models_for_active",
        lambda: {"MiniMax-H3_10": {"capabilities": {"ref_audio_cap": 3}}},
    )
    with TestClient(app) as client:
        video = client.post(
            "/api/v1/reference-videos",
            headers=HEADERS,
            files={"file": ("ref.mp4", b"fake-video", "video/mp4")},
        )
        assert video.status_code == 200, video.text
        assert video.json()["reference_id"].startswith("refv_")

        audio = client.post(
            "/api/v1/reference-audios",
            headers=HEADERS,
            files={"file": ("ref.mp3", b"fake-audio", "audio/mpeg")},
        )
        assert audio.status_code == 200, audio.text
        assert audio.json()["reference_id"].startswith("refa_")

        rejected_audio = client.post(
            "/api/v1/video-tasks",
            headers=HEADERS,
            json={
                "prompt": "test",
                "model": "MiniMax-H3_10",
                "duration": 5,
                "reference_audio_ids": [audio.json()["reference_id"]],
            },
        )
        assert rejected_audio.status_code == 400
        assert "搭配至少一张参考图" in rejected_audio.json()["detail"]


def test_retry_guard_blocks_upstream_submitted_task():
    from storage.database import create_task, update_task

    task_id = create_task(
        model="doubao-seedance-2-0-mini",
        prompt="retry guard",
        duration=5,
        aspect_ratio="9:16",
        resolution="720p",
        reference_ids=[],
    )
    update_task(task_id, status="failed", provider_task_id="upstream-1")
    with TestClient(app) as client:
        response = client.post(
            f"/api/v1/video-tasks/{task_id}/retry",
            headers=HEADERS,
        )
    assert response.status_code == 409
    assert "避免重复扣费" in response.json()["detail"]


def test_reuse_succeeded_task_keeps_number_and_requeues():
    from storage.database import create_task, get_task, update_task

    task_id = create_task(
        model="doubao-seedance-2-0-mini",
        prompt="gacha 第一次",
        duration=5,
        aspect_ratio="9:16",
        resolution="720p",
        reference_ids=[],
    )
    update_task(
        task_id,
        status="succeeded",
        provider_task_id="upstream-2",
        output_path="out/old.mp4",
        video_url="https://example.com/old.mp4",
    )
    before = get_task(task_id)
    with TestClient(app) as client:
        response = client.post(
            f"/api/v1/video-tasks/{task_id}/reuse",
            headers=HEADERS,
            json={
                "model": "doubao-seedance-2-0-mini",
                "prompt": "gacha 第二次",
                "duration": 5,
                "aspect_ratio": "9:16",
                "resolution": "720p",
                "reference_ids": [],
            },
        )
    assert response.status_code == 200, response.text
    after = get_task(task_id)
    # 后台 worker 可能在接口返回后立刻认领任务，状态变成 running 也属正常。
    assert after["status"] in ("queued", "running")
    assert after["prompt"] == "gacha 第二次"
    assert after["created_at"] == before["created_at"]
    assert after["output_path"] is None
    assert after["video_url"] is None
    assert after["provider_task_id"] is None


def test_reuse_skips_running_task():
    from storage.database import create_task, get_task, reuse_task, update_task

    task_id = create_task(
        model="doubao-seedance-2-0-mini",
        prompt="running guard",
        duration=5,
        aspect_ratio="9:16",
        resolution="720p",
        reference_ids=[],
    )
    update_task(task_id, status="running", provider_task_id="upstream-3")
    reused = reuse_task(
        task_id,
        model="doubao-seedance-2-0-mini",
        prompt="不该覆盖",
        duration=5,
        aspect_ratio="9:16",
        resolution="720p",
        reference_ids=[],
        reference_video_ids=[],
        reference_audio_ids=[],
    )
    assert reused is False
    task = get_task(task_id)
    assert task["status"] == "running"
    assert task["prompt"] == "running guard"


def test_model_duration_and_audio_capabilities():
    from generators.newapi_models import ui_models

    assert 4 in spec_for("doubao-seedance-2-5")["durations"]
    assert 30 in spec_for("doubao-seedance-2-5")["durations"]
    assert 4 in spec_for("doubao-seedance-2-0-mini")["durations"]
    assert 15 in spec_for("doubao-seedance-2-0-mini")["durations"]
    assert 30 not in spec_for("doubao-seedance-2-0-mini")["durations"]
    assert spec_for("MiniMax-H3_10")["durations"] == list(range(4, 16))

    assert spec_for("m-minimax-h3-high")["durations"] == list(range(4, 16))

    models = {item["value"]: item for item in ui_models([
        "doubao-seedance-2-0-mini",
        "doubao-seedance-2-0-mini-jy",
        "doubao-seedance-2-5",
        "m-T1-seedance-2.5-720",
        "m-minimax-h3-high",
    ], {
        "doubao-seedance-2-0-mini": {"capabilities": {"ref_audio_cap": 3}},
        "doubao-seedance-2-5": {"capabilities": {"ref_audio_cap": 10}},
        "m-T1-seedance-2.5-720": {"capabilities": {"ref_audio_cap": 5}},
        "m-minimax-h3-high": {"capabilities": {"ref_audio_cap": 3}},
        # jy 模型当前未登记 ref_audio_cap：按不可用处理。
        "doubao-seedance-2-0-mini-jy": {"capabilities": {}},
    })}
    assert models["doubao-seedance-2-0-mini"]["ref_audio_cap"] == 3
    assert models["doubao-seedance-2-0-mini-jy"]["ref_audio_cap"] == 0
    assert models["doubao-seedance-2-5"]["ref_audio_cap"] == 10
    assert models["m-T1-seedance-2.5-720"]["ref_audio_cap"] == 5
    assert models["m-T1-seedance-2.5-720"]["pricing"] is None
    assert models["m-minimax-h3-high"]["pricing"] is None

    with TestClient(app) as client:
        response = client.post(
            "/api/v1/video-tasks",
            headers=HEADERS,
            json={
                "prompt": "duration validation",
                "model": "doubao-seedance-2-0-mini",
                "duration": 30,
            },
        )
    assert response.status_code == 400
    assert "不支持 30 秒" in response.json()["detail"]


def test_yx_wan_ui_exposes_duration_limits_by_resolution():
    from generators.newapi_models import ui_models

    models = {item["value"]: item for item in ui_models(
        ["yx-wan-3.0"],
        {"yx-wan-3.0": {"capabilities": {"duration_min": 4, "duration_max": 20}}},
    )}
    assert models["yx-wan-3.0"]["duration_by_resolution"] == {
        "480p": list(range(4, 21)),
        "720p": list(range(4, 11)),
    }


def test_yx_wan_validates_duration_against_selected_resolution():
    import pytest
    from fastapi import HTTPException

    from api.videos import CreateVideoTaskRequest, _validate_submit_body

    def validate(duration: int, resolution: str):
        return _validate_submit_body(CreateVideoTaskRequest(
            prompt="resolution duration validation",
            model="yx-wan-3.0",
            duration=duration,
            resolution=resolution,
        ))

    with pytest.raises(HTTPException) as caught:
        validate(15, "720p")
    assert caught.value.status_code == 400
    detail = caught.value.detail
    assert "不支持 15 秒" in detail
    assert "720p" in detail
    assert "10" in detail

    assert validate(15, "480p")["param_style"] == "yuxi_flat"
    assert validate(10, "720p")["param_style"] == "yuxi_flat"


def test_dynamic_resolution_duration_overrides_local_fallback(monkeypatch):
    import model_catalog

    monkeypatch.setattr(model_catalog, "models_for_active", lambda: {
        "yx-wan-3.0": {"capabilities": {"duration_by_resolution": {
            "720p": {"duration_min": 4, "duration_max": 12},
        }}},
    })
    assert model_catalog.resolution_duration_options(
        "yx-wan-3.0", "720p", [4, 5, 10, 15],
    ) == list(range(4, 13))


def test_provider_snapshot_and_recover_requires_upstream_id():
    from storage.database import create_task, get_task, update_task

    task_id = create_task(
        model="doubao-seedance-2-0-mini",
        prompt="provider snapshot",
        duration=5,
        aspect_ratio="9:16",
        resolution="720p",
        reference_ids=[],
        provider_base_url="https://relay.example",
    )
    task = get_task(task_id)
    assert task["provider_base_url"] == "https://relay.example"
    update_task(task_id, status="failed", error="local failure")

    with TestClient(app) as client:
        response = client.post(
            f"/api/v1/video-tasks/{task_id}/recover",
            headers=HEADERS,
        )
    assert response.status_code == 409
    assert "没有上游 task_id" in response.json()["detail"]


def test_balance_endpoint_envelope(monkeypatch):
    from api import balance as balance_api

    async def fake_balance(force: bool = False):
        return {
            "supported": True,
            "ok": True,
            "balance": {"currency": "CNY", "key_available": 12.34},
            "cached": False,
            "stale": False,
            "warning": None,
            "error": None,
        }

    monkeypatch.setattr(balance_api, "fetch_balance", fake_balance)
    with TestClient(app) as client:
        response = client.get("/api/v1/relay/balance", headers=HEADERS)
    assert response.status_code == 200
    assert response.json()["balance"]["key_available"] == 12.34
    assert response.headers["cache-control"] == "no-store"


def test_model_catalog_official_and_recommended_fields():
    from generators.newapi_models import ui_models
    from relay_client import _extract_models

    models = _extract_models({
        "data": [{
            "id": "yx-magi-2",
            "owned_by": "api-relay",
            "display_name": "magi-2",
            "status": "active",
            "official_model": "magi-2",
            "official_tier": "1080p",
            "official": True,
            "recommended": True,
            "recommend_rank": 0,
            "category": "视频生成",
            "price_source": "manual",
            "video_api_style": "channel2_flat",
            "submit_path": "/v1/video/generations",
            "tags": ["official", "recommended"],
            "capabilities": {"endpoint_types": ["video"], "duration_min": 4, "duration_max": 12},
        }]
    })
    assert models[0]["official"] is True
    assert models[0]["recommended"] is True
    assert models[0]["recommend_rank"] == 0
    assert models[0]["video_api_style"] == "channel2_flat"

    ui = ui_models(["yx-magi-2"], {"yx-magi-2": models[0]})
    assert ui[0]["official"] is True
    assert ui[0]["recommended"] is True
    assert ui[0]["tags"] == ["official", "recommended"]
    assert ui[0]["submit_path"] == "/v1/video/generations"


def test_yuxi_magi_spec():
    from generators.newapi_models import spec_for

    spec = spec_for("yx-magi-2")
    assert spec["param_style"] == "yuxi_flat"
    assert spec["submit_path"] == "/v1/video/generations"
    assert spec["durations"] == list(range(4, 13))
    assert spec["resolutions"] == ["720p"]
    assert spec["ref_image_cap"] == 10


def test_gateway_video_model_includes_muse():
    from generators.newapi_models import is_gateway_video_model

    assert is_gateway_video_model("m-muse-video", "api-relay", include_channels=True)
    assert is_gateway_video_model(
        "yx-magi-2",
        "api-relay",
        include_channels=True,
        capabilities={"endpoint_types": ["openai", "video"]},
    )
    assert not is_gateway_video_model("deepseek-v4.1-flash", "api-relay", include_channels=True)
    assert not is_gateway_video_model(
        "chat-only",
        "api-relay",
        include_channels=True,
        capabilities={"endpoint_types": ["openai"]},
    )


def test_task_video_url_roundtrip():
    from storage.database import create_task, get_task, update_task

    task_id = create_task(
        model="doubao-seedance-2-0-mini",
        prompt="video url",
        duration=5,
        aspect_ratio="9:16",
        resolution="720p",
        reference_ids=[],
    )
    update_task(task_id, video_url="https://cdn.example/task.mp4")
    assert get_task(task_id)["video_url"] == "https://cdn.example/task.mp4"


def test_dynamic_pricing_cost_math():
    seconds = {"mode": "per_second", "by_resolution": {"720p": 0.16}, "amount": 0.2}
    assert cost_from_pricing(seconds, "720p", 5) == 0.8
    request = {"mode": "per_request", "amount": 3.6}
    assert cost_from_pricing(request, "720p", 10) == 3.6
    token = {"mode": "token", "price_1k": 0.01}
    assert cost_from_pricing(token, "720p", 5, total_tokens=1234) == 0.0123


def test_multi_provider_profiles():
    from relay_config import get_api_key, get_base_url

    with TestClient(app) as client:
        initial = client.get("/api/v1/settings/providers", headers=HEADERS).json()
        initial_count = len(initial["providers"])
        initial_active = initial["active_provider_id"]

        first = client.post(
            "/api/v1/settings/providers",
            headers=HEADERS,
            json={
                "provider_name": "供应商 A",
                "provider_type": "newapi",
                "base_url": "https://a.example/v1",
                "api_key": "key-a",
                "model_ids": ["doubao-seedance-2-0-mini"],
                "activate": True,
            },
        )
        assert first.status_code == 200, first.text
        first_id = first.json()["provider"]["id"]
        assert first.json()["provider"]["active"] is True
        assert first.json()["provider"]["api_key_masked"] != "key-a"

        second = client.post(
            "/api/v1/settings/providers",
            headers=HEADERS,
            json={
                "provider_name": "供应商 B",
                "provider_type": "generic",
                "base_url": "https://b.example",
                "api_key": "key-b",
                "model_ids": [],
                "activate": False,
            },
        )
        assert second.status_code == 200, second.text
        second_id = second.json()["provider"]["id"]
        assert second.json()["provider"]["active"] is False

        listed = client.get("/api/v1/settings/providers", headers=HEADERS)
        assert listed.status_code == 200
        assert len(listed.json()["providers"]) == initial_count + 2
        assert listed.json()["active_provider_id"] == first_id

        activated = client.post(
            f"/api/v1/settings/providers/{second_id}/activate",
            headers=HEADERS,
        )
        assert activated.status_code == 200, activated.text
        assert activated.json()["provider"]["active"] is True
        assert get_base_url() == "https://b.example"
        assert get_api_key() == "key-b"

        updated = client.put(
            f"/api/v1/settings/providers/{second_id}",
            headers=HEADERS,
            json={"api_key": "", "provider_name": "供应商 B2"},
        )
        assert updated.status_code == 200, updated.text
        assert updated.json()["provider"]["provider_name"] == "供应商 B2"
        assert get_api_key() == "key-b"

        deleted = client.delete(f"/api/v1/settings/providers/{first_id}", headers=HEADERS)
        assert deleted.status_code == 200, deleted.text
        assert deleted.json()["active_provider_id"] == second_id
        assert len(deleted.json()["providers"]) == initial_count + 1

        cleared = client.delete(f"/api/v1/settings/providers/{second_id}", headers=HEADERS)
        assert cleared.status_code == 200, cleared.text
        assert len(cleared.json()["providers"]) == initial_count
        assert cleared.json()["active_provider_id"] == initial_active


def test_provider_update_can_clear_api_key_for_logout():
    from relay_config import get_api_key

    with TestClient(app) as client:
        created = client.post(
            "/api/v1/settings/providers",
            headers=HEADERS,
            json={
                "provider_name": "退出测试",
                "provider_type": "newapi",
                "base_url": "https://logout.example",
                "api_key": "key-logout",
                "model_ids": ["doubao-seedance-2-0-mini"],
                "activate": True,
            },
        )
        assert created.status_code == 200, created.text
        provider_id = created.json()["provider"]["id"]
        assert get_api_key() == "key-logout"

        logged_out = client.put(
            f"/api/v1/settings/providers/{provider_id}",
            headers=HEADERS,
            json={"clear_api_key": True},
        )
        assert logged_out.status_code == 200, logged_out.text
        provider = logged_out.json()["provider"]
        assert provider["has_api_key"] is False
        assert provider["api_key_masked"] == ""
        # 退出登录保留地址和已选模型，重新登录不用重新拉模型。
        assert provider["base_url"] == "https://logout.example"
        assert provider["model_ids"] == ["doubao-seedance-2-0-mini"]
        assert get_api_key() == ""

        deleted = client.delete(f"/api/v1/settings/providers/{provider_id}", headers=HEADERS)
        assert deleted.status_code == 200, deleted.text


def test_dynamic_catalog_pricing_is_preferred():
    from generators.newapi_models import ui_models
    from relay_client import _extract_models

    payload = {
        "data": [
            {
                "id": "doubao-seedance-2-0-mini",
                "owned_by": "api-relay",
                "display_name": "上游动态名称",
                "status": "active",
                "pricing": {
                    "mode": "per_second",
                    "currency": "CNY",
                    "unit": "秒",
                    "amount": 0.99,
                    "by_resolution": {"720p": 0.99},
                    "estimate": 4.95,
                    "label": "¥0.99/秒",
                    "estimated": False,
                },
                "capabilities": {
                    "ref_video_cap": 0,
                    "ref_audio_cap": 3,
                    "duration_min": 5,
                    "duration_max": 15,
                    "resolutions": ["720p", "1080p"],
                },
                "stats": {
                    "success_rate": 0.951,
                    "sample_count": None,
                    "avg_latency_sec": 402.4,
                    "window_hours": 12,
                    "source": "upstream",
                    "updated_at": "2026-12-07T15:41:23+08:00",
                },
            }
        ],
        "catalog": {"schema_version": "1", "updated_at": "2026-12-07T00:00:00+08:00"},
    }
    models = _extract_models(payload)
    assert models[0]["display_name"] == "上游动态名称"
    assert models[0]["pricing"]["amount"] == 0.99
    assert models[0]["stats"]["success_rate"] == 0.951

    ui = ui_models(
        ["doubao-seedance-2-0-mini"],
        {"doubao-seedance-2-0-mini": models[0]},
    )
    assert ui[0]["label"] == "上游动态名称"
    assert ui[0]["pricing"]["amount"] == 0.99
    assert ui[0]["pricing"]["label"] == "¥0.99/秒"
    assert ui[0]["stats"]["avg_latency_sec"] == 402.4
    assert ui[0]["durations"] == list(range(5, 16))
    assert ui[0]["resolutions"] == ["720p", "1080p"]

    pricing_only = ui_models(
        ["doubao-seedance-2-0-mini"],
        {
            "doubao-seedance-2-0-mini": {
                "pricing": {"by_resolution": {"720P": 1.0, "1080P": 2.0}},
                "capabilities": {},
            }
        },
    )
    assert pricing_only[0]["resolutions"] == ["720p", "1080p"]

    # caps 只写 480p 时，也要用 pricing.by_resolution 的真实可售档。
    h3_caps_wrong = ui_models(
        ["m-minimax-h3-f-quick"],
        {
            "m-minimax-h3-f-quick": {
                "pricing": {"by_resolution": {"1088p": 0.1, "1440p": 0.11, "480p": 0.08, "768p": 0.09}},
                "capabilities": {"resolutions": ["480p"]},
            }
        },
    )
    assert set(h3_caps_wrong[0]["resolutions"]) == {"480p", "768p", "1088p", "1440p"}
    assert h3_caps_wrong[0]["resolutions"][0] in {"480p", "768p", "1088p", "1440p"}
    assert ui[0]["resolutions"] == ["720p", "1080p"]

    # 中转 capabilities 把 768p 归一成 720p，与 pricing 的 768p 是同档别名，不能并成 5 档。
    h3_caps_alias = ui_models(
        ["m-minimax-h3-high"],
        {
            "m-minimax-h3-high": {
                "pricing": {"by_resolution": {"1088p": 0.08, "1440p": 0.09, "480p": 0.06, "768p": 0.07}},
                "capabilities": {"resolutions": ["480p", "720p", "1088p", "1440p"]},
            }
        },
    )
    assert h3_caps_alias[0]["resolutions"] == ["480p", "768p", "1088p", "1440p"]
    from generators.newapi_generator import _clamp_resolution
    assert _clamp_resolution("720p", ["480p", "768p", "1088p", "1440p"]) == "768p"


def test_megaai_v1_flat_and_video_url_in_fail_reason():
    from generators.newapi_generator import _extract_video_url
    from generators.newapi_models import spec_for

    spec = spec_for("m-minimax-h3-high")
    assert spec["param_style"] == "newapi_flat"
    assert spec["submit_path"] == "/v1/video/generations"
    assert spec["durations"] == list(range(4, 16))

    url = "https://cdn.example.com/video.mp4?token=1"
    assert _extract_video_url(
        {"code": "success", "data": {"status": "SUCCESS", "fail_reason": url}},
        "https://relay.example.com",
    ) == url


def test_ref_video_capability_follows_relay_capabilities(monkeypatch):
    import model_catalog
    from generators.newapi_models import ui_models
    from generators.ref_video import policy_for, relay_supports_ref_video

    catalog = {
        "with-video": {"capabilities": {"ref_video_cap": 5}},
        "zero-video": {"capabilities": {"ref_video_cap": 0}},
        "no-field": {"capabilities": {"duration_min": 4, "duration_max": 15}},
        "no-caps": {"capabilities": None},
    }
    monkeypatch.setattr(model_catalog, "models_for_active", lambda: catalog)

    assert relay_supports_ref_video("with-video") is True
    assert relay_supports_ref_video("zero-video") is False
    assert relay_supports_ref_video("no-field") is None
    assert relay_supports_ref_video("no-caps") is None
    assert relay_supports_ref_video("unknown") is None

    assert policy_for("newapi", "with-video") is not None
    assert policy_for("newapi", "zero-video") is None
    assert policy_for("newapi", "no-field") is None

    ui = ui_models(
        ["with-video", "zero-video", "no-field"],
        {k: v for k, v in catalog.items() if k != "no-caps"},
    )
    by_id = {item["value"]: item for item in ui}
    assert by_id["with-video"]["supports_ref_video"] is True
    assert by_id["with-video"]["ref_video_cap"] == 5
    assert by_id["zero-video"]["supports_ref_video"] is False
    assert by_id["zero-video"]["ref_video_cap"] == 0
    assert by_id["no-field"]["supports_ref_video"] is False
    assert by_id["no-field"]["ref_video_cap"] == 0


def test_oversized_image_is_compressed_before_upload():
    import io
    import os

    from PIL import Image

    with TestClient(app) as client:
        width = height = 2600
        raw = os.urandom(width * height * 3)
        image = Image.frombytes("RGB", (width, height), raw)
        buf = io.BytesIO()
        image.save(buf, format="PNG", compress_level=0)
        payload = buf.getvalue()
        assert len(payload) > 10 * 1024 * 1024

        response = client.post(
            "/api/v1/reference-images",
            headers=HEADERS,
            files={"file": ("large.png", payload, "image/png")},
        )
        assert response.status_code == 200, response.text
        data = response.json()
        assert data["compressed"] is True
        assert data["original_size"] == len(payload)
        assert data["size"] <= 10 * 1024 * 1024


def test_reference_thumbnail_supports_webp():
    import io

    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGBA", (600, 400), (50, 200, 50, 128)).save(buf, format="WEBP")
    with TestClient(app) as client:
        upload = client.post(
            "/api/v1/reference-images",
            headers=HEADERS,
            files={"file": ("ref.webp", buf.getvalue(), "image/webp")},
        )
        assert upload.status_code == 200, upload.text
        reference_id = upload.json()["reference_id"]
        response = client.get(
            f"/api/v1/reference-media/{reference_id}/thumbnail", headers=HEADERS
        )
        assert response.status_code == 200, response.text
        assert response.headers["content-type"] == "image/jpeg"
        with Image.open(io.BytesIO(response.content)) as thumb:
            assert thumb.format == "JPEG"
            assert max(thumb.size) <= 400
        assert client.get(
            f"/api/v1/reference-media/{reference_id}/thumbnail"
        ).status_code == 401


def test_seedance25_audio_standalone_and_ref_video_limits(monkeypatch):
    import model_catalog
    from generators.ref_audio import audio_can_standalone, audio_limits, relay_ref_audio_cap
    from generators.ref_video import policy_for, ref_video_limits

    assert audio_can_standalone("doubao-seedance-2-5-jy") is True
    assert audio_can_standalone("doubao-seedance-2-0-mini-jy") is False
    assert audio_limits("m-T3-seedance-2.5") == {"max_total_sec": 30.0, "max_per_file_sec": 30.0}
    assert audio_limits("m-minimax-h3-high") == {"max_total_sec": 15.0, "max_per_file_sec": 15.0}
    assert ref_video_limits("doubao-seedance-2-5-jy") == {
        "max_total_sec": 30,
        "per_video_max_sec": 30,
    }
    assert ref_video_limits("doubao-seedance-2-0-mini-jy") == {
        "max_total_sec": 15,
        "per_video_max_sec": 15,
    }

    monkeypatch.setattr(
        model_catalog,
        "models_for_active",
        lambda: {
            "doubao-seedance-2-5-jy": {"capabilities": {"ref_video_cap": 5}},
            "m-T3-seedance-2.5": {"capabilities": {"ref_audio_cap": 10}},
            "doubao-seedance-2-0-mini-jy": {"capabilities": {}},
        },
    )
    policy = policy_for("newapi", "doubao-seedance-2-5-jy")
    assert policy is not None
    assert policy.max_videos == 5
    assert policy.max_total_sec == 30

    assert relay_ref_audio_cap("m-T3-seedance-2.5") == 10
    assert relay_ref_audio_cap("doubao-seedance-2-0-mini-jy") == 0
    assert relay_ref_audio_cap("unknown-model") == 0


def test_ref_image_cap_follows_dynamic_capabilities(monkeypatch):
    """上游动态 ref_image_cap（如 2.5 模型 30 张）优先，缺失才回退本地静态表。"""
    import model_catalog
    from storage.database import create_reference

    catalog = {
        "m-T3-seedance-2.5": {"capabilities": {"ref_image_cap": 30}},
        "yx-seedance2.5-jw": {"capabilities": {"ref_image_cap": 30}},
        "doubao-seedance-2-0-mini": {"capabilities": {}},
    }
    monkeypatch.setattr(model_catalog, "models_for_active", lambda: catalog)

    assert model_catalog.ref_image_cap_for_active("m-T3-seedance-2.5") == 30
    assert model_catalog.ref_image_cap_for_active("yx-seedance2.5-jw") == 30
    # 上游未给动态值时回退本地静态表
    assert model_catalog.ref_image_cap_for_active("doubao-seedance-2-0-mini") == 9
    assert model_catalog.ref_image_cap_for_active("yx-other-model") == 10

    monkeypatch.setattr(NewApiVideoGenerator, "generate_single_video", _fake_generate)
    ref_ids = [
        create_reference(f"ref{i}.png", f"/tmp/ref{i}.png", "image/png", 10)
        for i in range(10)
    ]
    payload = {
        "prompt": "图片1到图片10依次出现",
        "model": "m-T3-seedance-2.5",
        "duration": 5,
        "aspect_ratio": "9:16",
        "resolution": "720p",
        "reference_ids": ref_ids,
    }
    with TestClient(app) as client:
        accepted = client.post("/api/v1/video-tasks", headers=HEADERS, json=payload)
        assert accepted.status_code == 202, accepted.text

        # 无动态能力时仍按静态 9 张拦截
        monkeypatch.setattr(model_catalog, "models_for_active", lambda: {})
        rejected = client.post("/api/v1/video-tasks", headers=HEADERS, json=payload)
        assert rejected.status_code == 400
        assert "最多支持 9 张" in rejected.json()["detail"]


def test_local_asr_parse_douyin_and_endpoints(monkeypatch):
    import local_asr

    html = (
        '<script>_ROUTER_DATA = {"loaderData":{"video_(id)/page":{"videoInfoRes":'
        '{"item_list":[{"author":{"unique_id":"u1","uid":"123","nickname":"测试"},'
        '"video":{"play_addr":{"url_list":["https://v.example/playwm/a.mp4"],"uri":"vid1"}}}]}}}}</script>'
    )
    monkeypatch.setattr(
        local_asr,
        "_http_get_page",
        lambda url: ("https://www.douyin.com/video/7720977664605031718", html),
    )
    candidates, author, resolved_id, notice = local_asr._resolve_video(
        "https://v.douyin.com/abc/", ""
    )
    assert resolved_id == "7720977664605031718"
    assert "https://v.example/play/a.mp4" in candidates
    assert any("video_id=vid1" in item for item in candidates)
    assert author["unique_id"] == "u1"
    assert notice == ""

    monkeypatch.setattr(
        local_asr,
        "start_download_model",
        lambda base_url="": {"id": "job1", "kind": "model", "state": "running"},
    )
    with TestClient(app) as client:
        status_resp = client.get("/api/v1/local-asr/status", headers=HEADERS)
        assert status_resp.status_code == 200
        status_data = status_resp.json()
        assert status_data["model_dir"].endswith("sense-voice")
        assert status_data["root_dir"].endswith("local-asr")
        start_resp = client.post(
            "/api/v1/local-asr/model",
            headers=HEADERS,
            json={"base_url": ""},
        )
        assert start_resp.status_code == 200
        assert start_resp.json()["job"]["id"] == "job1"
