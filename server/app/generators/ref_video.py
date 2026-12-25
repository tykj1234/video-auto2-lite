# -*- coding: utf-8 -*-
"""ref_video —— 参考视频策略模块（渠道 → 模型 → 策略 的唯一事实源）

2026-11-22 从 seedance2_generator / newapi_generator 抽取模块化：
两个渠道的 content[] DTO 完全一致（``type:video_url`` + ``role:reference_video``），
差异只在「来源→URL」的策略和限制：

| 渠道      | URL 策略                                       | 白名单           | 限制                      |
|-----------|------------------------------------------------|------------------|---------------------------|
| seedance2 | 本地→base64 data URI；http(s)/asset:// 透传     | 无（全模型）     | ≤3 个、总时长 ≤15s（软）  |
| newapi  | 本地→图床公网直链（base64/asset 视频上游拒收） | 首批仅 mini-jy   | 单条 ≤15s 硬、≥480P 硬    |

调用方（各生成器）只需要：

    policy = ref_video.policy_for(kind, model)      # None = 该模型不支持
    items, meta = ref_video.build_items(policy, ref_videos, uploader)
    content.extend(items)

新增渠道/放开新模型 = 在本文件加一条策略，生成器零改动。

「模仿什么」没有参数/开关，全靠提示词（中转 2026-11-23 口径）：
- 每个视频项带唯一 ``id``（视频1/视频2…），提示词用 ``@视频N`` 引用，
  显式写要模仿的要素（运镜节奏/主体外观/风格色调）；不写则模型自行取舍
- reference_video 与 reference_image 可自由混；不能与 first_frame/last_frame 混用
- jy 渠道 2.5 专属进阶（网关透传、未实测，暂不接）：omni_reference_task_type
  "edit"(改编)/"extend"(续写)，需 duration:-1 智能时长 + ratio adaptive
- 计费：输入视频时长计入计费时长（jy 480P 实测 ≈3.2 分/s）——VIDEO 端按条
  计数模式（1 积分/条）不受影响
"""
import logging
import mimetypes
import re
import subprocess
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Callable, List, Optional, Tuple

logger = logging.getLogger(__name__)


class RefVideoError(RuntimeError):
    """参考视频来源/约束不满足（调用方应显式失败，不静默降级）。"""


@dataclass(frozen=True)
class RefVideoPolicy:
    """一个渠道（或渠道内一批模型）的参考视频策略。"""

    kind: str                     # 生成器 kind（newapi/seedance2/…）
    label: str                    # 展示名
    url_mode: str                 # base64（本地→data URI）/ public_url（本地→图床直链）
    models: Optional[frozenset]   # 允许的模型 ID；None = 该渠道全部模型
    max_videos: int               # 参考视频个数上限（超出截断并告警）
    max_total_sec: float          # 参考视频总时长上限
    total_hard: bool              # True=超总时长直接报错；False=仅告警（软约束）
    per_video_max_sec: Optional[float]  # 单条时长硬上限；None=不校验
    min_pixels: Optional[int]     # 分辨率下限（宽×高）；None=不校验
    strict: bool                  # True=来源无效/上传失败直接报错；False=跳过该条
    min_pixels_text: str = ""     # 报错用的人话口径（如「≥480P（像素≥40.8 万）」）


def probe_video(path) -> Tuple[float, int, int]:
    """ffprobe/ffmpeg 探测 (时长秒, 宽, 高)；ffmpeg 不可用时用纯 Python 解析 MP4 兜底。"""
    try:
        from imageio_ffmpeg import get_ffmpeg_exe as _gfe
        exe = _gfe()
    except Exception:
        exe = "ffmpeg"
    try:
        r = subprocess.run([exe, "-i", str(path)], capture_output=True,
                           text=True, timeout=15)
        info = r.stderr or ""
        dm = re.search(r"Duration: (\d+):(\d+):([\d.]+)", info)
        rm = re.search(r"Video: .*?, (\d+)x(\d+)", info)
        dur = (int(dm.group(1)) * 3600 + int(dm.group(2)) * 60
               + float(dm.group(3))) if dm else 0.0
        w, h = (int(rm.group(1)), int(rm.group(2))) if rm else (0, 0)
        if dur > 0 or (w > 0 and h > 0):
            return dur, w, h
    except Exception:
        pass
    try:
        from video_probe import probe_mp4
        return probe_mp4(path)
    except Exception:
        return 0.0, 0, 0


