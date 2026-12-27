# -*- coding: utf-8 -*-
"""电脑版本机离线语音转写：视频/音频只在本机处理，不上传供应商。

目录统一放在数据目录的 local-asr 下：
- runtime/   按需下载的 sherpa-onnx / onnxruntime / numpy / ffmpeg 运行库
- models/    SenseVoice 语音包（约 230MB）
- cache/     转写时的临时视频、运行库压缩包，用完即清
"""
from __future__ import annotations

import json
import logging
import os
import platform
import re
import shutil
import sys
import threading
import time
import uuid
import zipfile
from pathlib import Path
from typing import Callable, Optional
from urllib.parse import urlparse

import httpx

from config import settings
from video_probe import probe_mp4

logger = logging.getLogger("video2.local_asr")

ROOT_DIR = settings.data_dir / "local-asr"
RUNTIME_DIR = ROOT_DIR / "runtime"
MODEL_DIR = ROOT_DIR / "models" / "sense-voice"
CACHE_DIR = ROOT_DIR / "cache"

MODEL_FILE = "model.int8.onnx"
TOKENS_FILE = "tokens.txt"
MODEL_BASE_URL = "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main"
RUNTIME_VERSION = "2.0.5"
RUNTIME_ZIP_URL = "https://gitee.com/xuanju-residence/video2/releases/download/asr-runtime-2.0.5/sherpa-runtime-py314-win64.zip"
RUNTIME_MARKER = RUNTIME_DIR / f".ready-{RUNTIME_VERSION}"

TARGET_SAMPLE_RATE = 16000
MAX_VIDEO_BYTES = 400 * 1024 * 1024
USER_AGENT = (
    "Mozilla/5.0 (Linux; Android 12; Pixel 6) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36"
)

_DLL_HANDLES: list = []
_LOCK = threading.RLock()
_CANCEL = threading.Event()
_JOB: Optional[dict] = None


class _Cancelled(Exception):
    pass


def _platform_supported() -> bool:
    return sys.platform == "win32" and platform.machine().lower() in ("amd64", "x86_64")


def _model_files() -> tuple[Path, Path]:
    return MODEL_DIR / MODEL_FILE, MODEL_DIR / TOKENS_FILE


def _runtime_ready() -> bool:
    return RUNTIME_MARKER.is_file() and (RUNTIME_DIR / "sherpa_onnx").is_dir()


def _installed() -> bool:
    model, tokens = _model_files()
    return _runtime_ready() and model.is_file() and tokens.is_file()


def _ensure_runtime_path() -> None:
    if not _runtime_ready():
        raise RuntimeError("离线运行库未安装，请先下载离线语音包")
    if str(RUNTIME_DIR) not in sys.path:
        sys.path.insert(0, str(RUNTIME_DIR))
    # PyInstaller 打包后扩展模块的依赖 DLL 搜索路径更严格：把运行库里所有含 DLL 的目录同时加到
    # add_dll_directory 和 PATH，否则 av/_bundle 会报“找不到指定的模块”。
    dll_dirs: list[str] = []
    for root, _dirs, files in os.walk(RUNTIME_DIR):
        if any(name.lower().endswith(".dll") for name in files):
            dll_dirs.append(root)
    for path in dll_dirs:
        if hasattr(os, "add_dll_directory"):
            try:
                _DLL_HANDLES.append(os.add_dll_directory(path))
            except OSError:
                pass
    if dll_dirs:
        os.environ["PATH"] = os.pathsep.join(dll_dirs + [os.environ.get("PATH", "")])


def _model_size() -> int:
    total = 0
    for path in _model_files():
        try:
            total += path.stat().st_size
        except OSError:
            pass
    return total


def _job_snapshot() -> Optional[dict]:
    with _LOCK:
        if _JOB is None:
            return None
        data = dict(_JOB)
        if isinstance(data.get("progress"), dict):
            data["progress"] = dict(data["progress"])
        return data


def _set_progress(stage: str, **extra) -> None:
    with _LOCK:
        if _JOB is None or _JOB.get("state") != "running":
            return
        progress = {"stage": stage, **extra}
        _JOB["progress"] = progress
        _JOB["updated_at"] = time.time()


