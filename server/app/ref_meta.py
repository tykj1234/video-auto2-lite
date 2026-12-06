# -*- coding: utf-8 -*-
"""参考图标签体系 —— subject / category / 中文名的唯一事实源。

两套口径必须区分，不要混用：

  subject（打标口径，描述「画面里有什么」）
      person | product | environment | text | other（打标枚举）
      + ai_portrait | background（参考图分类扩展，打标枚举外）
  category（生成端口径，决定 content[] 分类桶 / 图片编号排序）
      character | product | scene | background | ai_portrait | other

映射：SUBJECT2CAT / CAT2SUBJECT；中文名只在本文件维护。

2026-11-28 收敛背景：此前同一概念散落 10+ 份——
  wb_tagging._SUBJECTS、wb_script_vision._SUBJECT_CN、
  seedance_prompt._CATEGORY_CN/_DEFAULT_FEATURE/_DEFAULT_FEATURE_CN/_SUBJ_CN、
  前端 video-gen.js 4 张表 + local-lib.js 2 张表；
  且 environment 有「场景 / 环境」两种叫法。新增分类只改本文件。
"""
from __future__ import annotations

from typing import Iterable, List

# ── 枚举 ──────────────────────────────────────────────────────────────
# 打标输出 subject 只能是这 5 个（跨行业稳定）
SUBJECTS = ("person", "product", "environment", "text", "other")
# 参考图分类里存在、但打标不输出的扩展属性
EXTRA_SUBJECTS = ("ai_portrait", "background")
ALL_SUBJECTS = SUBJECTS + EXTRA_SUBJECTS

# ── 中文名（显示用；统一「场景」，不再出现「环境」口径）────────────────
SUBJECT_CN = {
    "person": "人物",
    "product": "商品",
    "environment": "场景",
    "text": "文字",
    "other": "其他",
    "ai_portrait": "AI形象",
    "background": "背景",
}

CATEGORY_CN = {
    "character": "人物",
    "ai_portrait": "AI形象",
    "product": "商品",
    "scene": "场景",
    "background": "背景",
    "other": "其他",
}

# ── 双向映射 ──────────────────────────────────────────────────────────
SUBJECT2CAT = {
    "person": "character",
    "product": "product",
    "environment": "scene",
    "background": "background",
    "ai_portrait": "ai_portrait",
    "text": "other",
    "other": "other",
}

CAT2SUBJECT = {
    "character": "person",
    "product": "product",
    "scene": "environment",
    "background": "background",
    "ai_portrait": "ai_portrait",
    "other": "other",
}

# 中文 → category（兼容旧数据/前端中文分类；含尾帧，生成端专用）
CN2CATEGORY = {
    "人物": "character",
    "角色": "character",
    "AI形象": "ai_portrait",
    "商品": "product",
    "产品": "product",
    "场景": "scene",
    "背景": "background",
    "尾帧": "last_frame",
    "续接帧": "last_frame",
    "其他": "other",
    "其它": "other",
}

# 中文 → subject（前端多选 / 中文回写场景）
CN2SUBJECT = {
    "人物": "person",
    "角色": "person",
    "AI形象": "ai_portrait",
    "商品": "product",
    "产品": "product",
    "场景": "environment",
    "环境": "environment",
    "背景": "background",
    "文字": "text",
    "其他": "other",
    "其它": "other",
}

# ── 主体定义句的特征名（Seedance「将 图片N 中的<特征>定义为 <主体N>」）──
SUBJECT_FEATURE_CN = {
    "person": "人物主体",
    "ai_portrait": "人物形象",
    "product": "产品外观",
    "environment": "场景环境",
    "background": "背景环境",
    "text": "文字信息",
    "other": "主体",
}

CATEGORY_FEATURE_CN = {
    "character": "人物主体",
    "ai_portrait": "人物形象",
    "product": "产品外观",
    "scene": "场景环境",
    "background": "背景环境",
}

# 中文 category → 特征名（旧前端传中文分类时的兜底）
CATEGORY_CN_FEATURE_CN = {
    "人物": "人物主体",
    "角色": "人物主体",
    "AI形象": "人物形象",
    "商品": "产品外观",
    "场景": "场景环境",
    "背景": "背景环境",
}


# ── 归一与格式化 ──────────────────────────────────────────────────────
def normalize_subjects(raw, main: str = "", limit: int = 3) -> List[str]:
    """把任意来源的 subjects 收敛成合法、去重、含主分类的列表。

    - raw 支持 list / str（逗号分隔）/ None
    - 非法值丢弃；主分类 main 不在列表时插到首位
    - limit 截断（默认 3，防止一张图标签过多稀释提示词）
    - 空输入且无 main → []（调用方自行回退）
    """
    vals: List[str] = []
    if isinstance(raw, str):
        vals = [x.strip() for x in raw.split(",")]
    elif isinstance(raw, Iterable):
        vals = [str(x or "").strip() for x in raw]
    out: List[str] = []
    seen = set()
    for v in vals:
        s = v.lower()
        if s in ALL_SUBJECTS and s not in seen:
            seen.add(s)
            out.append(s)
            if len(out) >= limit:
                break
    m = str(main or "").strip().lower()
    if m in ALL_SUBJECTS and m not in seen:
        out.insert(0, m)
    return out[:limit]


def labels_cn(subjects: Iterable, limit: int = 3) -> str:
    """["person","product","environment"] → "人物+商品+场景"。"""
    out = []
    for s in (subjects or []):
        k = str(s or "").strip().lower()
        if k:
            out.append(SUBJECT_CN.get(k, k))
        if len(out) >= limit:
            break
    return "+".join(out)


def subject_to_cat(subject: str) -> str:
    return SUBJECT2CAT.get(str(subject or "").strip().lower(), "other")


def cat_to_subject(category: str) -> str:
    c = str(category or "").strip()
    if c in CN2CATEGORY:
        c = CN2CATEGORY[c]
    return CAT2SUBJECT.get(c, "other")


def cn_to_subject(value: str) -> str:
    v = str(value or "").strip()
    return CN2SUBJECT.get(v, v if v in ALL_SUBJECTS else "other")


__all__ = [
    "SUBJECTS", "EXTRA_SUBJECTS", "ALL_SUBJECTS",
    "SUBJECT_CN", "CATEGORY_CN",
    "SUBJECT2CAT", "CAT2SUBJECT", "CN2CATEGORY", "CN2SUBJECT",
    "SUBJECT_FEATURE_CN", "CATEGORY_FEATURE_CN", "CATEGORY_CN_FEATURE_CN",
    "normalize_subjects", "labels_cn",
    "subject_to_cat", "cat_to_subject", "cn_to_subject",
]
