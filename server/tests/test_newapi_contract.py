# -*- coding: utf-8 -*-
"""验证迁移后的中转生成器确实使用 /v2 + reference_image 契约。"""
from __future__ import annotations

import asyncio
import json
import os
import tempfile
from pathlib import Path

os.environ["RELAY_BASE_URL"] = "https://relay.example"
os.environ["RELAY_API_KEY"] = "test-key"
os.environ["NEWAPI_REF_MODE"] = "multi"

import httpx

import relay_config

from generators.newapi_generator import NewApiVideoGenerator
from generators.newapi_models import is_gateway_video_model, model_family

# 单独跑这个文件时不会触发 FastAPI lifespan，运行时供应商状态是空的，上传会报
# 「未配置中转 API Key」。这里 seed 一个测试供应商，让上传/提交都走 mock 地址。
relay_config._state.update({
    "active_provider_id": "p_test",
    "providers": [{
        "id": "p_test",
        "provider_name": "测试中转",
        "provider_type": "newapi",
        "base_url": "https://relay.example",
        "api_key": "test-key",
        "model_ids": [],
        "ref_mode": "multi",
        "updated_at": "",
    }],
    "source": "test",
})


def test_v2_payload_and_download(monkeypatch):
    captured = {}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == "/v1/files/upload-url":
            captured["upload_body"] = json.loads(request.content)
            return httpx.Response(200, json={
                "upload_url": "https://cos.example/upload/ref.png",
                "file_url": "https://files.example/ref.png",
                "file_id": "file-1",
                "upload_headers": {"Content-Type": "image/png", "Content-Length": "10"},
            })
        if request.method == "PUT" and request.url.host == "cos.example":
            captured["upload_headers"] = dict(request.headers)
            return httpx.Response(200)
        if request.method == "POST" and request.url.path == "/v2/video/generations":
            captured["payload"] = json.loads(request.content)
            return httpx.Response(200, json={"task_id": "task-1", "status": "queued"})
        if request.method == "GET" and request.url.path == "/v2/video/generations/task-1":
            return httpx.Response(
                200,
                json={"status": "succeeded", "content": {"video_url": "https://cdn.example/video.mp4"}},
            )
        if request.method == "GET" and request.url.host == "cdn.example":
            return httpx.Response(200, content=b"fake-video", headers={"Content-Type": "video/mp4"})
        return httpx.Response(404)

    real_async_client = httpx.AsyncClient
    real_client = httpx.Client

    def async_client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_async_client(*args, **kwargs)

    def client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", async_client_factory)
    monkeypatch.setattr(httpx, "Client", client_factory)

    with tempfile.TemporaryDirectory() as tmp:
        image = Path(tmp) / "ref.png"
        image.write_bytes(b"fake-image")
        generator = NewApiVideoGenerator()
        output = asyncio.run(
            generator.generate_single_video(
                prompt="图片1中的人物缓慢转头",
                reference_image_paths=[str(image)],
                duration_sec=5,
                aspect_ratio="9:16",
                resolution="720p",
                model="doubao-seedance-2-0-mini",
            )
        )

    payload = captured["payload"]
    assert payload["model"] == "doubao-seedance-2-0-mini"
    assert payload["content"][0]["type"] == "text"
    assert payload["content"][1]["type"] == "image_url"
    assert payload["content"][1]["role"] == "reference_image"
    assert payload["content"][1]["image_url"]["url"] == "https://files.example/ref.png"
    assert captured["upload_body"]["size"] == len(b"fake-image")
    assert captured["upload_headers"]["content-length"] == str(len(b"fake-image"))
    assert output.data == b"fake-video"


