# -*- coding: utf-8 -*-
"""中转（New API 网关）视频生成器 —— 一个 key 多模型。

协议（2026-11-12 按站点文档 + 路由实测确认）：

1. ``POST {base}/v2/video/generations``（NEWAPI文档入口；/v1 是未文档化旧路径——
   受理/计费/prompt 都正常但**参考图被静默丢弃**，2026-11-19 中转站《根因与修复指引》实测）
   ark_content 形态::

       {model, content: [{type:text, text:…@图片N…},
                         {type:image_url, image_url:{url}, role:"reference_image"}…],
        duration, ratio:"9:16", resolution:"720p"}
   → ``{task_id, status}``
2. ``GET  {base}/v2/video/generations/{task_id}``
   → 状态小写 queued/running/succeeded/failed/cancelled；视频地址在 ``content.video_url``
3. ``completed`` → 下载 ``url`` 转 bytes 落库（``VideoOutput``）。

参考图（2026-11-13 实测，2026-12 起统一走 upload-url）：
* 标准模型：本地图→``/v1/files/upload-url``→``file_url``，放进 ``content[]``
  的 ``image_url``（role=reference_image）；多图（Seedance 最多 9 张）按上限截断；
* ``-jy`` 剪映模型：同样走 upload-url，只接受公网 ``http(s)://`` 地址；
* m-* 模型：走 ``/v1/video/generations`` 扁平 DTO，``file_url`` 放 ``reference_images`` 数组。

与官方 ARK 的差异：
* 请求是扁平 DTO，不是 ARK 原始 content 数组（v1 的 content[] 只用于多图引用，
  已实测 2 张可通过上游参数校验）；
* 鉴权只有一个 Bearer key，但 key 下面挂多个模型（Seedance 2.0/2.5、万相 3.0）；
* 错误信封不统一：配额是扁平 ``{code,message}``，模型错误是嵌套 ``{error:{...}}``，
  且 HTTP 状态码不规范（模型不存在给 503）——统一在这里归一成人话。

配置：``assets/pools/newapi_settings.json``（api_key / base_url / model_ids /
ref_mode），环境变量 ``NEWAPI_API_KEY`` / ``NEWAPI_BASE_URL`` 优先。
换自己的中转站只改设置页，不改代码。
"""
from __future__ import annotations

import asyncio
import json as _json
import logging
import os
import time
from pathlib import Path
from typing import Callable, List, Optional
from urllib.parse import urlparse

import httpx

from interfaces.video_output import VideoOutput
from generators.newapi_models import (
    DEFAULT_MODEL, REF_IMAGE_CAP, is_video_model, merge_resolutions, spec_for,
)

logger = logging.getLogger("newapi_generator")

# 默认走自有中转；设置页/环境变量可覆盖回原站或其它网关。
DEFAULT_BASE_URL = ""

_POLL_INTERVAL = 6
_POLL_TIMEOUT_SEC = 23 * 60      # watchdog 25min，留 2min 余量
_SUBMIT_TIMEOUT = 180
_DOWNLOAD_TIMEOUT = 900

_DONE_MARKERS = ("completed", "succeeded", "success", "done")
# v1 上游成功/失败是大写 SUCCESS / FAILURE；这里全部按小写比较。
_FAILED_MARKERS = ("failed", "failure", "fail", "error", "cancelled", "canceled", "expired")


# ── 配置解析 ──────────────────────────────────────────────────────────

def _api_key() -> str:
    from relay_config import get_api_key
    return get_api_key() or (os.environ.get("NEWAPI_API_KEY") or "").strip()