def _run_job(kind: str, runner: Callable[[], dict]) -> Optional[dict]:
    global _JOB
    with _LOCK:
        if _JOB and _JOB.get("state") == "running":
            raise RuntimeError("正在处理本机转写或下载语音包，请稍候")
        _CANCEL.clear()
        _JOB = {
            "id": uuid.uuid4().hex,
            "kind": kind,
            "state": "running",
            "progress": None,
            "result": None,
            "error": None,
            "started_at": time.time(),
            "updated_at": time.time(),
        }
        job_id = _JOB["id"]

    def target() -> None:
        global _JOB
        try:
            result = runner()
            with _LOCK:
                if _JOB and _JOB.get("id") == job_id:
                    _JOB.update(
                        state="done",
                        progress={**( _JOB.get("progress") or {}), "stage": "done", "percent": 100},
                        result=result,
                        updated_at=time.time(),
                    )
        except _Cancelled as exc:
            with _LOCK:
                if _JOB and _JOB.get("id") == job_id:
                    _JOB.update(
                        state="cancelled",
                        error=str(exc) or "已取消",
                        updated_at=time.time(),
                    )
        except Exception as exc:  # noqa: BLE001 - 任务错误统一回传给界面
            logger.warning("本机转写任务失败 kind=%s error=%s", kind, exc)
            with _LOCK:
                if _JOB and _JOB.get("id") == job_id:
                    _JOB.update(state="error", error=str(exc), updated_at=time.time())

    threading.Thread(target=target, name=f"local-asr-{kind}", daemon=True).start()
    return _job_snapshot()


def status() -> dict:
    with _LOCK:
        busy = bool(_JOB and _JOB.get("state") == "running")
    return {
        "supported": _platform_supported(),
        "installed": _installed(),
        "model_size": _model_size(),
        "root_dir": str(ROOT_DIR),
        "model_dir": str(MODEL_DIR),
        "busy": busy,
        "engine": "sherpa-onnx",
        "model": "SenseVoice int8" if _installed() else "",
    }


def _cleanup_cache() -> None:
    try:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
    except OSError:
        return
    for path in CACHE_DIR.glob("peer_video_*"):
        try:
            if path.is_file():
                path.unlink()
        except OSError:
            pass


def _download_file(
    url: str,
    dest: Path,
    *,
    file_label: str,
    progress: Callable[[dict], None],
    referer: str = "",
) -> int:
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    existing = part.stat().st_size if part.is_file() else 0
    headers = {"User-Agent": USER_AGENT}
    if referer:
        headers["Referer"] = referer
    if existing:
        headers["Range"] = f"bytes={existing}-"
    timeout = httpx.Timeout(connect=20.0, read=60.0, write=30.0, pool=20.0)
    with httpx.Client(timeout=timeout, follow_redirects=True, headers=headers) as client:
        with client.stream("GET", url) as response:
            if response.status_code == 416 and existing:
                return existing
            if response.status_code not in (200, 206):
                raise RuntimeError(f"下载{file_label}失败（HTTP {response.status_code}）")
            content_type = (response.headers.get("content-type") or "").lower()
            if "text/html" in content_type or "application/json" in content_type:
                raise RuntimeError(f"{file_label}下载地址返回了网页（可能已失效）")
            if response.status_code == 200:
                existing = 0
                mode = "wb"
            else:
                mode = "ab"
            total_header = response.headers.get("content-length") or "0"
            try:
                total = existing + int(total_header)
            except ValueError:
                total = 0
            if total > MAX_VIDEO_BYTES and file_label == "视频":
                raise RuntimeError("视频文件超过 400MB，已停止下载")
            received = existing
            last_emit = 0.0
            progress({"stage": "downloading", "file": file_label, "received": received, "total": total, "percent": 0})
            with open(part, mode) as out:
                for chunk in response.iter_bytes(chunk_size=256 * 1024):
                    if _CANCEL.is_set():
                        raise _Cancelled("已取消")
                    out.write(chunk)
                    received += len(chunk)
                    if received > MAX_VIDEO_BYTES:
                        raise RuntimeError(f"{file_label}超过 400MB，已停止下载")
                    now = time.time()
                    if now - last_emit > 0.2:
                        last_emit = now
                        percent = int(received * 100 / total) if total > 0 else 0
                        progress({
                            "stage": "downloading",
                            "file": file_label,
                            "received": received,
                            "total": total,
                            "percent": min(percent, 99),
                        })
            if received < 100_000 and file_label == "视频":
                raise RuntimeError("视频下载不完整")
    _replace_path(part, dest)
    return dest.stat().st_size