def test_megaai_v1_flat_with_reference_image(monkeypatch, tmp_path):
    captured = {}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == "/v1/files/upload-url":
            return httpx.Response(200, json={
                "upload_url": "https://cos.example/upload/mega.png",
                "file_url": "https://files.example/mega.png",
                "file_id": "file-mega",
                "upload_headers": {"Content-Type": "image/png", "Content-Length": "10"},
            })
        if request.method == "PUT" and request.url.host == "cos.example":
            return httpx.Response(200)
        if request.method == "POST" and request.url.path == "/v1/video/generations":
            captured["payload"] = json.loads(request.content)
            return httpx.Response(200, json={"id": "task-mega", "status": "queued"})
        if request.method == "GET" and request.url.path == "/v1/video/generations/task-mega":
            return httpx.Response(200, json={
                "code": "success",
                "data": {
                    "status": "SUCCESS",
                    "fail_reason": "https://cdn.example/mega.mp4",
                },
            })
        if request.method == "GET" and request.url.host == "cdn.example":
            return httpx.Response(200, content=b"mega-video", headers={"Content-Type": "video/mp4"})
        return httpx.Response(404)

    real_async_client = httpx.AsyncClient
    real_client = httpx.Client

    def async_client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_async_client(*args, **kwargs)

    def client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", async_client_factory)
    monkeypatch.setattr(httpx, "Client", client_factory)

    image = tmp_path / "mega.png"
    image.write_bytes(b"fake-image")
    output = asyncio.run(
        NewApiVideoGenerator().generate_single_video(
            prompt="测试 m-* 扁平接口",
            reference_image_paths=[str(image)],
            duration_sec=5,
            aspect_ratio="9:16",
            resolution="768p",
            model="m-minimax-h3-high",
        )
    )

    payload = captured["payload"]
    assert payload["model"] == "m-minimax-h3-high"
    assert payload["duration"] == 5
    assert payload["resolution"] == "768p"
    assert payload["ratio"] == "9:16"
    assert payload["reference_images"] == ["https://files.example/mega.png"]
    assert "content" not in payload
    assert "width" not in payload
    assert output.data == b"mega-video"


def test_local_image_uses_upload_url_not_base64(monkeypatch, tmp_path):
    from generators import newapi_generator
    from generators import relay_upload

    uploaded = []

    def fake_upload(path):
        uploaded.append(path)
        return "https://files.example/ref.png"

    monkeypatch.setattr(relay_upload, "upload_image", fake_upload)
    image = tmp_path / "ref.png"
    image.write_bytes(b"fake-image")

    assert newapi_generator._to_image_url(str(image)) == "https://files.example/ref.png"
    assert uploaded == [str(image)]
    assert newapi_generator._to_image_url("data:image/png;base64,AAAA") == ""