def _to_data_uri(src: str) -> str:
    """seedance2 语义：http(s)/asset:///%data 直出；本地文件 → base64 data URI。"""
    s = str(src or "").strip()
    if s.startswith(("http://", "https://", "asset://", "data:")):
        return s
    p = Path(s)
    if p.exists():
        mime = mimetypes.guess_type(p.name)[0] or "video/mp4"
        import base64
        b64 = base64.b64encode(p.read_bytes()).decode("ascii")
        return f"data:{mime};base64,{b64}"
    logger.warning("[ref_video] 参考视频来源无效，跳过: %r", src)
    return ""


def _to_public_url(src: str, uploader: Callable) -> str:
    """newapi 语义：本地文件 → 图床公网直链；http(s)/asset:// 透传。"""
    s = str(src or "").strip()
    if s.startswith(("http://", "https://", "asset://")):
        return s
    if not uploader:
        raise RefVideoError("jy 渠道仅收公网 http(s) 直链，且未提供图床上传器")
    return str(uploader(s) or "").strip()


# ── 策略表 ────────────────────────────────────────────────────────────

SEEDANCE2_POLICY = RefVideoPolicy(
    kind="seedance2", label="Seedance 2.0 官方 Ark 直连",
    url_mode="base64", models=None, max_videos=3,
    max_total_sec=15, total_hard=False, per_video_max_sec=None,
    min_pixels=None, strict=False,
)

# 中转 referenceVideoModels 白名单（2026-11-23 中转 v1.4.72 放开，最终确认）。
# 本白名单只收「中转已放开 + 本注册表已存在」的模型：
#   ✅ 已接入 4 个（最终）：mini-jy / 2-5-jy / wan3.0-video / wan3.0-video-prime
#   ❌ 对本租户不开放（中转 2026-11-23 拍板，价格组隐藏，勿加）：
#      doubao-seedance-2-0-jy / doubao-seedance-2-0-fast-jy
#      日后若中转开放会更新契约文件（API中转/docs/参考视频开放状态.md）并通知；
#      token 系等中转补完含视频预扣代码后另行通知。
NEWAPI_REF_VIDEO_MODELS = frozenset({
    "doubao-seedance-2-0-mini-jy",
    "doubao-seedance-2-5-jy",
    "wan3.0-video",
    "wan3.0-video-prime",
    # 中转代码白名单已包含；本租户模型列表当前也可见。
    "doubao-seedance-2-0-jy",
    "doubao-seedance-2-0-fast-jy",
})
NEWAPI_POLICY = RefVideoPolicy(
    kind="newapi", label="中转·剪映渠道（走中转）",
    url_mode="public_url", models=NEWAPI_REF_VIDEO_MODELS, max_videos=5,
    max_total_sec=15, total_hard=True, per_video_max_sec=15,
    min_pixels=407696, strict=True,   # NEWAPI上游硬门槛实测：像素总数 ≥407,696（≈480P）
    min_pixels_text="≥480P（像素总数 ≥407,696）",
)


def to_data_uri(src: str) -> str:
    """seedance2 语义（公开名）：http(s)/asset:///%data 直出；本地→base64 data URI。"""
    return _to_data_uri(src)


def relay_ref_video_cap(model_id: str) -> int:
    """读中转动态能力里的参考视频上限；缺字段/非法值按 0。"""
    try:
        from model_catalog import models_for_active
        entry = models_for_active().get(str(model_id or "").strip()) or {}
        caps = entry.get("capabilities")
        if not isinstance(caps, dict):
            return 0
        return max(0, int(caps.get("ref_video_cap") or 0))
    except (TypeError, ValueError):
        return 0
    except Exception:
        return 0


def relay_supports_ref_video(model_id: str) -> Optional[bool]:
    """读中转动态能力：ref_video_cap>0 表示可用；缺字段表示不可用。

    返回 None 表示模型目录无数据（如未同步/未知模型），调用方按不可用处理。
    """
    try:
        from model_catalog import models_for_active
        entry = models_for_active().get(str(model_id or "").strip()) or {}
        caps = entry.get("capabilities")
        if not isinstance(caps, dict):
            return None
        if "ref_video_cap" not in caps:
            return None
        return int(caps.get("ref_video_cap") or 0) > 0
    except Exception:
        return None


def ref_video_limits(model_id: str) -> dict:
    """按模型家族返回参考视频时长上限：Seedance 2.5 单条/总计 30s，2.0 为 15s。"""
    low = str(model_id or "").strip().lower()
    if "seedance-2-5" in low or "seedance-2.5" in low:
        return {"max_total_sec": 30, "per_video_max_sec": 30}
    return {"max_total_sec": 15, "per_video_max_sec": 15}