def _download_model_file(url: str, dest: Path, label: str, stage_file: str) -> None:
    def on_progress(data: dict) -> None:
        total = int(data.get("total") or 0)
        received = int(data.get("received") or 0)
        percent = int(received * 100 / total) if total else 0
        _set_progress("download", file=stage_file, received=received, total=total, percent=min(percent, 99))

    _download_file(url, dest, file_label=label, progress=on_progress)


def _replace_path(src: Path, dst: Path, retries: int = 15) -> None:
    # Windows 上刚解压/刚写完的大文件常被杀毒软件短暂占用，重命名会报拒绝访问，稍等重试。
    for attempt in range(retries):
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if attempt == retries - 1:
                raise
            time.sleep(0.5)


def _extract_runtime(zip_path: Path) -> None:
    tmp = ROOT_DIR / "runtime.tmp"
    if tmp.exists():
        shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True, exist_ok=True)
    root = tmp.resolve()
    with zipfile.ZipFile(zip_path) as archive:
        for member in archive.infolist():
            target = (tmp / member.filename).resolve()
            if not str(target).startswith(str(root)):
                raise RuntimeError("离线运行库压缩包内容不安全")
        archive.extractall(tmp)
    if RUNTIME_DIR.exists():
        shutil.rmtree(RUNTIME_DIR, ignore_errors=True)
    _replace_path(tmp, RUNTIME_DIR)
    RUNTIME_MARKER.write_text(RUNTIME_VERSION, encoding="utf-8")


def _ensure_runtime_downloaded() -> None:
    if _runtime_ready():
        return
    ROOT_DIR.mkdir(parents=True, exist_ok=True)
    zip_path = CACHE_DIR / "runtime.zip"

    def on_progress(data: dict) -> None:
        total = int(data.get("total") or 0)
        received = int(data.get("received") or 0)
        percent = int(received * 100 / total) if total else 0
        _set_progress("download", file="runtime", received=received, total=total, percent=min(percent, 99))

    _download_file(RUNTIME_ZIP_URL, zip_path, file_label="运行库", progress=on_progress)
    try:
        _extract_runtime(zip_path)
    finally:
        try:
            zip_path.unlink()
        except OSError:
            pass


def start_download_model(base_url: str = "") -> Optional[dict]:
    if not _platform_supported():
        raise RuntimeError("当前系统不支持本机离线转写")

    base = str(base_url or MODEL_BASE_URL).strip().rstrip("/")

    def runner() -> dict:
        MODEL_DIR.mkdir(parents=True, exist_ok=True)
        _cleanup_cache()
        _ensure_runtime_downloaded()
        model_path, tokens_path = _model_files()
        if not tokens_path.is_file():
            _download_model_file(f"{base}/{TOKENS_FILE}", tokens_path, "词表", TOKENS_FILE)
        if not model_path.is_file():
            _download_model_file(f"{base}/{MODEL_FILE}", model_path, "模型", MODEL_FILE)
        _ensure_runtime_path()
        return status()

    return _run_job("model", runner)


def delete_model() -> dict:
    with _LOCK:
        if _JOB and _JOB.get("state") == "running":
            raise RuntimeError("正在处理中，请先取消后再删除")
    for path in (
        MODEL_DIR / MODEL_FILE,
        MODEL_DIR / TOKENS_FILE,
        MODEL_DIR / (MODEL_FILE + ".part"),
        MODEL_DIR / (TOKENS_FILE + ".part"),
    ):
        try:
            if path.is_file():
                path.unlink()
        except OSError:
            pass
    _cleanup_cache()
    return {"ok": True}


def cancel_job() -> dict:
    with _LOCK:
        running = bool(_JOB and _JOB.get("state") == "running")
    if running:
        _CANCEL.set()
    return {"ok": running}


# ── 抖音视频解析 / 下载 ────────────────────────────────────────────────