def test_query_existing_task_can_return_url_only(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET" and request.url.path == "/v2/video/generations/task-url":
            return httpx.Response(
                200,
                json={
                    "status": "succeeded",
                    "content": {"video_url": "https://cdn.example/only-url.mp4"},
                },
            )
        return httpx.Response(404)

    real_async_client = httpx.AsyncClient

    def async_client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_async_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", async_client_factory)
    result = asyncio.run(
        NewApiVideoGenerator().query_existing_task(
            "task-url", "doubao-seedance-2-0-mini", download=False,
        )
    )
    assert result["status"] == "succeeded"
    assert result["video_url"] == "https://cdn.example/only-url.mp4"
    assert result["output"] is None


def _upload_handler(captured: dict, submit_path: str, task_id: str):
    """图片/音频都走 upload-url：按文件名返回各自的公网 file_url。"""

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == "/v1/files/upload-url":
            body = json.loads(request.content)
            name = body.get("filename") or "f.bin"
            return httpx.Response(200, json={
                "upload_url": f"https://cos.example/upload/{name}",
                "file_url": f"https://files.example/{name}",
                "file_id": f"file-{name}",
                "upload_headers": {"Content-Type": body.get("content_type") or "application/octet-stream"},
            })
        if request.method == "PUT" and request.url.host == "cos.example":
            return httpx.Response(200)
        if request.method == "POST" and request.url.path == submit_path:
            captured["payload"] = json.loads(request.content)
            return httpx.Response(200, json={"task_id": task_id, "id": task_id, "status": "queued"})
        if request.method == "GET" and request.url.path.endswith(task_id):
            return httpx.Response(
                200,
                json={"status": "succeeded", "content": {"video_url": "https://cdn.example/ref.mp4"}},
            )
        if request.method == "GET" and request.url.host == "cdn.example":
            return httpx.Response(200, content=b"ref-video", headers={"Content-Type": "video/mp4"})
        return httpx.Response(404)

    return handler


def _install_mocks(monkeypatch, handler, cache_dir=None):
    real_async_client = httpx.AsyncClient
    real_client = httpx.Client

    def async_client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_async_client(*args, **kwargs)

    def client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", async_client_factory)
    monkeypatch.setattr(httpx, "Client", client_factory)
    if cache_dir is not None:
        from generators import relay_upload
        # 上传会把 URL 缓存写进数据目录，单测指到临时目录，别污染真实配置。
        monkeypatch.setattr(relay_upload, "_CACHE", cache_dir / "relay_upload_cache.json")


def test_ark_content_sends_reference_image_and_audio(monkeypatch, tmp_path):
    """标准 content[] 协议：参考图和参考音频都要带 role 传上去，不能被静默丢掉。"""
    import model_catalog
    from generators import ref_audio

    captured = {}
    _install_mocks(monkeypatch, _upload_handler(captured, "/v2/video/generations", "task-ref"), tmp_path)
    # 音频时长探测走 ffprobe，单测里直接给固定值。
    monkeypatch.setattr(ref_audio, "probe_video", lambda path: (7.5, 0, 0))
    monkeypatch.setattr(
        model_catalog, "models_for_active",
        lambda: {"doubao-seedance-2-5": {"capabilities": {"ref_audio_cap": 10, "ref_image_cap": 30}}},
    )

    image = tmp_path / "ref.png"
    image.write_bytes(b"fake-image")
    audio = tmp_path / "a.mp3"
    audio.write_bytes(b"fake-audio")

    asyncio.run(
        NewApiVideoGenerator().generate_single_video(
            prompt="图片1中的人物跟着音频节奏说话",
            reference_image_paths=[str(image)],
            reference_audio_paths=[str(audio)],
            duration_sec=5,
            aspect_ratio="9:16",
            resolution="720p",
            model="doubao-seedance-2-5",
        )
    )

    content = captured["payload"]["content"]
    assert content[0]["type"] == "text"
    roles = {item.get("role") for item in content if isinstance(item, dict)}
    assert "reference_image" in roles
    assert "reference_audio" in roles
    audio_items = [item for item in content if item.get("type") == "audio_url"]
    assert audio_items and audio_items[0]["audio_url"]["url"] == "https://files.example/a.mp3"
    image_items = [item for item in content if item.get("type") == "image_url"]
    assert image_items and image_items[0]["image_url"]["url"] == "https://files.example/ref.png"


def test_mega_flat_sends_reference_audios_array(monkeypatch, tmp_path):
    """m-* 扁平 DTO：音频走 reference_audios 数组，和 reference_images 并列。"""
    import model_catalog
    from generators import ref_audio

    captured = {}
    _install_mocks(monkeypatch, _upload_handler(captured, "/v1/video/generations", "task-mega-ref"), tmp_path)
    monkeypatch.setattr(ref_audio, "probe_video", lambda path: (6.0, 0, 0))
    monkeypatch.setattr(
        model_catalog, "models_for_active",
        lambda: {"m-T3-seedance-2.5": {"capabilities": {"ref_audio_cap": 10, "ref_image_cap": 30}}},
    )

    image = tmp_path / "ref.png"
    image.write_bytes(b"fake-image")
    audio = tmp_path / "a.mp3"
    audio.write_bytes(b"fake-audio")

    asyncio.run(
        NewApiVideoGenerator().generate_single_video(
            prompt="参考音频里的节奏，配合图片1",
            reference_image_paths=[str(image)],
            reference_audio_paths=[str(audio)],
            duration_sec=5,
            aspect_ratio="9:16",
            resolution="768p",
            model="m-T3-seedance-2.5",
        )
    )

    payload = captured["payload"]
    assert payload["reference_images"] == ["https://files.example/ref.png"]
    assert payload["reference_audios"] == ["https://files.example/a.mp3"]
    assert "content" not in payload


def test_yuxi_flat_sends_audio_urls_array(monkeypatch, tmp_path):
    """yx-* 走 channel2 扁平 DTO：参考音频按 audio_urls 数组上传，不能再拦成「协议不支持」。"""
    import model_catalog
    from generators import ref_audio

    captured = {}
    _install_mocks(monkeypatch, _upload_handler(captured, "/v1/video/generations", "task-yx-ref"), tmp_path)
    monkeypatch.setattr(ref_audio, "probe_video", lambda path: (6.0, 0, 0))
    monkeypatch.setattr(
        model_catalog, "models_for_active",
        lambda: {"yx-seedance2.5-flash-jm": {
            "capabilities": {"ref_audio_cap": 5, "ref_image_cap": 10},
            "video_api_style": "channel2_flat",
            "submit_path": "/v1/video/generations",
        }},
    )

    image = tmp_path / "ref.png"
    image.write_bytes(b"fake-image")
    audio = tmp_path / "a.mp3"
    audio.write_bytes(b"fake-audio")

    asyncio.run(
        NewApiVideoGenerator().generate_single_video(
            prompt="参考音频的语气，配合图片1",
            reference_image_paths=[str(image)],
            reference_audio_paths=[str(audio)],
            duration_sec=5,
            aspect_ratio="9:16",
            resolution="720p",
            model="yx-seedance2.5-flash-jm",
        )
    )

    payload = captured["payload"]
    assert payload["image_urls"] == ["https://files.example/ref.png"]
    assert payload["audio_urls"] == ["https://files.example/a.mp3"]
    assert "content" not in payload




def test_gateway_video_model_recognizes_happywan_channels():
    """happywan 视频渠道（m-happywan*）不能被当成非视频模型过滤掉。"""
    assert model_family("m-happywan-m3") == "wan"
    for model_id in ("m-happywan", "m-happywan-m3", "m-happywan-prime-m3"):
        assert is_gateway_video_model(model_id, "api-relay", include_channels=True)
    # 上游把视频端点写成 openai-video 时也要认出来
    assert is_gateway_video_model(
        "some-unknown-channel",
        "api-relay",
        include_channels=True,
        capabilities={"endpoint_types": ["openai", "openai-video"]},
    )
    # 对话模型仍应排除
    assert not is_gateway_video_model("kimi-k3", "api-relay", include_channels=True)


def test_spec_for_routes_yx_and_m_channels_to_flat_endpoint():
    """yx-* 必须先于家族匹配：yx-wan-3.0 不能走 /v2 的 ark_content 协议。"""
    from generators.newapi_models import spec_for

    yx = spec_for("yx-wan-3.0")
    assert yx["param_style"] == "yuxi_flat"
    assert yx["submit_path"] == "/v1/video/generations"

    m_channel = spec_for("m-happywan-m3")
    assert m_channel["param_style"] == "newapi_flat"
    assert m_channel["submit_path"] == "/v1/video/generations"

    # 常规 Seedance 仍走 /v2 content[]
    normal = spec_for("doubao-seedance-2-0-mini")
    assert normal["param_style"] == "ark_content"
    # 内置模型不带 submit_path，提交时默认回落 /v2（见 newapi_generator）
    assert (normal.get("submit_path") or "/v2/video/generations") == "/v2/video/generations"


def test_dynamic_ref_image_cap_not_truncated(monkeypatch, tmp_path):
    """上游给 30 张参考图时，生成阶段不能再按本地静态 9 张截断。"""
    import model_catalog

    captured = {}
    _install_mocks(
        monkeypatch,
        _upload_handler(captured, "/v1/video/generations", "task-ref30"),
        tmp_path,
    )
    monkeypatch.setattr(
        model_catalog, "models_for_active",
        lambda: {"m-T3-seedance-2.5": {"capabilities": {"ref_image_cap": 30}}},
    )
    images = []
    for i in range(12):
        path = tmp_path / f"ref{i}.png"
        path.write_bytes(b"fake-image")
        images.append(str(path))

    asyncio.run(
        NewApiVideoGenerator().generate_single_video(
            prompt="图片1到图片12依次出现",
            reference_image_paths=images,
            duration_sec=5,
            aspect_ratio="9:16",
            resolution="720p",
            model="m-T3-seedance-2.5",
        )
    )
    assert len(captured["payload"]["reference_images"]) == 12


def test_profile_ref_cap_and_build_request_follow_dynamic_cap(monkeypatch, tmp_path):
    """Profile 层的 ref_cap_for / build_request 与前端展示同口径，不截断 30 张模型。"""
    import model_catalog
    from generators import relay_upload
    from generators.profiles.newapi_profile import NewApiProfile

    monkeypatch.setattr(
        model_catalog, "models_for_active",
        lambda: {"m-T3-seedance-2.5": {"capabilities": {"ref_image_cap": 30}}},
    )
    monkeypatch.setattr(
        relay_upload, "upload_image",
        lambda path: f"https://files.example/{Path(path).name}",
    )
    profile = NewApiProfile()
    assert profile.ref_cap_for("m-T3-seedance-2.5") == 30
    images = []
    for i in range(12):
        path = tmp_path / f"img{i}.png"
        path.write_bytes(b"fake-image")
        images.append(str(path))

    body = profile.build_request(
        prompt="图片1到图片12依次出现",
        duration=5,
        aspect="9:16",
        resolution="720p",
        refs={"image": images},
        model="m-T3-seedance-2.5",
    )
    assert len(body["content"]) == 12
