# -*- coding: utf-8 -*-
"""参考视频复用相关：纯 Python MP4 探测、本机下载/转写保留原视频。"""
from __future__ import annotations

import os
import struct
import time

os.environ.setdefault("VIDEO2_ACCESS_TOKEN", "test-token")

from fastapi.testclient import TestClient


def _box(kind: bytes, payload: bytes) -> bytes:
    return struct.pack(">I", 8 + len(payload)) + kind + payload


def _make_mp4(duration_ms: int = 12500, width: int = 720, height: int = 1280) -> bytes:
    mvhd = _box(
        b"mvhd",
        struct.pack(">BBBBIIII", 0, 0, 0, 0, 0, 0, 1000, duration_ms)
        + b"\x00" * 80,
    )
    tkhd = _box(
        b"tkhd",
        struct.pack(">BBBBIIIII", 0, 0, 0, 0, 0, 0, 0, 0, 0)
        + b"\x00" * 52
        + struct.pack(">II", width << 16, height << 16),
    )
    trak = _box(b"trak", tkhd)
    moov = _box(b"moov", mvhd + trak)
    return _box(b"ftyp", b"isom\x00\x00\x02\x00") + moov


def test_probe_mp4_reads_duration_and_size(tmp_path):
    from video_probe import probe_mp4

    path = tmp_path / "demo.mp4"
    path.write_bytes(_make_mp4())
    duration, width, height = probe_mp4(path)
    assert abs(duration - 12.5) < 0.01
    assert (width, height) == (720, 1280)
    assert probe_mp4(tmp_path / "missing.mp4") == (0.0, 0, 0)


def test_local_asr_download_video_endpoint(monkeypatch):
    import local_asr
    from main import app

    monkeypatch.setattr(
        local_asr,
        "start_download_video",
        lambda url, aweme_id="": {"id": "job-v", "kind": "video", "state": "running"},
    )
    with TestClient(app) as client:
        resp = client.post(
            "/api/v1/local-asr/video",
            headers={"Authorization": "Bearer test-token"},
            json={"url": "https://www.douyin.com/video/1", "aweme_id": "1"},
        )
        assert resp.status_code == 200
        assert resp.json()["job"]["id"] == "job-v"


