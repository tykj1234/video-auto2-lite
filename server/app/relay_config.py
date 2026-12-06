# -*- coding: utf-8 -*-
"""Lite 服务端运行时中转配置。

配置优先级：服务端运行时配置 > 环境变量 > 内置默认值。
客户端只提交/读取脱敏信息，中转 Key 不写入客户端本地配置。
"""
from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path
from typing import Optional

from config import settings

_STATE_FILE = settings.data_dir / "relay_settings.json"
_LOCK = threading.RLock()
_state = {
    "base_url": settings.relay_base_url,
    "api_key": settings.relay_api_key,
    "model_ids": [],
    "ref_mode": settings.fengping_ref_mode,
    "provider_name": "当前中转",
    "provider_type": "fengping",
    "updated_at": "",
    "source": "environment",
}

def normalize_base_url(value: str) -> str:
    """允许用户填写根地址或 OpenAI 风格 /v1 地址。"""
    base = str(value or "").strip().rstrip("/")
    if base.endswith("/v1"):
        base = base[:-3].rstrip("/")
    return base


_PROVIDER_CAPABILITIES = {
    "fengping": {
        "model_list": True,
        "video_submit": True,
        "file_upload": True,
        "task_stats": True,
        "asset_library": True,
        "ref_video": True,
        "ref_audio": True,
        "pricing": "local",
        "balance": False,
    },
    "generic": {
        "model_list": True,
        "video_submit": True,
        "file_upload": False,
        "task_stats": False,
        "asset_library": False,
        "ref_video": False,
        "ref_audio": False,
        "pricing": False,
        "balance": False,
    },
}


def _read_state_file() -> Optional[dict]:
    if not _STATE_FILE.is_file():
        return None
    try:
        data = json.loads(_STATE_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _apply_file(data: dict) -> None:
    base_url = normalize_base_url(data.get("base_url") or "")
    api_key = str(data.get("api_key") or "").strip()
    model_ids = data.get("model_ids")
    if not isinstance(model_ids, list):
        model_ids = []
    model_ids = [str(item).strip() for item in model_ids if str(item).strip()]
    ref_mode = str(data.get("ref_mode") or "multi").strip().lower()
    provider_type = str(data.get("provider_type") or "fengping").strip().lower()
    provider_name = str(data.get("provider_name") or "当前中转").strip()
    if base_url:
        _state["base_url"] = base_url
    if api_key:
        _state["api_key"] = api_key
    _state["model_ids"] = model_ids
    _state["provider_name"] = provider_name or "当前中转"
    _state["provider_type"] = provider_type if provider_type in _PROVIDER_CAPABILITIES else "fengping"
    if ref_mode in ("multi", "single"):
        _state["ref_mode"] = ref_mode
    _state["updated_at"] = str(data.get("updated_at") or "")
    _state["source"] = "runtime_file"


def load_runtime_relay_config() -> None:
    """服务启动时调用；文件不存在时继续使用环境变量。"""
    with _LOCK:
        data = _read_state_file()
        if data:
            _apply_file(data)


def mask_secret(value: str) -> str:
    value = str(value or "")
    if not value:
        return ""
    if len(value) <= 8:
        return "****"
    return f"{value[:4]}****{value[-4:]}"


def get_base_url() -> str:
    with _LOCK:
        return str(_state.get("base_url") or settings.relay_base_url).rstrip("/")


def get_api_key() -> str:
    with _LOCK:
        return str(_state.get("api_key") or "").strip()


def get_model_ids() -> list[str]:
    with _LOCK:
        return list(_state.get("model_ids") or [])


def get_ref_mode() -> str:
    with _LOCK:
        value = str(_state.get("ref_mode") or "multi").strip().lower()
        return value if value in ("multi", "single") else "multi"


def get_provider_name() -> str:
    with _LOCK:
        return str(_state.get("provider_name") or "当前中转").strip()


def get_provider_type() -> str:
    with _LOCK:
        value = str(_state.get("provider_type") or "fengping").strip().lower()
        return value if value in _PROVIDER_CAPABILITIES else "fengping"


def get_capabilities() -> dict:
    return dict(_PROVIDER_CAPABILITIES[get_provider_type()])


def get_public_config() -> dict:
    with _LOCK:
        key = str(_state.get("api_key") or "").strip()
        return {
            "base_url": get_base_url(),
            "has_api_key": bool(key),
            "api_key_masked": mask_secret(key),
            "model_ids": list(_state.get("model_ids") or []),
            "ref_mode": get_ref_mode(),
            "provider_name": get_provider_name(),
            "provider_type": get_provider_type(),
            "capabilities": get_capabilities(),
            "updated_at": str(_state.get("updated_at") or ""),
            "source": str(_state.get("source") or "environment"),
        }


def save_runtime_relay_config(
    *,
    base_url: str,
    api_key: Optional[str] = None,
    model_ids: Optional[list[str]] = None,
    ref_mode: Optional[str] = None,
    provider_name: Optional[str] = None,
    provider_type: Optional[str] = None,
) -> dict:
    """保存中转配置；api_key 为空表示保留旧 Key。

    返回脱敏后的公开配置，调用方不得把明文 Key 回传客户端。
    """
    clean_base = normalize_base_url(base_url)
    if not clean_base.startswith(("http://", "https://")):
        raise ValueError("中转地址必须以 http:// 或 https:// 开头")
    clean_ref_mode = str(ref_mode or get_ref_mode()).strip().lower()
    if clean_ref_mode not in ("multi", "single"):
        raise ValueError("ref_mode 仅支持 multi 或 single")
    clean_model_ids = [
        str(item).strip() for item in (model_ids or []) if str(item).strip()
    ]
    # 去重并保持用户/上游顺序。
    clean_model_ids = list(dict.fromkeys(clean_model_ids))[:200]
    clean_provider_type = str(provider_type or get_provider_type()).strip().lower()
    if clean_provider_type not in _PROVIDER_CAPABILITIES:
        raise ValueError("供应商类型仅支持 fengping 或 generic")
    clean_provider_name = str(provider_name or get_provider_name()).strip()[:120]

    with _LOCK:
        candidate_key = str(api_key or "").strip()
        if candidate_key and "*" not in candidate_key:
            _state["api_key"] = candidate_key
        _state["base_url"] = clean_base
        _state["model_ids"] = clean_model_ids
        _state["ref_mode"] = clean_ref_mode
        _state["provider_name"] = clean_provider_name or "当前中转"
        _state["provider_type"] = clean_provider_type
        _state["updated_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
        _state["source"] = "runtime_file"

        _STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "base_url": _state["base_url"],
            "api_key": _state["api_key"],
            "model_ids": _state["model_ids"],
            "ref_mode": _state["ref_mode"],
            "provider_name": _state["provider_name"],
            "provider_type": _state["provider_type"],
            "updated_at": _state["updated_at"],
        }
        tmp = _STATE_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, _STATE_FILE)
        try:
            os.chmod(_STATE_FILE, 0o600)
        except OSError:
            pass
        return get_public_config()