def policy_for(kind: str, model: str = "") -> Optional[RefVideoPolicy]:
    """按 (生成器 kind, 模型 ID) 取参考视频策略；不支持返回 None。"""
    kind = (kind or "").strip().lower()
    model = str(model or "").strip()
    if kind == "seedance2":
        return SEEDANCE2_POLICY
    if kind == "newapi":
        # 严格按中转动态能力：ref_video_cap 存在且 >0 才允许。
        # 中转 v1.4.198 起白名单模型会返回 5，未放开模型不返回该字段。
        cap = relay_ref_video_cap(model)
        if cap <= 0:
            return None
        return replace(
            NEWAPI_POLICY,
            max_videos=cap,
            **ref_video_limits(model),
        )
    return None


def supports_ref_video(kind: str, model: str = "") -> bool:
    return policy_for(kind, model) is not None


# ── 构建 content[] 项 ─────────────────────────────────────────────────

def build_items(policy: RefVideoPolicy, ref_videos,
                uploader: Optional[Callable] = None) -> Tuple[List[dict], dict]:
    """参考视频来源 → content[] 项（role=reference_video）+ 探测元数据。

    policy.strict=True（newapi）：来源无效/超限/上传失败 → RefVideoError 显式失败；
    policy.strict=False（seedance2）：无效来源跳过（与历史行为一致），
    总时长超限仅记日志（真正拒单在上游，这里提前给可定位的告警）。
    """
    if policy is None:
        raise RefVideoError("该渠道/模型不支持参考视频")
    rv_list = list(ref_videos or [])
    if len(rv_list) > policy.max_videos:
        logger.warning("[ref_video] 参考视频 %d 个超上限 %d，截断为前 %d 个",
                       len(rv_list), policy.max_videos, policy.max_videos)
        rv_list = rv_list[:policy.max_videos]

    items: List[dict] = []
    urls: List[str] = []
    total = 0.0
    probed = 0
    for rv in rv_list:
        src = (rv.get("path") if isinstance(rv, dict) else str(rv) or "").strip()
        if not src:
            continue
        if policy.url_mode == "base64":
            url = _to_data_uri(src)
            if not url:
                continue
        else:
            p = Path(src)
            if not p.exists() and not src.startswith(("http://", "https://", "asset://")):
                if policy.strict:
                    raise RefVideoError(f"参考视频文件不存在: {src}")
                logger.warning("[ref_video] 参考视频来源无效，跳过: %r", src)
                continue
            # 时长/分辨率硬校验（探测成功才判；探测失败软跳过）
            if policy.per_video_max_sec or policy.min_pixels:
                d, w, h = probe_video(src)
                if policy.per_video_max_sec and d and d > policy.per_video_max_sec:
                    raise RefVideoError(
                        f"参考视频 {p.name} 时长 {d:.1f}s 超上限 "
                        f"{policy.per_video_max_sec:g}s，请截取更短的片段")
                if policy.min_pixels and w and h and w * h < policy.min_pixels:
                    raise RefVideoError(
                        f"参考视频 {p.name} 分辨率 {w}x{h} 低于 "
                        f"{policy.min_pixels_text or '最低要求'}，请换更清晰的素材")
            try:
                url = _to_public_url(src, uploader)
            except RefVideoError:
                raise
            except Exception as exc:
                if policy.strict:
                    raise RefVideoError(f"参考视频转公网直链失败：{exc}")
                logger.warning("[ref_video] 参考视频转 URL 失败，跳过: %r (%s)", src, exc)
                continue
            if not url:
                if policy.strict:
                    raise RefVideoError(f"参考视频转公网直链失败（空 URL）：{src}")
                continue
        urls.append(url)
        p2 = Path(src)
        if p2.exists():
            d2, _, _ = probe_video(p2)
            if d2:
                total += d2
                probed += 1

    if urls and policy.total_hard and probed and total > policy.max_total_sec:
        raise RefVideoError(
            f"参考视频总时长 {total:.1f}s 超上限 {policy.max_total_sec:g}s，"
            "请减少参考视频数量或换更短的片段")

    items = [{"type": "video_url", "video_url": {"url": u},
              "role": "reference_video", "id": f"视频{i}"}
             for i, u in enumerate(urls, 1)]
    meta = {"urls": urls, "total_sec": (total if probed else 0.0),
            "count": len(items)}
    return items, meta
