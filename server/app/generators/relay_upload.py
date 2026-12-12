# -*- coding: utf-8 -*-
"""中转素材上传：本地图片 → 预签名直传 → 公网 file_url。

用于 -jy（剪映）渠道参考图。协议：
  POST {base}/v1/files/upload-url {filename,size,content_type}
    → {upload_url, file_url, file_id}
  PUT upload_url 文件字节
  POST {base}/v1/files/read-url {file_id} → 续签 file_url
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import time
from pathlib import Path
from typing import Optional

import httpx

from config import settings
from relay_config import get_api_key, get_base_url

logger = logging.getLogger("video2.relay_upload")

_ALLOWED_IMAGES = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".gif": "image/gif",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
}
_ALLOWED_VIDEOS = {".mp4": "video/mp4", ".mov": "video/quicktime"}
_ALLOWED_AUDIOS = {".mp3": "audio/mpeg", ".wav": "audio/wav"}
_MAX_IMAGE = 10 * 1024 * 1024
_MAX_VIDEO = 50 * 1024 * 1024
_MAX_AUDIO = 15 * 1024 * 1024
_URL_TTL = 23 * 3600
_FILE_ID_TTL = 6 * 24 * 3600
_CACHE = settings.data_dir / "relay_upload_cache.json"


class RelayUploadError(RuntimeError):
    pass


def _map_error(status: int, body: str) -> str:
    low = (body or "").lower()
    if status == 413 or "request_too_large" in low:
        return "请求体超过中转 80MB 上限，请减少素材或压缩后重试"
    if "upstream_rejected" in low:
        return "上游拒绝接收：请求体超过上游大小限制，请压缩素材或减少参考文件"
    if "unsupported_file_type" in low:
        return "中转不接受当前图片格式"
    if "file_too_large" in low:
        return "参考素材超过中转大小上限，请压缩后重试"
    if "upload_quota_exceeded" in low or status == 429:
        return "中转今日直传配额已用完，请明天再试"
    if "storage_unavailable" in low or status == 503:
        return "中转文件存储暂不可用，请稍后重试"
    if status in (401, 403):
        return "中转 API Key 无权上传文件或已失效"
    return f"中转文件上传失败 HTTP {status}: {(body or '')[:200]}"


def _load_cache() -> dict:
    try:
        data = json.loads(_CACHE.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_cache(data: dict) -> None:
    try:
        _CACHE.parent.mkdir(parents=True, exist_ok=True)
        tmp = _CACHE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, _CACHE)
    except OSError:
        logger.warning("中转上传缓存写入失败", exc_info=True)


def _cache_key(path: Path) -> str:
    try:
        stat = path.stat()
        raw = f"{path.resolve()}|{stat.st_mtime_ns}|{stat.st_size}"
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24]
    except OSError:
        return ""


def _renew(file_id: str, base: str, key: str) -> Optional[str]:
    # trust_env=False：素材上传/续签强制直连，避免开发机系统代理干扰预签名 PUT。
    # 普通用户没有代理环境变量，此设置与默认行为一致。
    try:
        with httpx.Client(timeout=20, trust_env=False) as client:
            response = client.post(
                f"{base}/v1/files/read-url",
                json={"file_id": file_id},
                headers={"Authorization": f"Bearer {key}"},
            )
    except httpx.HTTPError as exc:
        raise RelayUploadError(f"中转文件 URL 续签失败：{exc}") from exc
    if response.status_code == 200:
        payload = response.json() if response.content else {}
        url = str(payload.get("file_url") or "") if isinstance(payload, dict) else ""
        return url or None
    if response.status_code in (404, 410):
        return None
    raise RelayUploadError(_map_error(response.status_code, response.text[:300]))


def _upload_bytes(path: Path, data: bytes, content_type: str) -> str:
    api_key = get_api_key()
    if not api_key:
        raise RelayUploadError("未配置中转 API Key，无法上传参考素材")
    base = get_base_url()
    headers = {"Authorization": f"Bearer {api_key}"}
    # 与 _renew 一致：上传链路直连，不跟随开发机系统代理。
    try:
        with httpx.Client(timeout=60, trust_env=False) as client:
            response = client.post(
                f"{base}/v1/files/upload-url",
                json={
                    "filename": path.name,
                    "size": len(data),
                    "content_type": content_type,
                },
                headers=headers,
            )
            if response.status_code != 200:
                raise RelayUploadError(
                    _map_error(response.status_code, response.text[:400])
                )
            payload = response.json() if response.content else {}
            if not isinstance(payload, dict):
                raise RelayUploadError("中转上传响应格式异常")
            upload_url = str(payload.get("upload_url") or "")
            file_url = str(payload.get("file_url") or "")
            file_id = str(payload.get("file_id") or "")
            if not upload_url or not file_url:
                raise RelayUploadError("中转未返回 upload_url/file_url")

            raw_headers = payload.get("upload_headers")
            put_headers = (
                {str(k): str(v) for k, v in raw_headers.items()}
                if isinstance(raw_headers, dict) else {}
            )
            declared = put_headers.get("Content-Length")
            if declared is not None and str(declared) != str(len(data)):
                raise RelayUploadError(
                    f"中转签名 Content-Length 与文件大小不一致：{declared} != {len(data)}"
                )
            put_headers.setdefault("Content-Type", content_type)
            put_headers.setdefault("Content-Length", str(len(data)))
            put = client.put(
                upload_url,
                content=data,
                headers=put_headers,
                timeout=300,
            )
            if put.status_code not in (200, 201, 204):
                raise RelayUploadError(_map_error(put.status_code, put.text[:400]))
    except httpx.HTTPError as exc:
        raise RelayUploadError(f"中转文件上传网络失败：{exc}") from exc

    cache = _load_cache()
    cache[_cache_key(path)] = {
        "file_id": file_id,
        "url": file_url,
        "at": time.time(),
        "uploaded_at": time.time(),
        "name": path.name,
        "size": len(data),
    }
    now = time.time()
    cache = {
        key: value
        for key, value in cache.items()
        if isinstance(value, dict)
        and now - float(value.get("uploaded_at") or value.get("at") or 0) < _FILE_ID_TTL
    }
    _save_cache(cache)
    logger.info("中转上传成功 name=%s size=%s url=%s", path.name, len(data), file_url[:80])
    return file_url


def upload_image(src: str) -> str:
    path = Path(str(src or "")).expanduser()
    if not path.is_file():
        raise RelayUploadError(f"参考图文件不存在：{src}")
    suffix = path.suffix.lower()
    if suffix not in _ALLOWED_IMAGES:
        raise RelayUploadError("参考图仅支持 jpg/jpeg/png/webp/bmp/gif/tif")
    if path.stat().st_size > _MAX_IMAGE:
        raise RelayUploadError("参考图超过 10MB 上限，请压缩后重试")

    cache_key = _cache_key(path)
    cached = _load_cache().get(cache_key)
    if isinstance(cached, dict):
        now = time.time()
        if cached.get("url") and now - float(cached.get("at") or 0) < _URL_TTL:
            return str(cached["url"])
        file_id = str(cached.get("file_id") or "")
        uploaded_at = float(cached.get("uploaded_at") or cached.get("at") or 0)
        if file_id and now - uploaded_at < _FILE_ID_TTL:
            url = _renew(file_id, get_base_url(), get_api_key())
            if url:
                cached.update({"url": url, "at": now})
                data = _load_cache()
                data[cache_key] = cached
                _save_cache(data)
                return url

    try:
        from generators.image_orientation import upright_bytes

        payload = upright_bytes(str(path))
    except Exception:
        payload = path.read_bytes()
    if len(payload) > _MAX_IMAGE:
        raise RelayUploadError("参考图转正后超过 10MB 上限，请压缩后重试")
    return _upload_bytes(path, payload, _ALLOWED_IMAGES[suffix])


def _upload_plain(src: str, suffixes: dict, max_bytes: int, kind: str) -> str:
    path = Path(str(src or "")).expanduser()
    if not path.is_file():
        raise RelayUploadError(f"{kind}文件不存在：{src}")
    suffix = path.suffix.lower()
    if suffix not in suffixes:
        raise RelayUploadError(f"{kind}格式不支持：{suffix}")
    size = path.stat().st_size
    if size > max_bytes:
        raise RelayUploadError(
            f"{kind}超过 {max_bytes // (1024 * 1024)}MB 上限，请压缩后重试"
        )

    cache_key = _cache_key(path)
    cached = _load_cache().get(cache_key)
    if isinstance(cached, dict):
        now = time.time()
        if cached.get("url") and now - float(cached.get("at") or 0) < _URL_TTL:
            return str(cached["url"])
        file_id = str(cached.get("file_id") or "")
        uploaded_at = float(cached.get("uploaded_at") or cached.get("at") or 0)
        if file_id and now - uploaded_at < _FILE_ID_TTL:
            url = _renew(file_id, get_base_url(), get_api_key())
            if url:
                cached.update({"url": url, "at": now})
                data = _load_cache()
                data[cache_key] = cached
                _save_cache(data)
                return url
    return _upload_bytes(path, path.read_bytes(), suffixes[suffix])


def upload_video(src: str) -> str:
    return _upload_plain(src, _ALLOWED_VIDEOS, _MAX_VIDEO, "参考视频")


def upload_audio(src: str) -> str:
    return _upload_plain(src, _ALLOWED_AUDIOS, _MAX_AUDIO, "参考音频")