def _http_get_page(url: str) -> tuple[str, str]:
    headers = {
        "User-Agent": USER_AGENT,
        "Referer": "https://www.douyin.com/",
        "Accept-Language": "zh-CN,zh;q=0.9",
    }
    with httpx.Client(timeout=30, follow_redirects=True, headers=headers) as client:
        response = client.get(url)
        response.raise_for_status()
        return str(response.url), response.text[:5 * 1024 * 1024]


def _parse_router_data(html: str) -> Optional[dict]:
    marker = html.find("_ROUTER_DATA")
    if marker < 0:
        return None
    eq = html.find("=", marker)
    if eq < 0:
        return None
    start = html.find("{", eq)
    if start < 0:
        return None
    end = html.find("</script>", start)
    text = html[start:end if end > 0 else len(html)].strip()
    while text.endswith(";") or text.endswith(" "):
        text = text[:-1].strip()
    try:
        data = json.loads(text)
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def _find_video_item(router: dict) -> Optional[dict]:
    loader = router.get("loaderData")
    if not isinstance(loader, dict):
        return None
    for page in loader.values():
        if not isinstance(page, dict):
            continue
        info = page.get("videoInfoRes") or page.get("noteInfoRes")
        if not isinstance(info, dict):
            continue
        items = info.get("item_list")
        if isinstance(items, list) and items and isinstance(items[0], dict):
            return items[0]
    return None


def _extract_filter_notice(router: dict) -> str:
    loader = router.get("loaderData")
    if not isinstance(loader, dict):
        return ""
    for page in loader.values():
        if not isinstance(page, dict):
            continue
        info = page.get("videoInfoRes") or page.get("noteInfoRes")
        if not isinstance(info, dict):
            continue
        filters = info.get("filter_list")
        if not isinstance(filters, list):
            continue
        for item in filters:
            if not isinstance(item, dict):
                continue
            notice = str(item.get("notice") or "").strip()
            if notice:
                return notice
            detail = str(item.get("detail_msg") or "").strip()
            if detail:
                return detail
    return ""


def _extract_author(item: dict) -> Optional[dict]:
    author = item.get("author")
    if not isinstance(author, dict):
        return None
    out: dict = {}
    unique_id = str(author.get("unique_id") or "")
    if unique_id and unique_id != "0":
        out["unique_id"] = unique_id
    short_id = str(author.get("short_id") or "")
    if short_id and short_id != "0":
        out["short_id"] = short_id
    uid = str(author.get("uid") or "")
    if uid:
        out["platform_uid"] = uid
    sec_uid = str(author.get("sec_uid") or "")
    if sec_uid:
        out["sec_uid"] = sec_uid
    nickname = str(author.get("nickname") or "")
    if nickname:
        out["nickname"] = nickname
    avatar_list = (author.get("avatar_thumb") or {}).get("url_list") if isinstance(author.get("avatar_thumb"), dict) else None
    if isinstance(avatar_list, list) and avatar_list:
        out["avatar_url"] = str(avatar_list[0] or "")
    out["follower_count"] = int(author.get("follower_count") or 0)
    return out


def _parse_video_html(html: str) -> dict:
    parsed = {
        "candidates": [],
        "author": None,
        "notice": "",
        "desc_text": "",
        "cover_url": "",
        "duration_ms": 0,
        "is_image": False,
    }
    candidates: list[str] = []
    author: Optional[dict] = None
    notice = ""
    router = _parse_router_data(html) if html else None
    if router:
        notice = _extract_filter_notice(router)
        item = _find_video_item(router)
        if item:
            author = _extract_author(item)
            video = item.get("video") if isinstance(item.get("video"), dict) else {}
            parsed["desc_text"] = str(item.get("desc") or item.get("caption") or "").strip()
            cover = video.get("cover") if isinstance(video.get("cover"), dict) else {}
            cover_list = cover.get("url_list") if isinstance(cover.get("url_list"), list) else []
            if cover_list:
                parsed["cover_url"] = str(cover_list[0] or "")
            parsed["duration_ms"] = int(video.get("duration") or 0)
            images = item.get("images")
            parsed["is_image"] = isinstance(images, list) and len(images) > 0
            for key in ("play_addr", "download_addr"):
                addr = video.get(key)
                url_list = addr.get("url_list") if isinstance(addr, dict) else None
                if isinstance(url_list, list):
                    for raw in url_list:
                        value = str(raw or "").replace("playwm", "play")
                        if value and value not in candidates:
                            candidates.append(value)
            play_addr = video.get("play_addr") if isinstance(video.get("play_addr"), dict) else {}
            uri = str(play_addr.get("uri") or "")
            if uri:
                for host in ("https://aweme.snssdk.com", "https://www.iesdouyin.com"):
                    candidate = f"{host}/aweme/v1/play/?video_id={uri}&ratio=720p&line=0"
                    if candidate not in candidates:
                        candidates.append(candidate)
    if not candidates and html:
        m = re.search(r'"play_addr"\s*:\s*\{[^}]*"url_list"\s*:\s*\[\s*"([^"]+)"', html)
        if m:
            candidates.append(m.group(1).replace("playwm", "play"))
    parsed["candidates"] = candidates
    parsed["author"] = author
    parsed["notice"] = notice
    return parsed


