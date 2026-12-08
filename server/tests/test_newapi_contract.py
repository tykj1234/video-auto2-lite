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

from generators.newapi_generator import NewApiVideoGenerator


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