def _base_url() -> str:
    from relay_config import get_base_url
    return (get_base_url() or os.environ.get("NEWAPI_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")


def _upload_ref_video(src: str) -> str:
    from generators.relay_upload import upload_video
    return upload_video(src)


def _ref_mode() -> str:
    from relay_config import get_ref_mode
    return (get_ref_mode() or os.environ.get("NEWAPI_REF_MODE") or "multi").strip().lower()


# ── 尺寸换算 ──────────────────────────────────────────────────────────

_RATIO_WH = {
    "9:16": (9, 16), "16:9": (16, 9), "1:1": (1, 1),
    "3:4": (3, 4), "4:3": (4, 3), "2:3": (2, 3), "3:2": (3, 2),
}
_SHORT_SIDE = {
    "480p": 480, "512p": 512, "720p": 720, "768p": 768,
    "1080p": 1080, "1088p": 1088, "1440p": 1440,
    "2k": 1440, "4k": 2160,
}

# 中转分辨率按模型白名单（MODEL_SPECS[model]["resolutions"]）校验，不再全局锁 720p。
# 例：Kling 4.0 支持 720p/1080p；Seedance 2.0 家族当前只放 720p。
_RESOLUTION_ALIASES = {
    "480": "480p", "512": "512p", "720": "720p", "768": "768p",
    "1080": "1080p", "2k": "2k", "4k": "4k",
}
# 同档别名：旧草稿/旧缓存里的 720p 优先映射到 768p，而不是掉到 480p。
_RESOLUTION_TWINS = {
    "720p": "768p", "768p": "720p",
    "1080p": "1088p", "1088p": "1080p",
    "1440p": "2k", "2k": "1440p",
    "2160p": "4k", "4k": "2160p",
}


def _clamp_resolution(resolution, allowed=None) -> str:
    """按模型白名单规范化分辨率；不在白名单的值降级到同档别名/720p/第一个允许档。"""
    allowed_norm = [str(a or "").strip().lower() for a in (allowed or ["720p"])]
    if not allowed_norm:
        allowed_norm = ["720p"]
    r = str(resolution or "").strip().lower()
    r = _RESOLUTION_ALIASES.get(r, r)
    if r in allowed_norm:
        return r
    twin = _RESOLUTION_TWINS.get(r, "")
    if twin and twin in allowed_norm:
        return twin
    if r:
        logger.warning("[中转] 分辨率 %r 不在模型白名单 %s 内，降级", resolution, allowed_norm)
    return "720p" if "720p" in allowed_norm else allowed_norm[0]


def _size_for(aspect_ratio: str, resolution: str,
              fallback_w: int = None, fallback_h: int = None) -> tuple:
    """按画幅 + 分辨率算宽高；resolution 支持 ``720p`` 或 ``720x1280``。

    约定「p」指短边：9:16 720p → 720×1280，16:9 720p → 1280×720。
    解析不了时退回调用方给的宽高（SimpleAdapter 已算过），再退 720×1280。
    """
    s = str(resolution or "").strip().lower()
    if "x" in s:
        parts = s.split("x")
        if len(parts) == 2 and all(p.strip().isdigit() for p in parts):
            w, h = int(parts[0]), int(parts[1])
            if w > 0 and h > 0:
                return w, h
    ratio = _RATIO_WH.get(str(aspect_ratio or "").strip(), (9, 16))
    short = _SHORT_SIDE.get(s, 0)
    if short:
        rw, rh = ratio
        if rw <= rh:
            w, h = short, round(short * rh / rw / 2) * 2
        else:
            w, h = round(short * rw / rh / 2) * 2, short
        return w, h
    if fallback_w and fallback_h:
        return int(fallback_w), int(fallback_h)
    return 720, 1280


def _ark_bind_refs(prompt: str, n_images: int) -> str:
    """提示词里的「图片N」统一归一成 ``@图片N`` 写法。

    ``@图片N`` 是文本层面的**顺序引用**：content[] 里第 N 个 role=reference_image
    的图片项按顺序对应。图片项本身只有 type/image_url/role，官方 schema 没有
    ``id`` 字段（多传未知字段有被上游拒绝的风险），因此不要给 image_url
    加 ``id="图片N"``。
    已带 @ 的不重复加；无数字的「图片」不动；越界引用上游自行忽略。
    """
    import re as _re
    return _re.sub(r"(?<!@)图片\s*(\d{1,2})", r"@图片\1", prompt or "")


# ── 参考图 → data URI / URL ───────────────────────────────────────────

def _to_image_url(src) -> str:
    """本地路径/URL → 网关可用的公网 URL，不再生成 Base64。

    - http(s) 直出；
    - 本地文件 → 中转 ``/v1/files/upload-url`` → ``file_url``；
    - ``data:`` / ``asset://`` 来源不再接受，跳过并告警。
    """
    if not src:
        return ""
    s = str(src).strip()
    if s.startswith("asset://"):
        logger.warning("[中转] 参考图是 asset:// 认证池引用，本网关不支持，已跳过: %s", s[:80])
        return ""
    if s.startswith("data:"):
        logger.warning("[中转] 不再接受 Base64 参考图，已跳过")
        return ""
    if s.startswith(("http://", "https://")):
        return s
    p = Path(s)
    if p.exists():
        from generators.relay_upload import RelayUploadError, upload_image
        try:
            return upload_image(str(p))
        except RelayUploadError as exc:
            logger.warning("[中转] 参考图上传失败，已跳过: %s", exc)
            return ""
    logger.warning("[中转] 参考图来源无效，跳过: %r", s[:120])
    return ""


def _as_path(item) -> str:
    if isinstance(item, dict):
        return (item.get("path") or "").strip()
    return str(item or "").strip()


# ── 响应/错误解析 ─────────────────────────────────────────────────────

def _json_or_empty(resp) -> dict:
    try:
        data = resp.json()
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _unwrap(body: dict) -> dict:
    """兼容 ``{...}`` 与 ``{code, data: {...}}`` 两种包法。"""
    if not isinstance(body, dict):
        return {}
    data = body.get("data")
    if isinstance(data, dict) and ("status" in data or "task_id" in data or "url" in data):
        return data
    return body


def _parse_error(resp) -> tuple:
    """返回 (code, message)；兼容嵌套 ``error`` 与扁平 ``code/message``。"""
    body = _json_or_empty(resp)
    err = body.get("error")
    if isinstance(err, dict):
        return str(err.get("code") or ""), str(err.get("message") or "")
    if isinstance(err, str):
        return "", err
    code = str(body.get("code") or "")
    msg = str(body.get("message") or "")
    if not msg:
        msg = resp.text[:300] if resp.text else ""
    return code, msg


def _format_submit_error(resp, model_id: str) -> str:
    """把网关错误翻译成人话；重试策略会按文本分档。"""
    code, msg = _parse_error(resp)
    low_code = code.lower()
    low_msg = msg.lower()
    if resp.status_code == 413:
        if "upstream_rejected" in low_code or "upstream_rejected" in low_msg:
            return ("上游拒绝请求体：超过上游接收上限。请压缩参考图片/音频/视频，"
                    "或减少参考素材数量后重试")
        return ("请求体超过中转 80MB 上限。参考素材请先走 upload-url，"
                "不要把大文件 Base64 塞进 JSON")
    # 中转自己的额度/权限错误（与上游NEWAPI的额度错误分开提示）
    if "insufficient_quota" in low_code:
        return ("中转租户余额不足：请给当前租户充值，或先改用更低分辨率/更短时长；"
                "这不是上游余额问题")
    if "model_not_allowed" in low_code:
        return (f"中转未启用模型 {model_id}：请在后台模型/供应商映射里启用它，"
                "或改用已启用的模型")
    if "key_pending" in low_code:
        return "中转 API Key 待平台审核：请在后台批准该 Key 后再试"
    if "key_disabled" in low_code or "key_expired" in low_code:
        return "中转 API Key 已禁用或过期：请在门户重新创建/续期"
    if "tenant_suspended" in low_code:
        return "中转租户已被停用：请联系平台管理员"
    if "ip_not_allowed" in low_code or "region_mismatch" in low_code:
        return "中转拦截了当前来源 IP/地区：请检查 Key 的 IP 白名单或地区锁定"
    if ("PrivacyInformation" in msg or "privacy information" in low_msg
            or "真人" in msg or "隐私" in msg):
        return ("上游触发真人内容墙（PrivacyInformation）：参考图包含未授权的真人形象。"
                "中转链路需要上游素材库的真人授权资产（asset://）；"
                "本机「人像授权」的 asset:// 是火山账号级的，通常不能直接跨到中转账号，"
                "建议改用 seedance2 直连 + 人像授权，或换用 Seedream 生成的形象图（30 天内）。")
    if "insufficient_user_quota" in low_code or "额度不足" in msg or "quota" in low_msg:
        return ("中转账户额度不足（站点剩余额度 ¥0）：请到站点充值后再试；"
                "额度未恢复前该渠道全部模型都不可用")
    if resp.status_code == 401 or "invalid token" in low_msg:
        return "中转 API Key 无效或已过期，请在设置页更新 Key"
    if "model_not_found" in low_code or "no available channel" in low_msg:
        return (f"中转未开通模型 {model_id}（或该模型在当前分组无可用渠道）；"
                "请在设置页检查模型 id / 分组")
    if "prompt is required" in low_msg or "prompt" == low_code:
        return "提示词为空：请先生成提示词或手动填写"
    if "invalid_request" in low_code and msg:
        return f"中转请求参数被拒：{msg[:300]}"
    return f"中转接口错误 HTTP {resp.status_code}: {code or ''} {msg[:300]}".strip()


def _looks_like_audio_rejection(resp) -> bool:
    """判断上游错误是否与参考音频有关。"""
    _, msg = _parse_error(resp)
    text = f"{msg} {getattr(resp, 'text', '')}".lower()
    return any(marker in text for marker in ("audio", "音频", "reference_audio", "audio_url"))


def _extract_task_id(body: dict) -> str:
    body = _unwrap(body)
    for key in ("task_id", "id", "taskId"):
        val = body.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    return ""


def _extract_error_text(body: dict) -> str:
    body = _unwrap(body)
    err = body.get("error")
    if isinstance(err, dict):
        return str(err.get("message") or err.get("code") or err)
    if isinstance(err, str):
        return err
    for key in ("fail_reason", "failReason", "error_message", "message"):
        val = body.get(key)
        if val:
            return str(val)[:300]
    return str(body.get("status") or body)[:300]


def _extract_video_url(body: dict, base_url: str = "") -> str:
    """从成功响应里取视频直链，兼容 url / video_url / result_url / content / data 等变体。

    New API 任务详情（2026-11-15 实测）成功时返回::

        {"code":"success","data":{"status":"SUCCESS","result_url":"https://..."}}

    之前只认 url/video_url/output，导致任务已完成却报「无视频地址」。
    """
    body = _unwrap(body)
    candidates = []
    for key in ("url", "video_url", "output", "result_url", "resultUrl", "fail_reason",
                "download_url", "downloadUrl", "file_url", "fileUrl", "video"):
        val = body.get(key)
        if isinstance(val, str):
            candidates.append(val)
        elif isinstance(val, dict):
            candidates.append(
                val.get("url") or val.get("uri") or val.get("video_url")
                or val.get("result_url") or "")
    meta = body.get("metadata")
    if isinstance(meta, dict):
        candidates.append(meta.get("url") or meta.get("result_url") or "")
    result = body.get("result")
    if isinstance(result, dict):
        candidates.append(
            result.get("url") or result.get("video_url")
            or result.get("result_url") or "")
    content = body.get("content")
    if isinstance(content, dict):
        # v2 文档格式：成功响应的视频地址在 content.video_url
        # （2026-11-19 中转站《根因与修复指引》；v1 旧接口在顶层 result_url）
        candidates.append(content.get("video_url") or content.get("url") or "")
    if isinstance(content, list):
        for item in content:
            if not isinstance(item, dict):
                continue
            if item.get("type") in ("video_url", "video"):
                vu = item.get("video_url") or item.get("url")
                if isinstance(vu, str):
                    candidates.append(vu)
                elif isinstance(vu, dict):
                    candidates.append(vu.get("url") or vu.get("uri") or "")
    data = body.get("data")
    if isinstance(data, dict):
        for key in ("url", "video_url", "result_url", "resultUrl",
                    "download_url", "downloadUrl", "output_url", "file_url",
                    "fail_reason"):
            val = data.get(key)
            if isinstance(val, str):
                candidates.append(val)
            elif isinstance(val, dict):
                candidates.append(val.get("url") or val.get("uri") or "")
    for c in candidates:
        if isinstance(c, str) and c.strip():
            url = c.strip()
            if url.startswith("/") and base_url:
                return base_url.rstrip("/") + url
            if url.startswith(("http://", "https://")):
                return url
    return ""


def _same_host(url: str, base_url: str) -> bool:
    try:
        return urlparse(url).netloc.lower() == urlparse(base_url).netloc.lower()
    except Exception:
        return False


# ── 生成器 ────────────────────────────────────────────────────────────

class NewApiVideoGenerator:
    """中转单镜头生成：提交任务 → 轮询 → 下载 bytes。"""

    def __init__(self):
        self.last_usage: Optional[dict] = None
        self.last_task_id: str = ""
        self.last_video_url: str = ""

    async def generate_single_video(
        self,
        prompt: str,
        reference_image_paths: Optional[List] = None,
        width: int = None,
        height: int = None,
        frame_rate: int = None,
        duration_sec: float = 5,
        aspect_ratio: str = "9:16",
        resolution: str = "720p",
        model: str = None,
        reference_videos: Optional[List] = None,
        reference_audio_paths: Optional[List] = None,
        on_task_id: Optional[Callable[[str], None]] = None,
        **kwargs,
    ) -> VideoOutput:
        api_key = _api_key()
        if not api_key:
            raise RuntimeError(
                "[中转] 未配置 API Key：请在「设置 → 中转视频渠道」填写，"
                "或设置环境变量 NEWAPI_API_KEY"
            )
        base = _base_url()
        model_id = (model or "").strip() or DEFAULT_MODEL
        if not is_video_model(model_id):
            raise RuntimeError(
                f"[中转] 模型 {model_id!r} 是图片/素材模型，不能用于视频生成；"
                "请在下拉里选 Seedance / 万相 视频模型"
            )
        spec = spec_for(model_id)
        param_style = spec.get("param_style") or "newapi_flat"
        if param_style not in ("newapi_flat", "ark_content", "yuxi_flat"):
            raise RuntimeError(
                f"[中转] 模型 {model_id} 配置为参数风格 {param_style}，当前生成器尚未实现；"
                "请先在 newapi_generator 补对应分支（不要假定与火山 ARK 一致）"
            )

        # 参考视频：是否支持与数量上限统一读中转动态能力
        # （generators.ref_video.policy_for → capabilities.ref_video_cap）
        from generators import ref_video as _ref_video_mod
        _video_items: List[dict] = []
        if reference_videos:
            # 仅在真的带了参考视频时才校验模型能力（不影响不带视频的正常提交）
            _rv_policy = _ref_video_mod.policy_for("newapi", model_id)
            if _rv_policy is None:
                raise RuntimeError(
                    f"[中转] 模型 {model_id} 暂不支持参考视频；"
                    "请在中转 /v1/models 中确认 capabilities.ref_video_cap 后再试")
            _video_items, _rv_meta = _ref_video_mod.build_items(
                _rv_policy, reference_videos, uploader=_upload_ref_video)
            if _video_items:
                logger.info("[中转] 参考视频 %d 个进 content[]（role=reference_video，总时长 %.1fs）",
                            len(_video_items), (_rv_meta.get("total_sec") or 0.0))

        refs = [p for p in (_as_path(x) for x in (reference_image_paths or [])) if p]

        _audio_items: List[dict] = []
        _audio_urls: List[str] = []
        is_mega = str(model_id or "").startswith("m-")
        is_yuxi = str(model_id or "").startswith("yx-")
        if reference_audio_paths:
            from generators.ref_audio import (
                RefAudioError,
                audio_can_standalone,
                audio_limits,
                build_items as build_audio_items,
                relay_ref_audio_cap,
            )
            from generators.relay_upload import upload_audio
            audio_cap = relay_ref_audio_cap(model_id)
            if audio_cap <= 0:
                raise RuntimeError(
                    f"[中转] 模型 {model_id} 未声明参考音频能力"
                    "（capabilities.ref_audio_cap）")
            standalone = audio_can_standalone(model_id)
            if not refs and not reference_videos and not standalone:
                raise RuntimeError("[中转] 参考音频必须搭配至少一张参考图或参考视频")
            try:
                _audio_items, _audio_meta = build_audio_items(
                    list(reference_audio_paths),
                    uploader=upload_audio,
                    require_image=not standalone,
                    has_image=bool(refs or reference_videos),
                    max_files=audio_cap,
                    **audio_limits(model_id),
                )
            except RefAudioError as exc:
                raise RuntimeError(f"[中转] 参考音频准备失败：{exc}") from exc
            if _audio_items:
                if is_mega or is_yuxi:
                    _audio_urls = [
                        str(item.get("audio_url", {}).get("url") or "")
                        for item in _audio_items
                        if isinstance(item.get("audio_url"), dict)
                    ]
                    _audio_urls = [url for url in _audio_urls if url]
                logger.info("[中转] 参考音频 %d 段%s", len(_audio_items),
                            "走扁平数组（reference_audios/audio_urls）" if (is_mega or is_yuxi)
                            else "进 content[]（role=reference_audio）")

        image_url = ""
        metadata = {}
        content_refs: List[str] = []
        ref_mode = _ref_mode()
        # 剪映渠道（-jy）：上游只接受公网 http(s) 图片地址，本地图先走 upload-url。
        _is_jy = str(model_id or "").endswith("-jy")
        # 上限按模型：上游动态能力优先（与前端展示同口径），缺失回退本地 spec；
        # 只有显式 single 才强制回到 1 张。
        from model_catalog import ref_image_cap_for_active
        cap = (REF_IMAGE_CAP if ref_mode == "single"
               else ref_image_cap_for_active(model_id, int(spec.get("ref_image_cap") or REF_IMAGE_CAP)))
        if len(refs) > cap:
            logger.warning("[中转] 参考图 %d 张超过模型 %s 上限 %d，只保留前 %d 张",
                           len(refs), model_id, cap, cap)
            refs = refs[:cap]

        if refs and (is_mega or is_yuxi):
            # m-* / yx-* 走 /v1 扁平接口：参考图必须先转 file_url。
            from generators.relay_upload import RelayUploadError, upload_image
            try:
                urls = [upload_image(x) for x in refs]
            except RelayUploadError as exc:
                raise RuntimeError(f"[中转] 参考图上传失败：{exc}") from exc
            if not urls:
                raise RuntimeError("[中转] 参考图上传未返回 file_url，已终止提交")
            image_url = urls[0]
            content_refs = urls
            logger.info("[中转] %s %d 张参考图走 upload-url file_url 数组", model_id, len(urls))
        elif refs and _is_jy:
            # 剪映渠道：上游要求公网 http(s):// 图片地址，本地图先走 upload-url。
            from generators.relay_upload import RelayUploadError, upload_image
            try:
                urls = [upload_image(x) for x in refs]
            except RelayUploadError as exc:
                raise RuntimeError(f"[中转] 剪映渠道参考图转公网 URL 失败：{exc}")
            if urls:
                image_url = urls[0]
                if len(urls) > 1:
                    content_refs = urls
                    logger.info("[中转] 剪映渠道 %d 张参考图走公网 URL", len(urls))
            if not urls:
                raise RuntimeError(
                    "[中转] 剪映渠道参考图全部上传失败（图床不可用），已终止提交——"
                    "商户机器需配置图床或等待 relay 素材直传上线"
                )
        elif refs:
            # 标准模型参考图统一先走 upload-url，只把 file_url 放进请求，
            # 不再把本地图片转 Base64（体积 +33%，容易触发 413）。
            from generators.relay_upload import RelayUploadError, upload_image
            try:
                urls = [upload_image(x) for x in refs]
            except RelayUploadError as exc:
                raise RuntimeError(f"[中转] 参考图上传失败：{exc}") from exc
            if urls:
                image_url = urls[0]
                if len(urls) > 1:
                    content_refs = urls
                    if ref_mode == "multi":
                        metadata["reference_images"] = urls
                    logger.info("[中转] 标准模型 %d 张参考图走 file_url content[]", len(urls))
            if not urls:
                raise RuntimeError("[中转] 参考图上传未返回 file_url，已终止提交")

        catalog_entry = {}
        dynamic_caps = {}
        try:
            from model_catalog import models_for_active
            catalog_entry = models_for_active().get(model_id) or {}
            dynamic_caps = catalog_entry.get("capabilities") or {}
        except Exception:
            catalog_entry = {}
            dynamic_caps = {}
        style_map = {
            "m_flat": "newapi_flat",
            "channel2_flat": "yuxi_flat",
            "ark_content": "ark_content",
        }
        catalog_style = str(catalog_entry.get("video_api_style") or "").strip().lower()
        if catalog_style in style_map:
            param_style = style_map[catalog_style]
        if _video_items and param_style != "ark_content":
            # 只有 ark_content 载荷会携带参考视频项；扁平协议尚无对应字段。
            # 宁可显式报错，也不静默丢弃用户的参考视频。
            raise RuntimeError(
                f"[中转] 模型 {model_id} 的协议（{param_style}）暂不支持参考视频载荷")
        if _audio_items and param_style != "ark_content" and not is_mega and not is_yuxi:
            # m-* 用 reference_audios 数组，yx-* 用 audio_urls 数组；其余扁平协议没有音频字段。
            raise RuntimeError(
                f"[中转] 模型 {model_id} 的协议（{param_style}）暂不支持参考音频载荷")
        catalog_submit_path = str(catalog_entry.get("submit_path") or "").strip()
        if catalog_submit_path.startswith("/"):
            spec["submit_path"] = catalog_submit_path
        # 优先用 pricing.by_resolution（真实可售档），避免 caps 的保守默认值
        # （如 H3 只写 480p）把 1088p/1440p 等档位降级掉。
        _dynamic_pricing = catalog_entry.get("pricing") or {}
        _price_res = (
            list(_dynamic_pricing.get("by_resolution") or {})
            if isinstance(_dynamic_pricing, dict) else []
        )
        _allowed_res = merge_resolutions(_price_res, dynamic_caps.get("resolutions") or [])
        if not _allowed_res:
            _allowed_res = merge_resolutions(spec.get("resolutions") or ["720p"], [])
        res_value = _clamp_resolution(resolution, _allowed_res)
        w, h = _size_for(aspect_ratio, res_value, fallback_w=width, fallback_h=height)
        # 时长优先按当前清晰度的分档规则，其次上游动态 min/max，最后模型规格。
        durations = [int(value) for value in (spec.get("durations") or [5, 10])]
        try:
            from model_catalog import resolution_duration_options
            durations = resolution_duration_options(model_id, res_value, durations)
        except Exception:
            pass
        try:
            dur = int(round(float(duration_sec or 0)))
        except (TypeError, ValueError):
            dur = durations[0]
        if dur not in durations:
            raise RuntimeError(
                f"[中转] 模型 {model_id} 不支持 {dur} 秒；可选时长："
                + "、".join(str(value) for value in durations)
            )

        if param_style == "ark_content":
            # 火山原生 content[] 形态（2026-11-19 中转站《参考图不生效-根因与修复指引》定稿）：
            # /v1 是未文档化旧路径——受理/计费/prompt 都正常但**参考图被静默丢弃**；
            # /v2 文档格式：content = [text(@图片N 引用), image_url×N(role="reference_image")]，
            # ratio/resolution 代替 width/height/n。role 是关键：不带 role 的图片
            # 不符合参考生视频规范。首帧/尾帧续接任务才用 first_frame/last_frame
            # （不能与 reference_* 混用——本渠道 payload 从不发送 first/last_frame
            #   role，尾帧以 reference_image 提交，与参考视频自由组合合法）。
            ark_images: List[dict] = []
            # 多图时 image_url==content_refs[0]（asset 分支两边都赋了首图），去重防双图
            all_urls = list(dict.fromkeys(
                ([image_url] if image_url else []) + list(content_refs)))
            for _u in all_urls:
                ark_images.append({
                    "type": "image_url",
                    "image_url": {"url": _u},
                    "role": "reference_image",
                })
            payload = {
                "model": model_id,
                "content": (
                    [{"type": "text", "text": _ark_bind_refs(prompt or "", len(ark_images))}]
                    + ark_images + _video_items + _audio_items
                ),
                "duration": dur,
                "ratio": aspect_ratio or "9:16",
                "resolution": (resolution or "720p").lower(),
            }
        elif param_style == "yuxi_flat" or is_yuxi:
            # YuxiBox Channel 2 扁平 DTO：seconds/aspect_ratio/image_urls。
            payload = {
                "model": model_id,
                "prompt": prompt or "",
                "seconds": dur,
                "resolution": res_value,
                "aspect_ratio": aspect_ratio or "16:9",
            }
            image_urls = list(dict.fromkeys(
                ([image_url] if image_url else []) + list(content_refs)
            ))
            if image_urls:
                payload["image_urls"] = image_urls
            if _audio_urls:
                # YuxiBox 参考音频：与 image_urls 并列的扁平数组。上游文档只写了
                # 「最多 10 图、5 视频、5 音频」，字段名以实测为准（先按 audio_urls）。
                payload["audio_urls"] = _audio_urls
        elif is_mega:
            # m-* 走 /v1 扁平 DTO：参考图/音频只传 file_url 数组，禁止 content[]。
            payload = {
                "model": model_id,
                "prompt": prompt or "",
                "duration": dur,
                "resolution": res_value,
                "ratio": aspect_ratio or "9:16",
            }
            reference_images = list(dict.fromkeys(
                ([image_url] if image_url else []) + list(content_refs)
            ))
            if reference_images:
                payload["reference_images"] = reference_images
            if _audio_urls:
                payload["reference_audios"] = _audio_urls
        else:
            payload = {
                "model": model_id,
                "prompt": prompt or "",
                "duration": dur,
                "width": w,
                "height": h,
                "n": 1,
            }
            if content_refs:
                # 多图：v1 content[] 已实测可被网关接受（2 张 → 上游额度检查通过）。
                payload["content"] = [
                    {"type": "image_url", "image_url": {"url": u}}
                    for u in content_refs
                ]
            elif image_url:
                payload["image"] = image_url
            if metadata:
                payload["metadata"] = metadata

        submit_path = str(spec.get("submit_path") or "/v2/video/generations")
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        ref_count = len(content_refs) or (1 if image_url else 0)
        content_length = len(_json.dumps(payload, ensure_ascii=False).encode("utf-8"))
        logger.info(
            "[中转] submit model=%s duration=%ds %dx%d ref=%d mode=%s bytes=%d prompt=%r",
            model_id, dur, w, h, ref_count,
            ref_mode, content_length, (prompt or "")[:60],
        )

        async with httpx.AsyncClient(timeout=_SUBMIT_TIMEOUT) as client:
            # 1) 提交（网络断连重试 2 次；任务型接口不会因断连产生第二个任务：
            #    只有收到 2xx 才认为提交成功）
            last_exc = None
            resp = None
            for attempt in range(3):
                try:
                    resp = await client.post(
                        f"{base}{submit_path}",
                        headers=headers, json=payload,
                    )
                    break
                except (httpx.TransportError, httpx.TimeoutException) as exc:
                    last_exc = exc
                    if attempt < 2:
                        delay = 3.0 * (2 ** attempt)
                        logger.warning("[中转] POST 网络异常 (attempt %d/3): %s; %.0fs 后重试",
                                       attempt + 1, exc, delay)
                        await asyncio.sleep(delay)
            if resp is None:
                raise RuntimeError(f"[中转] 提交失败（网络异常，已重试 2 次）: {last_exc}")
            if resp.status_code >= 400:
                request_id = (
                    resp.headers.get("x-request-id")
                    or resp.headers.get("x-oneapi-request-id")
                    or resp.headers.get("x-request-id")
                    or ""
                )
                logger.warning(
                    "[中转] submit rejected model=%s path=%s status=%s request_id=%s "
                    "content_length=%s body=%s",
                    model_id, submit_path, resp.status_code, request_id or "-",
                    content_length, resp.text[:500].replace("\n", " "),
                )
                detail = _format_submit_error(resp, model_id)
                if _audio_items and _looks_like_audio_rejection(resp):
                    detail += (
                        "\n本次提交包含参考音频。该中转/渠道可能未开放 Seedance 音频能力；"
                        "请移除参考音频，或换用已确认支持音频的模型后重试。"
                    )
                raise RuntimeError(detail)

            task_id = _extract_task_id(_json_or_empty(resp))
            if not task_id:
                raise RuntimeError(f"[中转] 提交未返回 task_id: {resp.text[:300]}")
            self.last_task_id = task_id
            if on_task_id:
                try:
                    on_task_id(task_id)
                except Exception:
                    logger.warning("[中转] 持久化上游 task_id 失败", exc_info=True)
            self.last_usage = {
                "provider": "newapi", "model": model_id, "duration": dur,
                "ref_mode": ref_mode,
            }
            logger.info("[中转] task_id=%s 开始轮询（最长 %d 分钟）",
                        task_id, _POLL_TIMEOUT_SEC // 60)

            # 2) 轮询
            deadline = time.time() + _POLL_TIMEOUT_SEC
            last_status = ""
            while time.time() < deadline:
                await asyncio.sleep(_POLL_INTERVAL)
                try:
                    poll = await client.get(
                        f"{base}{submit_path}/{task_id}", headers=headers,
                    )
                except (httpx.TransportError, httpx.TimeoutException) as exc:
                    # 查询失败不重新提交，继续查同一个 task_id
                    logger.warning("[中转] 轮询网络异常 task=%s: %s（继续轮询）", task_id, exc)
                    continue
                if poll.status_code >= 400:
                    # 429/5xx 视为瞬态（限流/网关抖动）继续等；4xx 视为真失败
                    if poll.status_code == 429 or poll.status_code >= 500:
                        logger.warning("[中转] 轮询 HTTP %s，继续等待", poll.status_code)
                        continue
                    raise RuntimeError(
                        f"[中转] 查询任务失败 HTTP {poll.status_code}: {poll.text[:300]}"
                    )
                body = _json_or_empty(poll)
                data = _unwrap(body)
                status = str(data.get("status") or "").lower()
                if status and status != last_status:
                    logger.info("[中转] task=%s status=%s", task_id, status)
                    last_status = status
                if status in _DONE_MARKERS:
                    # 上游任务详情带 usage（如 completion_tokens/total_tokens），
                    # 透传给任务表做计费核对；旧版只看 last_usage 的 provider 字段。
                    _usage = data.get("usage")
                    if isinstance(_usage, dict):
                        _u = self.last_usage if isinstance(self.last_usage, dict) else {}
                        _u.update({
                            "total_tokens": int(_usage.get("total_tokens") or 0),
                            "completion_tokens": int(_usage.get("completion_tokens") or 0),
                            "total_seconds": int(data.get("duration") or dur or 0),
                        })
                        self.last_usage = _u
                    url = _extract_video_url(data, base)
                    if not url:
                        raise RuntimeError(f"[中转] 任务完成但无视频地址: {json_safe(data)}")
                    self.last_video_url = url
                    await asyncio.sleep(1.0)  # 给 CDN 一点落盘时间
                    out = await self._download(client, url, base, headers)
                    logger.info("[中转] 成功 model=%s duration=%ds bytes=%d",
                                model_id, dur, len(out.data or b""))
                    return out
                if status in _FAILED_MARKERS:
                    logger.warning("[中转] task=%s 上游失败原始响应: %s",
                                   task_id, json_safe(data)[:500])
                    raise RuntimeError(f"[中转] 任务失败: {_extract_error_text(data)}")
            raise RuntimeError(
                f"[中转] 轮询超时（{_POLL_TIMEOUT_SEC // 60} 分钟）task={task_id}；"
                "任务可能仍在上游运行，请勿直接重试以免重复扣费"
            )

    async def query_existing_task(
        self, provider_task_id: str, model_id: str = "", *, download: bool = True,
    ) -> dict:
        """核对已提交上游的任务；成功时返回视频地址，download=True 时同时下载。"""
        api_key = _api_key()
        if not api_key:
            raise RuntimeError("[中转] 未配置 API Key，无法核对上游任务")
        base = _base_url()
        spec = spec_for(model_id) if model_id else {}
        submit_path = str(spec.get("submit_path") or "/v2/video/generations")
        headers = {"Authorization": f"Bearer {api_key}"}
        async with httpx.AsyncClient(timeout=_SUBMIT_TIMEOUT) as client:
            response = await client.get(
                f"{base}{submit_path}/{provider_task_id}",
                headers=headers,
            )
            if response.status_code >= 400:
                raise RuntimeError(
                    f"[中转] 查询上游任务失败 HTTP {response.status_code}: "
                    f"{response.text[:300]}"
                )
            data = _unwrap(_json_or_empty(response))
            status = str(data.get("status") or "").lower()
            if status in _DONE_MARKERS:
                usage = data.get("usage")
                if isinstance(usage, dict):
                    self.last_usage = {
                        "total_tokens": int(usage.get("total_tokens") or 0),
                        "completion_tokens": int(usage.get("completion_tokens") or 0),
                        "total_seconds": int(data.get("duration") or 0),
                    }
                url = _extract_video_url(data, base)
                if not url:
                    raise RuntimeError("[中转] 上游任务已完成，但没有视频地址")
                self.last_video_url = url
                if not download:
                    return {
                        "status": "succeeded",
                        "output": None,
                        "video_url": url,
                        "usage": self.last_usage,
                    }
                output = await self._download(client, url, base, headers)
                return {
                    "status": "succeeded",
                    "output": output,
                    "video_url": url,
                    "usage": self.last_usage,
                }
            if status in _FAILED_MARKERS:
                return {
                    "status": "failed",
                    "error": _extract_error_text(data),
                    "usage": {},
                }
            return {"status": status or "unknown", "usage": {}}

    async def _download(self, client: httpx.AsyncClient, url: str,
                        base: str, headers: dict) -> VideoOutput:
        """下载成片。同站 URL 带 Bearer；跨站 CDN 不带，避免泄露 key。"""
        dl_headers = headers if _same_host(url, base) else {}
        try:
            resp = await client.get(url, headers=dl_headers,
                                    follow_redirects=True, timeout=_DOWNLOAD_TIMEOUT)
            resp.raise_for_status()
        except httpx.HTTPStatusError as exc:
            raise RuntimeError(
                f"[中转] 成片下载失败 HTTP {exc.response.status_code}: {url[:160]}"
            )
        if "json" in (resp.headers.get("content-type") or "").lower():
            raise RuntimeError(f"[中转] 成片地址返回 JSON 而非视频: {resp.text[:300]}")
        return VideoOutput(fmt="bytes", ext="mp4", data=resp.content,
                           usage=self.last_usage)


def json_safe(data) -> str:
    """日志/报错里安全序列化响应体（截断）。"""
    try:
        return _json.dumps(data, ensure_ascii=False)[:300]
    except Exception:
        return str(data)[:300]