def _resolve_video_full(url: str, aweme_id: str) -> dict:
    page_url = str(url or "").strip()
    if not page_url and aweme_id:
        page_url = f"https://www.iesdouyin.com/share/video/{aweme_id}/"
    if not page_url:
        raise RuntimeError("缺少作品链接")
    result = {
        "candidates": [],
        "author": None,
        "aweme_id": aweme_id,
        "notice": "",
        "final_url": page_url,
        "desc_text": "",
        "cover_url": "",
        "duration_ms": 0,
        "is_image": False,
        "video_url": "",
    }
    if any(marker in page_url for marker in (".mp4", "/aweme/v1/play", "douyinvod.com")):
        result["candidates"] = [page_url]
        result["video_url"] = page_url
        return result

    final_url, html = page_url, ""
    first_error: Optional[Exception] = None
    try:
        final_url, html = _http_get_page(page_url)
    except httpx.HTTPError as exc:
        first_error = exc
    result["final_url"] = final_url

    resolved_id = aweme_id
    match = (
        re.search(r"/(?:video|note|slides)/(\d{10,25})", final_url)
        or re.search(r"/(?:video|note|slides)/(\d{10,25})", page_url)
        or re.search(r"[?&](?:modal_id|aweme_id|vid)=(\d{10,25})", page_url)
    )
    if match:
        resolved_id = match.group(1)
    result["aweme_id"] = resolved_id

    parsed = _parse_video_html(html)
    # www.douyin.com/video/<id> 页面可能不再带 _ROUTER_DATA；换 iesdouyin 分享页再解析一次。
    if (not parsed["candidates"] and not parsed["author"]) and resolved_id and "iesdouyin.com/share/video/" not in page_url:
        fallback_url = f"https://www.iesdouyin.com/share/video/{resolved_id}/"
        try:
            fb_final, fb_html = _http_get_page(fallback_url)
            fb_parsed = _parse_video_html(fb_html)
            if fb_parsed["candidates"] or fb_parsed["author"]:
                final_url, html, parsed = fb_final, fb_html, fb_parsed
                first_error = None
        except httpx.HTTPError:
            pass
    if first_error is not None and not parsed["candidates"] and not parsed["author"]:
        raise RuntimeError(f"打开分享页失败：{first_error}") from first_error

    result.update(parsed)
    result["final_url"] = final_url
    if resolved_id:
        result["video_url"] = f"https://www.douyin.com/video/{resolved_id}"
    else:
        result["video_url"] = final_url
    return result


def _resolve_video(url: str, aweme_id: str) -> tuple[list[str], Optional[dict], str, str]:
    data = _resolve_video_full(url, aweme_id)
    return data["candidates"], data["author"], data["aweme_id"], data["notice"]


