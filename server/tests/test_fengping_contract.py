# -*- coding: utf-8 -*-
"""验证迁移后的官转生成器确实使用 /v2 + reference_image 契约。"""
from __future__ import annotations

import asyncio
import json
import os
import tempfile
from pathlib import Path

os.environ["RELAY_BASE_URL"] = "https://relay.example"
os.environ["RELAY_API_KEY"] = "test-key"
os.environ["FENGPING_REF_MODE"] = "multi"

import httpx

from generators.fengping_generator import FengpingVideoGenerator


def test_v2_payload_and_download(monkeypatch):
    captured = {}

    def handler(request: httpx.Request) -> httpx.Response:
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

    real_client = httpx.AsyncClient

    def client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", client_factory)

    with tempfile.TemporaryDirectory() as tmp:
        image = Path(tmp) / "ref.png"
        image.write_bytes(b"fake-image")
        generator = FengpingVideoGenerator()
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
    assert payload["content"][1]["image_url"]["url"].startswith("data:image/png;base64,")
    assert output.data == b"fake-video"