def _wait_job(local_asr, timeout: float = 5.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        snapshot = local_asr._job_snapshot()
        if snapshot and snapshot.get("state") != "running":
            return snapshot
        time.sleep(0.05)
    raise AssertionError("job did not finish")


def test_start_download_video_keeps_file(tmp_path, monkeypatch):
    import local_asr

    video = tmp_path / "peer_video_1.mp4"
    video.write_bytes(_make_mp4(8000, 720, 1280))
    monkeypatch.setattr(local_asr, "_platform_supported", lambda: True)
    monkeypatch.setattr(
        local_asr,
        "_resolve_video",
        lambda url, aweme_id="": (["https://v.example/a.mp4"], None, "1", ""),
    )
    monkeypatch.setattr(
        local_asr,
        "_download_video",
        lambda candidates: (video, video.stat().st_size),
    )
    local_asr.start_download_video("https://www.douyin.com/video/1", "1")
    job = _wait_job(local_asr)
    assert job["state"] == "done", job
    result = job["result"]
    assert result["video_path"] == str(video)
    assert result["video_bytes"] == video.stat().st_size
    assert abs(result["duration_sec"] - 8.0) < 0.01
    assert (result["width"], result["height"]) == (720, 1280)
    assert video.exists()


def test_transcribe_keeps_video_on_success(tmp_path, monkeypatch):
    import local_asr

    video = tmp_path / "peer_video_2.mp4"
    video.write_bytes(_make_mp4(9000, 1080, 1920))
    monkeypatch.setattr(local_asr, "_installed", lambda: True)
    monkeypatch.setattr(local_asr, "_ensure_runtime_path", lambda: None)
    monkeypatch.setattr(
        local_asr,
        "_resolve_video",
        lambda url, aweme_id="": (["https://v.example/a.mp4"], None, "2", ""),
    )
    monkeypatch.setattr(
        local_asr,
        "_download_video",
        lambda candidates: (video, video.stat().st_size),
    )
    monkeypatch.setattr(local_asr, "_decode_audio", lambda path: [0.0] * 16000)
    monkeypatch.setattr(local_asr, "_recognize", lambda samples: ("测试文案", [], 0, 0))
    local_asr.start_transcribe("https://www.douyin.com/video/2", "2")
    job = _wait_job(local_asr)
    assert job["state"] == "done", job
    result = job["result"]
    assert result["text"] == "测试文案"
    assert result["video_path"] == str(video)
    assert result["video_duration_sec"] == 9.0
    assert video.exists()


def _router_html() -> str:
    payload = {
        "loaderData": {
            "video_(id)/page": {
                "videoInfoRes": {
                    "item_list": [{
                        "aweme_id": "7723316148678368858",
                        "desc": "#灭霸 #漫威  #网管 #网吧#我是灭霸",
                        "author": {
                            "unique_id": "240409Kq",
                            "short_id": "1125796483",
                            "uid": "111",
                            "sec_uid": "MS4w-test",
                            "nickname": "爱吃恰巴塔.",
                            "follower_count": 123,
                            "avatar_thumb": {"url_list": ["https://img.example/a.jpeg"]},
                        },
                        "video": {
                            "duration": 47809,
                            "play_addr": {"url_list": ["https://v.example/playwm/a.mp4"], "uri": "vid1"},
                            "cover": {"url_list": ["https://img.example/cover.webp"]},
                        },
                    }]
                }
            }
        }
    }
    import json
    return '<script>_ROUTER_DATA = ' + json.dumps(payload, ensure_ascii=False) + '</script>'


def test_resolve_link_parses_douyin_share_text(monkeypatch):
    import local_asr

    monkeypatch.setattr(
        local_asr,
        "_http_get_page",
        lambda url: ("https://www.iesdouyin.com/share/video/7723316148678368858/", _router_html()),
    )
    text = (
        "7.99 复制打开抖音，看看【爱吃恰巴塔.的作品】# 灭霸 # 漫威 # 网管 # 网吧# 我是灭霸... "
        "https://v.douyin.com/bDb2j08zqw0/ 02/24 :4pm o@D.ho xfo:/"
    )
    data = local_asr.resolve_link(text)
    assert data["aweme_id"] == "7723316148678368858"
    assert data["desc_text"].startswith("#灭霸")
    assert data["video_url"] == "https://www.douyin.com/video/7723316148678368858"
    assert data["cover_url"] == "https://img.example/cover.webp"
    assert data["duration_ms"] == 47809
    assert data["is_image"] is False
    assert data["author"]["nickname"] == "爱吃恰巴塔."
    assert data["author"]["unique_id"] == "240409Kq"
    assert data["author"]["sec_uid"] == "MS4w-test"
    assert data["author"]["platform_uid"] == "111"


def test_resolve_link_rejects_non_douyin_host():
    import local_asr

    try:
        local_asr.resolve_link("https://example.com/video/1")
    except RuntimeError as exc:
        assert "抖音" in str(exc)
    else:
        raise AssertionError("应拒绝非抖音域名")


def test_local_asr_resolve_endpoint(monkeypatch):
    import local_asr
    from main import app

    monkeypatch.setattr(
        local_asr,
        "resolve_link",
        lambda url, aweme_id="": {"aweme_id": "7723316148678368858", "desc_text": "文案", "author": {"nickname": "作者"}},
    )
    with TestClient(app) as client:
        resp = client.post(
            "/api/v1/local-asr/resolve",
            headers={"Authorization": "Bearer test-token"},
            json={"url": "https://v.douyin.com/bDb2j08zqw0/", "aweme_id": ""},
        )
        assert resp.status_code == 200
        assert resp.json()["work"]["aweme_id"] == "7723316148678368858"


def test_resolve_canonical_douyin_url_falls_back_to_iesdouyin(monkeypatch):
    import local_asr

    calls = []

    def fake_get(url):
        calls.append(url)
        if "iesdouyin.com/share/video/" in url:
            return url, _router_html()
        return url, "<html></html>"

    monkeypatch.setattr(local_asr, "_http_get_page", fake_get)
    data = local_asr._resolve_video_full("https://www.douyin.com/video/7723316148678368858", "")
    assert data["aweme_id"] == "7723316148678368858"
    assert len(data["candidates"]) >= 1
    assert data["author"]["nickname"] == "爱吃恰巴塔."
    assert any("iesdouyin.com/share/video/7723316148678368858/" in item for item in calls)
