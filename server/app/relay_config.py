# -*- coding: utf-8 -*-
"""Lite 服务端运行时中转配置。

支持保存多个供应商配置，同时只有一个“当前启用”的供应商参与生成。
客户端只提交/读取脱敏信息，中转 Key 不写入客户端本地配置。
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
import uuid
from typing import Optional

from config import settings
from default_relay import is_default_relay

logger = logging.getLogger("video2.relay-config")

_STATE_FILE = settings.data_dir / "relay_settings.json"
_LOCK = threading.RLock()
_state: dict = {
    "active_provider_id": None,
    "providers": [],
    "source": "environment",
}


def normalize_base_url(value: str) -> str:
    """允许用户填写根地址或 OpenAI 风格 /v1 地址。"""
    base = str(value or "").strip().rstrip("/")
    if base.endswith("/v1"):
        base = base[:-3].rstrip("/")
    return base


_PROVIDER_CAPABILITIES = {
    "newapi": {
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


def _new_provider_id() -> str:
    return f"p_{uuid.uuid4().hex[:12]}"


def _clean_model_ids(value) -> list[str]:
    if not isinstance(value, (list, tuple)):
        return []
    items = [str(item).strip() for item in value if str(item).strip()]
    return list(dict.fromkeys(items))[:200]


def _clean_provider_type(value) -> str:
    provider_type = str(value or "newapi").strip().lower()
    return provider_type if provider_type in _PROVIDER_CAPABILITIES else "newapi"


def _clean_ref_mode(value) -> str:
    ref_mode = str(value or "multi").strip().lower()
    return ref_mode if ref_mode in ("multi", "single") else "multi"


def _clean_provider_name(value) -> str:
    return str(value or "").strip()[:120] or "卧龙AI"


def _clean_base_url(value, *, required: bool) -> str:
    base = normalize_base_url(value)
    if required or base:
        if not base.startswith(("http://", "https://")):
            raise ValueError("中转地址必须以 http:// 或 https:// 开头")
    return base


def has_illegal_secret_chars(value) -> bool:
    """Key 只能由可见的英文字符和符号组成。夹着空格、换行或中文的 Key 放不进请求头，底层库的报错文字里还会带出 Key 本身。"""
    return any(not 0x21 <= ord(ch) <= 0x7E for ch in str(value or ""))


def _clean_api_key(value) -> str:
    key = str(value or "").strip()
    if has_illegal_secret_chars(key):
        raise ValueError("API Key 只能包含英文字母、数字和符号，不能有空格、换行或中文")
    return key


def redact_secret(text, secret: str) -> str:
    """把文本里出现的密钥换成星号，用于写日志和拼报错提示。异常文字里的 Key 是转义后的写法（换行显示成 \\n），所以两种写法都替换。"""
    value = str(text)
    secret = str(secret or "")
    if len(secret) < 6:
        return value
    for variant in (secret, secret.encode("unicode_escape").decode("ascii")):
        value = value.replace(variant, "***")
    return value


def _stored_api_key(value, *, name: str = "") -> str:
    """读取已保存的 Key。以前存进去的 Key 可能夹着空格或换行，发出去只会换来一条带出 Key 的报错，所以当作没有 Key，并留一条不含 Key 的提示。"""
    key = str(value or "").strip()
    if has_illegal_secret_chars(key):
        logger.warning(
            "已保存的 API Key 含空格、换行或中文，已停用，请重新保存 provider=%s", str(name)[:60]
        )
        return ""
    return key


def _active_provider() -> Optional[dict]:
    active_id = _state.get("active_provider_id")
    for provider in _state.get("providers") or []:
        if provider.get("id") == active_id:
            return provider
    return None


def _find_provider(provider_id: str) -> Optional[dict]:
    for provider in _state.get("providers") or []:
        if provider.get("id") == provider_id:
            return provider
    return None


def _public_provider(provider: dict) -> dict:
    key = str(provider.get("api_key") or "")
    provider_type = _clean_provider_type(provider.get("provider_type"))
    base_url = str(provider.get("base_url") or "")
    return {
        "id": str(provider.get("id") or ""),
        "provider_name": str(provider.get("provider_name") or "卧龙AI"),
        "provider_type": provider_type,
        "base_url": base_url,
        "default_relay": is_default_relay(provider_type, base_url),
        "has_api_key": bool(key),
        "api_key_masked": mask_secret(key),
        "model_ids": list(provider.get("model_ids") or []),
        "ref_mode": _clean_ref_mode(provider.get("ref_mode")),
        "capabilities": dict(_PROVIDER_CAPABILITIES[provider_type]),
        "updated_at": str(provider.get("updated_at") or ""),
        "active": provider.get("id") == _state.get("active_provider_id"),
    }


def _normalize_stored_provider(data: dict) -> Optional[dict]:
    if not isinstance(data, dict):
        return None
    provider_id = str(data.get("id") or "").strip() or _new_provider_id()
    base_url = normalize_base_url(data.get("base_url") or "")
    return {
        "id": provider_id,
        "provider_name": _clean_provider_name(data.get("provider_name") or "当前中转"),
        "provider_type": _clean_provider_type(data.get("provider_type")),
        "base_url": base_url,
        "api_key": _stored_api_key(data.get("api_key"), name=data.get("provider_name") or ""),
        "model_ids": _clean_model_ids(data.get("model_ids")),
        "ref_mode": _clean_ref_mode(data.get("ref_mode")),
        "updated_at": str(data.get("updated_at") or ""),
    }


def _seed_environment_provider() -> None:
    base_url = normalize_base_url(settings.relay_base_url)
    api_key = _stored_api_key(settings.relay_api_key, name="environment")
    if not base_url and not api_key:
        _state["providers"] = []
        _state["active_provider_id"] = None
        _state["source"] = "environment"
        return
    provider = {
        "id": "p_default",
        "provider_name": "当前中转",
        "provider_type": "newapi",
        "base_url": base_url,
        "api_key": api_key,
        "model_ids": [],
        "ref_mode": _clean_ref_mode(settings.newapi_ref_mode),
        "updated_at": "",
    }
    _state["providers"] = [provider]
    _state["active_provider_id"] = provider["id"]
    _state["source"] = "environment"


def _apply_payload(data: dict) -> None:
    if isinstance(data.get("providers"), list):
        providers = [
            item
            for item in (_normalize_stored_provider(raw) for raw in data.get("providers") or [])
            if item is not None
        ]
        active_id = str(data.get("active_provider_id") or "").strip()
        if active_id not in {item["id"] for item in providers}:
            active_id = providers[0]["id"] if providers else None
        _state["providers"] = providers
        _state["active_provider_id"] = active_id
        _state["source"] = "runtime_file"
        return

    # 兼容旧版单供应商配置文件。
    if any(
        data.get(key)
        for key in ("base_url", "api_key", "model_ids", "provider_name", "provider_type")
    ):
        provider = _normalize_stored_provider(
            {
                "id": "p_legacy",
                "provider_name": data.get("provider_name") or "当前中转",
                "provider_type": data.get("provider_type") or "newapi",
                "base_url": data.get("base_url") or "",
                "api_key": data.get("api_key") or "",
                "model_ids": data.get("model_ids") or [],
                "ref_mode": data.get("ref_mode") or "multi",
                "updated_at": data.get("updated_at") or "",
            }
        )
        _state["providers"] = [provider] if provider else []
        _state["active_provider_id"] = provider["id"] if provider else None
        _state["source"] = "runtime_file"
        return

    _state["providers"] = []
    _state["active_provider_id"] = None
    _state["source"] = "runtime_file"


def _read_state_file() -> Optional[dict]:
    if not _STATE_FILE.is_file():
        return None
    try:
        data = json.loads(_STATE_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _save_state() -> None:
    _STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "active_provider_id": _state.get("active_provider_id"),
        "providers": _state.get("providers") or [],
    }
    tmp = _STATE_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, _STATE_FILE)
    try:
        os.chmod(_STATE_FILE, 0o600)
    except OSError:
        pass
    _state["source"] = "runtime_file"


def load_runtime_relay_config() -> None:
    """服务启动时调用；文件不存在时读取环境变量。"""
    with _LOCK:
        data = _read_state_file()
        if data is not None:
            _apply_payload(data)
        else:
            _seed_environment_provider()


def mask_secret(value: str) -> str:
    value = str(value or "")
    if not value:
        return ""
    if len(value) <= 8:
        return "****"
    return f"{value[:4]}****{value[-4:]}"


def get_base_url() -> str:
    with _LOCK:
        provider = _active_provider()
        if provider is not None:
            return str(provider.get("base_url") or "").rstrip("/")
        return str(settings.relay_base_url or "").rstrip("/")


def get_api_key() -> str:
    with _LOCK:
        provider = _active_provider()
        return str((provider or {}).get("api_key") or "").strip()


def get_model_ids() -> list[str]:
    with _LOCK:
        provider = _active_provider()
        return list((provider or {}).get("model_ids") or [])


def get_ref_mode() -> str:
    with _LOCK:
        provider = _active_provider()
        return _clean_ref_mode((provider or {}).get("ref_mode") or settings.newapi_ref_mode)


def get_provider_name() -> str:
    with _LOCK:
        provider = _active_provider()
        return str((provider or {}).get("provider_name") or "当前中转").strip()


def get_provider_type() -> str:
    with _LOCK:
        provider = _active_provider()
        return _clean_provider_type((provider or {}).get("provider_type"))


def get_capabilities() -> dict:
    return dict(_PROVIDER_CAPABILITIES[get_provider_type()])


def capabilities_for_type(provider_type: str) -> dict:
    return dict(_PROVIDER_CAPABILITIES[_clean_provider_type(provider_type)])


def get_public_config() -> dict:
    with _LOCK:
        provider = _active_provider()
        if provider is None:
            return {
                "id": "",
                "active_provider_id": "",
                "base_url": normalize_base_url(settings.relay_base_url),
                "has_api_key": bool(settings.relay_api_key),
                "api_key_masked": mask_secret(settings.relay_api_key),
                "model_ids": [],
                "ref_mode": _clean_ref_mode(settings.newapi_ref_mode),
                "provider_name": "未配置",
                "provider_type": "newapi",
                "capabilities": dict(_PROVIDER_CAPABILITIES["newapi"]),
                "updated_at": "",
                "source": str(_state.get("source") or "environment"),
            }
        public = _public_provider(provider)
        return {
            **public,
            "active_provider_id": str(_state.get("active_provider_id") or ""),
            "source": str(_state.get("source") or "runtime_file"),
        }


def list_provider_profiles() -> dict:
    with _LOCK:
        providers = [_public_provider(item) for item in _state.get("providers") or []]
        return {
            "active_provider_id": str(_state.get("active_provider_id") or ""),
            "providers": providers,
        }


def get_provider_profile(provider_id: str) -> dict:
    with _LOCK:
        provider = _find_provider(provider_id)
        if provider is None:
            raise ValueError("供应商不存在")
        return _public_provider(provider)


def get_provider_secret(provider_id: str) -> dict:
    """内部使用：返回包含明文 Key 的供应商配置。"""
    with _LOCK:
        provider = _find_provider(provider_id)
        if provider is None:
            raise ValueError("供应商不存在")
        return {
            "id": str(provider.get("id") or ""),
            "provider_name": str(provider.get("provider_name") or ""),
            "provider_type": _clean_provider_type(provider.get("provider_type")),
            "base_url": str(provider.get("base_url") or ""),
            "api_key": str(provider.get("api_key") or ""),
            "model_ids": list(provider.get("model_ids") or []),
            "ref_mode": _clean_ref_mode(provider.get("ref_mode")),
        }


def _update_provider_in_place(
    provider: dict,
    *,
    base_url,
    api_key,
    model_ids,
    ref_mode,
    provider_name,
    provider_type,
    clear_api_key: bool = False,
) -> None:
    if base_url is not None:
        provider["base_url"] = _clean_base_url(base_url, required=True)
    if clear_api_key:
        # 退出登录：只清掉 Key，供应商地址和已选模型保留，下次登录不用重新拉模型。
        provider["api_key"] = ""
    elif api_key is not None:
        candidate_key = _clean_api_key(api_key)
        if candidate_key and "*" not in candidate_key:
            provider["api_key"] = candidate_key
    if model_ids is not None:
        provider["model_ids"] = _clean_model_ids(model_ids)
    if ref_mode is not None:
        provider["ref_mode"] = _clean_ref_mode(ref_mode)
    if provider_name is not None:
        provider["provider_name"] = _clean_provider_name(provider_name)
    if provider_type is not None:
        provider["provider_type"] = _clean_provider_type(provider_type)
    provider["updated_at"] = time.strftime("%Y-%m-%d %H:%M:%S")


def create_provider_profile(
    *,
    base_url: str,
    api_key: str = "",
    model_ids: Optional[list[str]] = None,
    ref_mode: str = "multi",
    provider_name: str = "",
    provider_type: str = "newapi",
    activate: bool = True,
) -> dict:
    clean_base = _clean_base_url(base_url, required=True)
    provider = {
        "id": _new_provider_id(),
        "provider_name": _clean_provider_name(provider_name),
        "provider_type": _clean_provider_type(provider_type),
        "base_url": clean_base,
        "api_key": _clean_api_key(api_key),
        "model_ids": _clean_model_ids(model_ids),
        "ref_mode": _clean_ref_mode(ref_mode),
        "updated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    with _LOCK:
        _state.setdefault("providers", []).append(provider)
        if activate or not _state.get("active_provider_id"):
            _state["active_provider_id"] = provider["id"]
        _save_state()
        return _public_provider(provider)


def update_provider_profile(
    provider_id: str,
    *,
    base_url: Optional[str] = None,
    api_key: Optional[str] = None,
    model_ids: Optional[list[str]] = None,
    ref_mode: Optional[str] = None,
    provider_name: Optional[str] = None,
    provider_type: Optional[str] = None,
    clear_api_key: bool = False,
) -> dict:
    with _LOCK:
        provider = _find_provider(provider_id)
        if provider is None:
            raise ValueError("供应商不存在")
        _update_provider_in_place(
            provider,
            base_url=base_url,
            api_key=api_key,
            model_ids=model_ids,
            ref_mode=ref_mode,
            provider_name=provider_name,
            provider_type=provider_type,
            clear_api_key=clear_api_key,
        )
        _save_state()
        return _public_provider(provider)


def delete_provider_profile(provider_id: str) -> dict:
    with _LOCK:
        providers = _state.get("providers") or []
        remaining = [item for item in providers if item.get("id") != provider_id]
        if len(remaining) == len(providers):
            raise ValueError("供应商不存在")
        _state["providers"] = remaining
        if _state.get("active_provider_id") == provider_id:
            _state["active_provider_id"] = remaining[0]["id"] if remaining else None
        _save_state()
        return list_provider_profiles()


def activate_provider_profile(provider_id: str) -> dict:
    with _LOCK:
        provider = _find_provider(provider_id)
        if provider is None:
            raise ValueError("供应商不存在")
        _state["active_provider_id"] = provider_id
        _save_state()
        return _public_provider(provider)


def save_provider_models(provider_id: str, model_ids: list[str]) -> dict:
    return update_provider_profile(provider_id, model_ids=model_ids)


def save_runtime_relay_config(
    *,
    base_url: str,
    api_key: Optional[str] = None,
    model_ids: Optional[list[str]] = None,
    ref_mode: Optional[str] = None,
    provider_name: Optional[str] = None,
    provider_type: Optional[str] = None,
) -> dict:
    """兼容旧调用：保存当前启用供应商；不存在时创建。"""
    with _LOCK:
        active = _active_provider()
        if active is None:
            create_provider_profile(
                base_url=base_url,
                api_key=api_key or "",
                model_ids=model_ids or [],
                ref_mode=ref_mode or "multi",
                provider_name=provider_name or "卧龙AI",
                provider_type=provider_type or "newapi",
                activate=True,
            )
            return get_public_config()
        _update_provider_in_place(
            active,
            base_url=base_url,
            api_key=api_key,
            model_ids=model_ids,
            ref_mode=ref_mode,
            provider_name=provider_name,
            provider_type=provider_type,
        )
        _save_state()
        return get_public_config()