def resolve_link(url: str, aweme_id: str = "") -> dict:
    """本机解析抖音分享页（不经过供应商接口、不扣费），返回作品与作者信息。"""
    raw = str(url or "").strip()
    match = re.search(r"https?://[^\s，。、「」『』【】<>\"']+", raw)
    page_url = (match.group(0).rstrip(".,);") if match else raw)
    if not page_url and aweme_id:
        page_url = f"https://www.iesdouyin.com/share/video/{aweme_id}/"
    host = (urlparse(page_url).hostname or "").lower()
    if not any(host == item or host.endswith("." + item) for item in ("douyin.com", "iesdouyin.com")):
        raise RuntimeError("仅支持解析抖音分享链接")
    data = _resolve_video_full(page_url, aweme_id)
    if not data["candidates"] and not data["author"]:
        if data["notice"]:
            raise RuntimeError(f"该作品无法访问：{data['notice']}")
        raise RuntimeError("本机解析失败（抖音页面可能已更新或需要验证）")
    return {
        "aweme_id": data["aweme_id"],
        "desc_text": data["desc_text"],
        "cover_url": data["cover_url"],
        "video_url": data["video_url"],
        "duration_ms": data["duration_ms"],
        "is_image": bool(data["is_image"]),
        "author": data["author"] or {},
    }

def _download_video(candidates: list[str]) -> tuple[Path, int]:
    _cleanup_cache()
    last_error = "下载视频失败"
    for candidate in candidates:
        dest = CACHE_DIR / f"peer_video_{int(time.time() * 1000)}.mp4"
        try:
            def on_progress(data: dict) -> None:
                _set_progress(
                    "downloading",
                    percent=int(data.get("percent") or 0),
                    received=int(data.get("received") or 0),
                    total=int(data.get("total") or 0),
                )

            size = _download_file(
                candidate,
                dest,
                file_label="视频",
                progress=on_progress,
                referer="https://www.douyin.com/",
            )
            return dest, size
        except _Cancelled:
            _safe_unlink(dest)
            raise
        except Exception as exc:  # noqa: BLE001 - 尝试下一个候选地址
            last_error = str(exc)
            _safe_unlink(dest)
    raise RuntimeError(f"下载视频失败：{last_error}")


def _safe_unlink(path: Path) -> None:
    try:
        if path.is_file():
            path.unlink()
    except OSError:
        pass


def _decode_audio(video: Path):
    """用运行库自带的 ffmpeg 把视频音轨解成 16k 单声道 float32 采样。"""
    import subprocess
    import numpy as np

    ffmpeg = RUNTIME_DIR / "ffmpeg" / "ffmpeg.exe"
    if not ffmpeg.is_file():
        raise RuntimeError("离线运行库缺少 ffmpeg，请删除语音包后重新下载")
    _set_progress("extracting", percent=0)
    try:
        completed = subprocess.run(
            [
                str(ffmpeg), "-hide_banner", "-loglevel", "error",
                "-i", str(video), "-vn", "-ac", "1", "-ar", str(TARGET_SAMPLE_RATE),
                "-f", "s16le", "-",
            ],
            capture_output=True,
            timeout=300,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise RuntimeError(f"抽取音频失败：{exc}") from exc
    if completed.returncode != 0:
        detail = (completed.stderr or b"").decode("utf-8", "ignore").strip()[:200]
        raise RuntimeError(f"抽取音频失败：{detail or '没有可识别的音轨（可能是图文或纯音乐）'}")
    if not completed.stdout:
        raise RuntimeError("该作品没有可识别的音轨（可能是图文或纯音乐）")
    _set_progress("extracting", percent=100)
    samples = np.frombuffer(completed.stdout, dtype=np.int16).astype(np.float32) / 32768.0
    return samples


def _recognize(samples) -> tuple[str, list[dict], float, float]:
    import numpy as np
    import sherpa_onnx

    model_path, tokens_path = _model_files()
    saved = time.time()
    recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=str(model_path),
        tokens=str(tokens_path),
        num_threads=2,
        use_itn=True,
        language="zh",
    )
    load_ms = (time.time() - saved) * 1000

    chunk_seconds = 20
    chunk_len = chunk_seconds * TARGET_SAMPLE_RATE
    total = len(samples)
    chunks = max(1, (total + chunk_len - 1) // chunk_len)
    texts: list[str] = []
    segments: list[dict] = []
    start_asr = time.time()
    for index in range(chunks):
        if _CANCEL.is_set():
            raise _Cancelled("已取消")
        start = index * chunk_len
        chunk = samples[start:start + chunk_len]
        stream = recognizer.create_stream()
        stream.accept_waveform(TARGET_SAMPLE_RATE, chunk)
        recognizer.decode_stream(stream)
        text = str(getattr(stream.result, "text", "") or "").strip()
        if text:
            texts.append(text)
            segments.append({
                "start_ms": int(start * 1000 / TARGET_SAMPLE_RATE),
                "end_ms": int(min(total, start + chunk_len) * 1000 / TARGET_SAMPLE_RATE),
                "text": text,
            })
        _set_progress(
            "transcribing",
            percent=int((index + 1) * 100 / chunks),
            chunk=index + 1,
            chunks=chunks,
        )
    asr_ms = (time.time() - start_asr) * 1000
    return "".join(texts), segments, load_ms, asr_ms


def start_transcribe(url: str, aweme_id: str = "") -> Optional[dict]:
    if not _platform_supported():
        raise RuntimeError("当前系统不支持本机离线转写")
    if not _installed():
        raise RuntimeError("离线语音包未安装，请先在监控设置中下载（约 300MB）")

    def runner() -> dict:
        total_start = time.time()
        _set_progress("resolving", percent=0)
        candidates, author, _resolved_id, notice = _resolve_video(url, aweme_id)
        if not candidates:
            if notice:
                raise RuntimeError(f"无法访问：{notice}，该作品可能已删除或仅自己可见")
            raise RuntimeError("解析视频地址失败（抖音页面可能已更新或需要验证）")
        _ensure_runtime_path()
        video_path: Optional[Path] = None
        keep_video = False
        try:
            _set_progress("downloading", percent=0, received=0, total=0)
            video_path, video_bytes = _download_video(candidates)
            video_duration, video_width, video_height = probe_mp4(video_path)
            _set_progress("extracting", percent=0)
            extract_start = time.time()
            samples = _decode_audio(video_path)
            extract_ms = (time.time() - extract_start) * 1000
            _set_progress("transcribing", percent=0, chunk=0, chunks=0)
            text, segments, model_load_ms, asr_ms = _recognize(samples)
            if not text:
                raise RuntimeError("没有识别到口播内容（可能是纯音乐或无人声）")
            # 转写成功后保留视频，供「同时带入原视频作参考视频」复用；下次下载/删除语音包时清理。
            keep_video = True
            return {
                "text": text,
                "duration_ms": int(len(samples) * 1000 / TARGET_SAMPLE_RATE),
                "segments": segments,
                "elapsed_ms": int((time.time() - total_start) * 1000),
                "video_bytes": video_bytes,
                "video_path": str(video_path),
                "video_name": video_path.name,
                "video_duration_sec": video_duration,
                "video_width": video_width,
                "video_height": video_height,
                "audio_ms": int(len(samples) * 1000 / TARGET_SAMPLE_RATE),
                "extract_ms": int(extract_ms),
                "asr_ms": int(asr_ms),
                "model_load_ms": int(model_load_ms),
                "author": author,
            }
        finally:
            if video_path is not None and not keep_video:
                _safe_unlink(video_path)
            if not keep_video:
                _cleanup_cache()

    return _run_job("transcribe", runner)


def start_download_video(url: str, aweme_id: str = "") -> Optional[dict]:
    """只下载抖音原视频到缓存并返回本地路径，不转写、不需要离线语音包。"""
    if not _platform_supported():
        raise RuntimeError("当前系统不支持本机下载视频")

    def runner() -> dict:
        total_start = time.time()
        _set_progress("resolving", percent=0)
        candidates, author, _resolved_id, notice = _resolve_video(url, aweme_id)
        if not candidates:
            if notice:
                raise RuntimeError(f"无法访问：{notice}，该作品可能已删除或仅自己可见")
            raise RuntimeError("解析视频地址失败（抖音页面可能已更新或需要验证）")
        _set_progress("downloading", percent=0, received=0, total=0)
        video_path, video_bytes = _download_video(candidates)
        duration, width, height = probe_mp4(video_path)
        return {
            "video_path": str(video_path),
            "video_name": video_path.name,
            "video_bytes": video_bytes,
            "duration_sec": duration,
            "width": width,
            "height": height,
            "author": author,
            "elapsed_ms": int((time.time() - total_start) * 1000),
        }

    return _run_job("video", runner)
