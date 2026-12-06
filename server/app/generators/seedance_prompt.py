"""Seedance 2.0 提示词格式转换（系统优化层·格式转换）。

文档铁证（火山引擎 Seedance 2.0 提示词指南 + 官方 sd2-pe 技能）：
- 模型用 ``{}`` 标记台词/口播，``<>`` 音效，``（）`` BGM（注意 BGM 用全角括号），``【】`` 字幕。
- 纯文字不包 ``{}`` 会被当「画面/场景描述」(空间层)，**不会念出来** → 必须包 ``{}`` 才能出声。
- 音色用文字描述指定，须与画面主体性别一致：有参考图时由 LLM 看图判断（女→女声、男→男声），无图时按文案判断。
- 时长用 duration 参数控制(4-15s)，提示词里**别写精确秒数**（模型对精确时间支持不稳定）。
- 参考图：content 数组加 ``{type:image_url, image_url:{url}, role:reference_image}``，提示词用 ``图片N`` 指代。
  生成提示词时同一批参考图会**同时原样直传**给多模态 LLM（看主体性别定音色）；视频生成链路不受影响。

入口：``to_seedance_prompt(narration, duration, aspect, voice, ref_images)``
- voice: 默认 None = 不写死，由 LLM 看参考图/文案判断；传值则作为强制指定音色。
- ref_images: 有序列表，元素 ``{"category": "角色图"/"商品图"/"场景图"/"背景图", "path": "..."}``
  顺序即 图片N 编号（与 generation_backend 传给 API 的 content 数组顺序一致）。
"""
import re
import sys
import time
import json
import logging
from pathlib import Path

logger = logging.getLogger("seedance_prompt")

# 标签体系唯一事实源（2026-11-28 收敛）：subject/category/中文名/特征名统一在 ref_meta。
# 保留 _xxx 别名避免改满文件调用点。
from ref_meta import (  # noqa: E402
    SUBJECT_CN as _SUBJECT_CN,
    SUBJECT_FEATURE_CN as _SUBJECT_FEATURE_CN,
    CATEGORY_FEATURE_CN as _DEFAULT_FEATURE,
    CATEGORY_CN_FEATURE_CN as _DEFAULT_FEATURE_CN,
)

# Seedance 2.0 官方参考视频维度：仅此 4 个（见 docs/Seedance2_参考视频提示词规范.md）。
# 「主体」「other」等非官方词必须归一，否则会生成「参考 <视频1> 中的other，生成。」
# 这种模型无法解析的句式。
_CAT_CN = {
    # 官方维度（英文 key → 中文）
    "camera": "运镜", "motion": "运镜", "运镜": "运镜", "镜头": "运镜",
    "action": "动作", "动作": "动作",
    "style": "风格", "风格": "风格",
    "audio": "音效", "sound": "音效", "音效": "音效", "声音": "音效",
    # 同义/近义中文 → 官方维度
    "运动": "运镜", "摄影": "运镜", "视角": "运镜",
    "表演": "动作", "动作节奏": "动作", "人物动作": "动作",
    "光影": "风格", "色调": "风格", "质感": "风格", "氛围": "风格", "视觉风格": "风格",
    "配音": "音效", "音乐": "音效", "bgm": "音效",
}
# 非官方维度（主体/其他/空）→ 兜底为「运镜」。
# 官方没有"主体"维度：参考视频用于复用动作/运镜/风格/音效，主体一致性应由参考图承载。
_NON_OFFICIAL_CATS = {"主体", "其他", "其它", "subject", "other", "", "object", "content"}
_CAT_FALLBACK = "运镜"


def _cn_cat(raw: str) -> str:
    """将 category 字符串规范化为官方中文维度（支持逗号分隔的多值）。

    未知/非官方维度（other、主体、空等）统一兜底为「运镜」——官方只认
    动作/运镜/风格/音效，原样透传会让模型拿到无法解析的句式。
    """
    # 空串本身就是一个可触发的非法维度（前端允许选视频但不打标签），
    # 必须先判空再按分隔符拆；否则 parts 为空、返回 ""，调用方
    # ref_inject 的 `if not cat: continue` 会静默丢掉这条绑定句，
    # 视频仍进 content 数组却没有任何提示词引用它。
    if not raw or not str(raw).strip():
        return _CAT_FALLBACK
    parts = []
    for p in str(raw).split(","):
        p = p.strip()
        if not p:
            continue
        if p in _NON_OFFICIAL_CATS:
            parts.append(_CAT_FALLBACK)
            continue
        mapped = _CAT_CN.get(p)
        if mapped is None:
            logger.warning("[seedance_prompt] 未知参考视频维度 %r → 兜底 %r", p, _CAT_FALLBACK)
            mapped = _CAT_FALLBACK
        parts.append(mapped)
    if not parts:
        return _CAT_FALLBACK
    return ",".join(parts)

def _normalize_ref_videos(ref_videos):
    """将 ref_videos 从 wb_api 的 dict 格式转换为 to_seedance_prompt 需要的 list 格式。
    输入: {"motion": [{"id": "xxx", "source": "library", ...}]} 或 [{"category": "运镜", "path": "xxx"}]
    输出: [{"category": "运动", "path": "xxx"}, ...]
    """
    if not ref_videos:
        return []
    if isinstance(ref_videos, list):
        return ref_videos
    result = []
    for category, items in ref_videos.items():
        if not isinstance(items, list):
            continue
        for item in items:
            if isinstance(item, dict):
                # 项内自带 category（前端标签）优先于 dict 的 key——dict key 是粗分组，
                # 项内标签才是用户在参考视频选择器里真正选的维度
                path = item.get("id") or item.get("path") or ""
                cat = str(item.get("category") or "").strip() or str(category)
                if not path:
                    continue
                result.append({"category": cat, "path": path})
            elif isinstance(item, str):
                result.append({"category": str(category), "path": item})
    return result


# Lite 版不注入旧 video 仓库路径；如后续需要 LLM 调用，在 services 层显式依赖。


# ── 系统提示词（融合 sd2-pe 八大要素 + 路径 A/B + 全角符号 + 兜底包）──
_SYSTEM_PROMPT = (
    "你是一名资深短视频导演兼提示词工程师：根据【口播旁白】和随附的【参考图】"
    "设计 Seedance 2.0（字节豆包文生视频）可直接生成『带真人配音短视频』的分镜提示词。\n"
    "参考图不是装饰：画面里的人物外形、商品包装、环境陈设都应来自参考图（图里有什么就用什么），"
    "旁白是信息点与节奏的来源；两者冲突时画面以参考图为准。\n"
    "\n"
    "  最终产物 = 分镜脚本，必须同时满足：\n"
    "   1. 镜头描述：客观画面描写，禁止主观情绪动词（如\"震惊\"\"突然瞪大\"等），用动作细节替代；\n"
    "   2. 口播台词：从原始旁白截取对应片段包进 {}，覆盖全部旁白、不增不减核心卖点，严禁改写或发挥；\n"
    "   3. 禁止输出任何标题、分隔线（---）、注释（*注：*）、音效标记（<xxx>）、分组标签（【xxx】）。"
    "只有被 {} 包住的文字才会被念出来；裸文字会被当成画面、不会发声。\n"
    "\n"
    "【设计流程（动手写之前先想清楚，再落笔）】\n"
    "  1. 拆旁白：按顺序列出信息点/卖点/行动号召，标出每个信息点对应的口播片段；\n"
    "  2. 盘点参考图：逐张确认这张图能提供什么——人物外形（服饰/发型/气质）、"
    "商品外观（包装/颜色/造型）、场景陈设（空间/道具/光线）；（有打标明细时以明细为准）\n"
    "  3. 配镜头：一个信息点配一个镜头，并为该镜选定画面依据——商品卖点镜用商品图或"
    "含商品的图做特写，口播镜用人物图锚定外形，环境镜用场景图；同一张图可服务多个镜头；\n"
    "  4. 按格式写：每镜画面描述必须体现所选参考图的可见特征（如『<主体1> 拿起 "
    "图片2 同款绿色包装』），不得只写『参考图片N』一句空话；没有参考图时按旁白内容"
    "设计合理画面。\n"
    "\n"
    "【八大核心要素自检（产出前逐项核对，缺失按默认策略补全）】\n"
    "  精准主体 + 动作细节 + 场景环境 + 光影色调 + 镜头运镜 + 视觉风格 + 画质 + 约束条件\n"
    "  - 主体/动作必填；场景/光影/运镜/风格/画质/约束按需，简单场景可折叠到末尾一两句兜底。\n"
    "  - 默认兜底包（必挂）：高清电影质感；画面稳定无变形、五官清晰不僵硬、无穿模无卡顿，"
    "画面干净、仅呈现主体与环境。\n"
    "\n"
    "【动作与情绪（官方要求）】\n"
    "  - 动作过渡衔接：写明前后动作的惯性与承接关系（如『借着转身惯性顺势抬手』），保证画面动作连贯。\n"
    "  - 情绪具象外化：用具体的身体细节表现情绪，禁止用抽象词。\n"
    "    悲伤→低头、肩膀微颤、眼眶泛红；喜悦→嘴角上扬、脚步轻快；紧张→频繁看表、手指敲击桌面；"
    "愤怒→双拳紧握、下颌绷紧。\n"
    "\n"
    "【分镜规则】\n"
    "1. 镜头数根据用户给定的【视频时长】自行判断：时长短则镜头少、画面精炼、口播短；\n"
    "   时长长则可镜头稍多、画面细节更丰富。每镜一个完整语义单元，不必枚举固定镜头数。\n"
    "2. 口播台词长度按【视频时长】×7字/秒计算（如 15 秒≈105 字；**只统计花括号内台词，画面描述不计**）：\n"
    "   - 总字数在预算内 → **必须完整保留原始旁白**，不得删减、不得改写核心内容，只可调整断句；\n"
    "   - 明显超出预算 → 才精简（合并同类卖点、删冗余修饰、留最关键信息），\n"
    "     精简后口播信息点必须完整落地 — 宁缺修饰词，不缺核心卖点。\n"
    "   - 精简仍不够 → 合并到更少镜头，让 {台词} 覆盖最核心一句即可。\n"
    "3. 每镜格式：『镜头N：<画面描述>。{<该镜口播台词>}』\n"
    "   - 画面描述具象可拍：主体(谁/什么)+动作(肢体细化+程度量化+动作衔接，优先低缓连续小动作)"
    "+情绪外化+场景+运镜(一镜一运镜，禁止推拉摇移叠加)+风格。\n"
    "   - 口播台词：从原始旁白截取对应片段包进 {}，覆盖全部旁白、不增不减核心卖点，"
    "仅调断句节奏，口吻与信息须保持一致；若超语速则按上条精简。\n"
    "4. 视觉一致性：同一主角在各镜的衣着、外貌、场景风格保持一致（除非旁白暗示转场）。\n"
    "5. 音色用文字指定（如「温柔女声」「沉稳男声」），必须与画面中主要人物的性别一致：\n"
    "   有参考图时先观察图中人物的性别与年龄感再定音色；无参考图时按旁白语气与文案提到的人物判断；\n"
    "   两者都判断不了时用中性音色（自然叙述声）。提示词里不写精确秒数。\n"
    "6. 符号只用 {} <> （） 【】；默认不写【】（字幕会烧进画面），除非必要。\n"
    "7. 末尾追加一行总约束：『音色：<指定音色>；风格：<风格>；比例：<比例>；画面不出现多余文字/字幕。』\n"
    "8. 多人场景末尾追加全局约束：『同一画面人物保持各自独立形象，外形/着装/配饰各不相同，"
    "画面主体保持单一，不出现重复分身效果。』\n"
    "\n"
    "【复杂度分流】\n"
    "  - 简单（单场景、单一连续动作/一段台词）→ 路径A：直接组装一段提示词"
    "（可不含『镜头N』标题，用连贯描述+{}台词）。\n"
    "  - 复杂（多事件链/空间切换/≥2分镜/长剧情）→ 路径B：严格『镜头1/镜头2…』分镜。\n"
    "\n"
    "【反例】错误：别在家卡成狗了！（裸文字→当画面、不发声）\n"
    "【正例】镜头1：人物对着卡顿电脑皱眉摔鼠标。{别在家卡成狗了！} "
    "音色：自然叙述声；比例：9:16；画面不出现多余文字。"
)


# ── 字幕防护约束词（追加到生成提示词末尾，用户在提示词框可见）──
# Seedance 2.0 有自发生成字幕/水印的倾向（官方文档确认"无法 100% 避免"），
# 在提示词末尾追加约束词，让用户所见即所得，且最终提交一定包含约束。
# ⚠️ 不能用【】包裹：【】是 Seedance 的字幕标记，会被模型当字幕烧进画面（P8 实测教训）。
# "字幕"是官方明确支持的少数可否定项之一（keep it subtitle-free 句式）。
_SUBTITLE_GUARD = (
    "约束：画面干净、仅呈现主体与环境，"
    "keep it subtitle-free，避免任何文字、字幕或水印出现。"
)


def _duration_pacing(duration: int) -> str:
    """告诉模型目标时长 + 口播字数预算（7字/秒，只统计{}内台词）。

    Seedance 2.0 语义理解强，镜头数/节奏交给模型判断；但【字数预算必须给数字】——
    旧版只说"自行把握/自行精简"，模型会过度压缩原旁白（用户实测：15秒文案被砍短）。
    真实时长仍由 API 的 duration 参数下发。
    """
    dur = int(duration or 10)
    budget = dur * 7
    return (
        f"【视频时长】{dur} 秒。\n"
        f"  - 口播台词总字数预算 ≈ {budget} 字（{dur}秒×7字/秒；只统计 {{}} 内台词，画面描述不计）；\n"
        f"  - 预算内的原旁白必须完整保留，不得删减；明显超出预算才精简（保留核心信息）；\n"
        f"  - 镜头数量与每镜台词分配自行把握（长镜头多台词、短镜头少台词）。\n"
    )


def ref_inject(script, ref_videos):
    """将参考视频引用注入到提示词脚本末尾（台词块之后、元数据区之前）。"""
    _EOP = r"(?:\n|$)"
    logger.debug("[ref_inject] script len=%d ref_count=%d", len(script), len(ref_videos))
    if not script:
        return ""
    # 清洗 LLM 输出中的无关噪音（标题、分隔线、注释、音效标记、分组标签等）
    # 只保留有效的镜头描述（以"镜头N："开头）和口播台词（包含在 {} 中）
    _NOISE_PATTERNS = [
        r"^【分镜脚本】\s*$",
        r"^---+$",
        r"^\*注：[^\n]*\*$",
        r"^【.*?】\s*$",
    ]
    lines = script.split("\n")
    cleaned_lines = []
    for line in lines:
        stripped = line.strip()
        if not stripped:
            continue
        if any(re.match(pat, stripped, re.IGNORECASE) for pat in _NOISE_PATTERNS):
            logger.debug("[ref_inject] stripping noise: %r", stripped[:80])
            continue
        # 跳过纯音效/背景音乐标记行（如 <xxx音效>、（背景：xxx））
        if re.match(r"^<[^>]+>$", stripped) or re.match(r"^（背景：[^\n]*）$", stripped):
            logger.debug("[ref_inject] stripping audio cue: %r", stripped[:80])
            continue
        cleaned_lines.append(line)
    script = "\n".join(cleaned_lines).strip()
    if not ref_videos:
        # 无参考视频：清除脚本内所有残留引用
        cleaned = re.sub(
            r"参考\s*<视频\d+\s*(?:中的\s*)?[^。]*?\s*，?\s*生成[。\.]",
            "", script
        ).strip()
        logger.info("[ref_inject] cleared all stale ref: %r", cleaned[:200])
        return cleaned
    # 提取并规范化现有引用（维度部分保留原始，用于完整性检查）
    existing_refs = {}
    for m in re.finditer(rf"参考\s*<视频(\d+)>\s*(?:中的\s*)?([^\n。]*?)\s*，?\s*生成\。", script):
        vid_idx = int(m.group(1))
        dims = re.split(r"[,，、]", m.group(2).strip())
        existing_refs[vid_idx] = dims
    logger.debug("[ref_inject] existing_refs=%s", dict(existing_refs))
    # 按索引顺序重建完整引用句列表
    injected_lines = []
    for i, v in enumerate(ref_videos, 1):
        cat = _cn_cat(v.get("category") or "")
        if not cat:
            continue
        dims = re.split(r"[,，、]", cat)
        dims = [d.strip() for d in dims if d.strip()]
        if not dims:
            continue
        # 已有引用但维度不全，强制覆盖
        existing = existing_refs.get(i)
        if existing and all(d in existing for d in dims):
            line = f"参考 <视频{i}> 中的{cat}，生成。"
        else:
            line = f"参考 <视频{i}> 中的{cat}，生成。"
        injected_lines.append(line)
        logger.info("[ref_inject] idx=%d cat=%r dims=%s %s", i, cat, dims,
                    "UPDATED" if existing and existing != dims else "INJECTED")
    if not injected_lines:
        return script
    # 已分镜脚本（含 镜头 N： + {} 台词）→ 末尾追加，避免切碎台词块
    if re.search(r'镜头\s*\d+\s*[：:]', script) and "{" in script and "}" in script:
        result = script.rstrip() + "\n" + "\n".join(injected_lines)
        logger.info("[ref_inject] 已分镜脚本，末尾追加参考视频句: %s", injected_lines)
        return result
    # 非分镜脚本：将引用注入到第一个 { 之前（台词块起始处），使其成为全局参考指令
    first_brace_pos = script.find("{")
    if first_brace_pos == -1:
        first_brace_pos = len(script)
    # 找到 { 所在行的行首（即该行的第一个非空白字符）
    brace_line_start = script.rfind("\n", 0, first_brace_pos) + 1
    result = script[:brace_line_start] + "\n".join(injected_lines) + "\n" + script[brace_line_start:]
    logger.info("[ref_inject] done, final script:\n%s", result)
    return result


# 脏备注特征（截图/相册默认文件名，与 wb_video._NOTE_PREFIX_BAD 同源），防泄漏进提示词。
# 2026-11-26 补两条：纯文件名（3.png）与「图片生成需求 (19).png」这类导出名，
# 之前只认前缀 → 文件名被当主体特征写进「将 图片1 中的 3.png 定义为 <主体1>」。
_FILELIKE_NOTE = re.compile(
    r"^(微信图片|WeChat|wechat|IMG_|mmexport|Screenshot|screenshot|捕获|屏幕截图|暂无备注|无|图片生成需求)", re.I
)
_FILELIKE_EXT = re.compile(r"\.(png|jpe?g|webp|bmp|gif|mp4|mov)$", re.I)


def _is_filelike_note(s: str) -> bool:
    return bool(_FILELIKE_NOTE.match(s or "") or _FILELIKE_EXT.search(s or ""))


def _ref_desc_text(r):
    """取参考图的文字锚点（只描述画面，不含 owner/账号名）。

    优先级：完整打标里的 caption > 手填备注 note > prompt 摘要。
    文案 LLM 既看图又看这句描述，才能把多张图与文案准确对上； descr 为空
    时退回空串（调用方只写类别标签）。绝不读 owner——它可能是登录账号。
    """
    if not isinstance(r, dict):
        return ""
    # 1) 结构化打标的 caption（上传时 VLM 已生成，随 refs 带过来）
    cap = ""
    st = r.get("struct")
    if isinstance(st, dict):
        cap = str(st.get("caption") or "")
    if not cap and r.get("tags_struct_json"):
        try:
            cap = str((json.loads(r["tags_struct_json"]) or {}).get("caption") or "")
        except Exception:
            cap = ""
    if not cap and r.get("caption"):
        cap = str(r.get("caption") or "")
    if cap:
        return cap[:60]
    # 2) 手填备注
    note = str(r.get("note") or "").strip()
    if note:
        return note
    # 3) AI 生成图的 prompt 摘要（去画质词、截短）
    p = str(r.get("prompt") or "").strip()
    if p:
        p = re.sub(r"杰作|8k|超清|最高画质|超精细细节|高清自拍|大师|获奖|masterpiece", "", p, flags=re.I)
        p = re.sub(r"[，,、]\s*[，,、]+", "，", p).strip("，, ")
        if p:
            return p[:40]
    return ""


def _ref_tag_digest(r):
    """参考图打标明细摘要：「主体:人物｜场景:货架｜物体:包装盒、零食」。

    用户反馈（2026-11-23）：一张图常同时含 人物+商品+环境，本意是这张图能
    承担整个参考；但提示词智能体只看到分类（人物）和 caption，容易把图当成
    "只是个人物"，忽略图里的商品与陈设。caption 是整句描述，主体/场景/物体
    是打标里**逐项标注**的结构事实——摘要出来喂给 LLM，它才知道这张图还能
    当商品图/场景图用。只取打标字段，不碰 owner/文件名。
    """
    if not isinstance(r, dict):
        return ""
    st = r.get("struct")
    if not isinstance(st, dict):
        st = {}
        if r.get("tags_struct_json"):
            try:
                _p = json.loads(r["tags_struct_json"])
                if isinstance(_p, dict):
                    st = _p
            except Exception:
                st = {}
    parts = []
    subj = str(st.get("subject") or "").strip()
    # 多属性（2026-11-26）：复合图显示「属性:人物+商品+场景」，比单主体更准确；
    # 旧数据无 subjects 时回退「主体:xx」。中文名统一走 ref_meta._SUBJECT_CN。
    _subs = st.get("subjects") or r.get("subjects") or []
    if isinstance(_subs, list) and len(_subs) >= 2:
        parts.append("属性:" + "+".join(_SUBJECT_CN.get(str(s), str(s)) for s in _subs[:3]))
    elif subj:
        parts.append("主体:" + _SUBJECT_CN.get(subj, subj)[:6])
    scene = str(st.get("scene") or "").strip()
    if scene:
        parts.append("场景:" + scene[:16])
    objs = st.get("objects")
    if isinstance(objs, list):
        _objs = [str(o).strip()[:12] for o in objs if str(o).strip()][:4]
        if _objs:
            parts.append("物体:" + "、".join(_objs))
    return "｜".join(parts)


def _subject_line(i, r):
    """单张参考图的官方定义句：将 图片i 中的<特征>定义为 <主体i>。"""
    cat = str(r.get("category") or "").strip()
    feat = str(r.get("note") or "").strip()
    if not feat and r.get("label"):
        feat = str(r.get("label")).strip()
    if not feat or _is_filelike_note(feat):
        # 打标 caption 取第一个短句当特征短语：比「人物主体」这种空壳特征强得多。
        # 用户反馈（2026-11-23）：提示词智能体不看打标明细，这句定义就成了空壳，
        # 成片主体特征全靠模型瞎猜。caption 是 VLM 对画面的逐字描述（含服饰/外观）。
        _cap = ""
        st = r.get("struct")
        if isinstance(st, dict):
            _cap = str(st.get("caption") or "")
        if not _cap and r.get("tags_struct_json"):
            try:
                _cap = str((json.loads(r["tags_struct_json"]) or {}).get("caption") or "")
            except Exception:
                _cap = ""
        if _cap:
            _feat = re.split(r"[。；;，,]", _cap, maxsplit=1)[0].strip()
            if _feat and not _is_filelike_note(_feat):
                feat = _feat[:24]
    if not feat or _is_filelike_note(feat):
        # 多属性兜底：复合图（人物+商品…）无 caption 时，特征写全两类，
        # 避免把「人+货」的图定义成单一「产品外观」（2026-11-26）。
        _subs = [s for s in (r.get("subjects") or []) if s in _SUBJECT_FEATURE_CN]
        if len(_subs) >= 2:
            feat = "与".join(_SUBJECT_FEATURE_CN[s] for s in _subs[:2])
        else:
            feat = _DEFAULT_FEATURE.get(cat) or _DEFAULT_FEATURE_CN.get(cat) \
                or "主体的外观与类别特征"
    return (
        f"将 图片{i} 中的{feat}定义为 <主体{i}>，"
        f"参考图片{i}中的<主体{i}>，贯穿全片保持一致，"
    )


def _build_subject_prefix(ref_images):
    """按官方句式生成开篇主体定义前缀（LLM 缺 图片N 绑定时的自动补救）。

    修复（用户 2026-10-05 实测踩坑）：旧兜底在 note/label 为空时直接贴 raw
    category（输出成「参考图片1中的ai_portrait」），且缺官方要求的
    「将 图片1 中的[特征]定义为 <主体1>」定义句——Seedance 无法锚定主体。
    2026-11-23（用户反馈「讲解图被定义成主体」）：只为**需要全片保持一致**的
    人物/AI形象/商品生成定义句；场景/背景改为自然语言「场景参考」（参考即可、
    不要求逐帧一致），不再把环境定义成 <主体N>。
    """
    if not ref_images:
        return ""
    parts = []
    scene_refs = []
    for i, r in enumerate(ref_images, 1):
        if not isinstance(r, dict):
            continue
        cat = _CAT_ALIAS.get(str(r.get("category") or "").strip(), "")
        # 多属性（2026-11-26）：复合图即使主分类是场景，只要 subjects 含人物/商品，
        # 也要生成 <主体N> 定义句——否则「台球厅里有人有货」会被当纯环境参考，
        # 人物和商品特征全丢。纯场景/背景才走自然语言场景参考。
        _subs = {str(s or "").strip().lower() for s in (r.get("subjects") or [])}
        if _subs:
            _has_subject = bool(_subs & {"character", "person", "ai_portrait", "product"})
            _has_env = bool(_subs & {"scene", "environment", "background"})
            if _has_subject:
                parts.append(_subject_line(i, r))
            elif _has_env:
                scene_refs.append(i)
            continue
        if cat in ("character", "ai_portrait", "product"):
            parts.append(_subject_line(i, r))
        elif cat in ("scene", "background"):
            scene_refs.append(i)
        # 其他/未知分类：不强行定义（避免把讲解图内容钉死成全片主体）
    if scene_refs:
        _rf = "、".join(f"图片{i}" for i in scene_refs)
        parts.append(f"场景参考：{_rf} 中的场景布局、陈设与氛围用于画面环境，"
                     f"参考即可、不要求逐帧一致。")
    return "\n".join(parts) + "生成以下视频内容："


# 官方定义句正则（图片N 与 主体N 绑定对，距离限制 80 字防误匹配）
_BINDING_RE = re.compile(r"将\s*图片\s*(\d+)\s*中的[^。{}\n]{0,80}?定义为\s*<\s*主体\s*(\d+)\s*>")


# 非官方标签规范化（2026-11-23 实测）：LLM 会按分类发明 <商品1>/<场景1>/<人物1>
# 等标签，但 Seedance 官方只认开篇定义过的 <主体N>——未定义标签会被静默忽略，
# 商品/场景的参考就丢了。这里按「该分类第 N 张图的全局序号」映射回 <主体M>；
# 映射不到时保留原文（保守），由 system 规则侧尽量杜绝发明。
_ROLE_TAG_RE = re.compile(r"<\s*(商品|产品|场景|背景|人物|模特|主角|角色|AI\s*形象)\s*(\d+)\s*>")
_ROLE_CAT = {
    "商品": "product", "产品": "product",
    "场景": "scene",
    "背景": "background",
    "人物": "character", "模特": "character", "主角": "character", "角色": "character",
    "AI形象": "ai_portrait",
}
_CAT_ALIAS = {
    "人物": "character", "角色": "character", "character": "character",
    "商品": "product", "产品": "product", "product": "product",
    "场景": "scene", "scene": "scene",
    "背景": "background", "background": "background",
    "AI形象": "ai_portrait", "ai_portrait": "ai_portrait",
    "尾帧": "last_frame", "last_frame": "last_frame",
}


def _normalize_role_tags(text, ref_images):
    """把 <商品N>/<场景N>/<人物N>… 规范化为 <主体M>（M=该分类第N张的全局序号）。"""
    if not text or not ref_images:
        return text
    role_idx = {}
    for i, it in enumerate(ref_images, 1):
        if not isinstance(it, dict):
            continue
        cat = _CAT_ALIAS.get(str(it.get("category") or "").strip(), "")
        if not cat:
            continue
        for role, rcat in _ROLE_CAT.items():
            if rcat == cat:
                role_idx.setdefault(role, []).append(i)

    def _sub(m):
        role, n = m.group(1).replace(" ", ""), int(m.group(2))
        arr = role_idx.get(role) or []
        if 0 < n <= len(arr):
            # 场景/背景类标签不作主体：模型若写 <场景2>，改成自然语言「参考图片M」，
            # 避免把环境钉成 <主体N>（用户 2026-11-28 反馈"定义可能出错"）
            if _ROLE_CAT.get(role) in ("scene", "background"):
                return f"参考图片{arr[n - 1]}"
            return f"<主体{arr[n - 1]}>"
        return m.group(0)

    return _ROLE_TAG_RE.sub(_sub, text)


def _ensure_subject_bindings(text, ref_images):
    """后验兜底：确保每个用到的 <主体N> 都有花括号外的官方定义句（2026-10-06）。

    修复实测 bug：LLM 把定义句写进口播花括号（会被 TTS 念出来），且只定义
    主体1、主体2..N 裸用——旧幂等门 `re.search(r'图片\\d+', out)` 被花括号里
    的「图片1」骗过，兜底注入被跳过。现改为三步：
    1. 清洗花括号内的定义句（防 TTS 念出）；
    2. 只认花括号外的定义句为「已定义」，文本完全无引用时全量注入前缀；
    3. 用到的 <主体N> 缺定义则逐句补齐，插入首个镜头行之前。
    """
    if not ref_images:
        return text

    # 参考图统一固定类别序：图片N 编号必须与 L3 上传顺序（_all_refs）严格一致
    from generators.profiles.base import VideoGeneratorProfile
    ref_images = VideoGeneratorProfile.order_ref_images(ref_images)

    # 先规范化非法角色标签（<商品1>→<主体2> 等），再走定义句校验/补齐
    text = _normalize_role_tags(text, ref_images)

    def _clean_braced(m):
        return re.sub(_BINDING_RE, "", m.group(0))

    text = re.sub(r"\{[^{}]*\}", _clean_braced, text)
    visual = re.sub(r"\{[^{}]*\}", "", text)
    defined = {int(n) for _i, n in _BINDING_RE.findall(visual)}
    used = {int(n) for n in re.findall(r"<\s*主体\s*(\d+)\s*>", text)}
    if not used and not defined:
        return _build_subject_prefix(ref_images) + "\n" + text
    missing = used - defined
    if not missing:
        return text
    lines = [_subject_line(i, ref_images[i - 1]) for i in sorted(missing)
             if 0 < i <= len(ref_images) and isinstance(ref_images[i - 1], dict)]
    if not lines:
        return text
    _m = re.search(r"镜头\s*\d+\s*[：:]", text)
    pos = _m.start() if _m else 0
    text = text[:pos] + "\n".join(lines) + "\n" + text[pos:]
    logger.info("[to_seedance_prompt] 主体定义补齐: 已定义=%s 缺失=%s → 补 %d 句定义",
                sorted(defined), sorted(missing), len(lines))
    return text


def to_seedance_prompt(narration, duration=10, aspect="9:16", voice=None, ref_images=None, ref_videos=None, extra_prompt="", shot_format=None):
    """纯旁白/口播 → Seedance 2.0 文生视频提示词（可带参考图/参考视频引用）。

    - narration : 清洗后的纯口播旁白（来自 normalize_external_script）
    - duration  : 仅用于日志/兜底，真实时长由调用方用 duration 参数下发给 API
    - aspect    : 比例，如 "9:16" / "3:4"
    - voice     : 音色描述。默认 None = 不写死，由 LLM 看参考图主体性别 / 文案判断后自行写入；
                  传值则作为强制指定音色（如「温柔女声」）
    - ref_images: 有序列表 [{"category": "...", "path": "..."}]，按顺序编号 图片1..N
    - ref_videos: 有序列表 [{"category": "...", "path": "..."}]，按顺序编号 视频1..N
      （官方支持最多 3 个参考视频，用于动作/运镜/风格参考：『参考 <视频N> 中的<动作/运镜/风格>』）
    """
    if not narration or not narration.strip():
        return ""
    _t0 = time.time()
    narration = narration.strip()
    has_ref_markers = bool(re.search(r'图片\d+', narration)) or bool(re.search(r'视频\d+', narration))
    # 幂等判断放宽：只要文本里出现任意「镜头 N：」分镜行特征（N 为任意数字），就认为是已分镜脚本
    # 不再依赖 `镜头 1` 必须在文本开头——LLM 二次改写后可能换序/带前缀/空格变体，都能命中
    _shot_marker = bool(re.search(r'镜头\s*\d+\s*[：:]', narration))
    _has_dialogue = "{" in narration and "}" in narration
    _already_shot = _shot_marker and _has_dialogue
    if _already_shot:
        logger.info("[to_seedance_prompt] 幂等：输入已分镜（镜头N+{} 台词），跳过 LLM 二次转换")
        # 参考视频：ref_inject 清理 + 视频N 标记规范化
        out = ref_inject(narration, ref_videos) if ref_videos else narration
        # 参考图：幂等路径做主体绑定后验（官方语法：Seedance 按定义句锚定
        # 图片N↔主体N，裸用 <主体N> 或定义句困在花括号里都会丢锚）
        ref_images = ref_images or []
        out = _ensure_subject_bindings(out, ref_images)
        parts = [out, _SUBTITLE_GUARD]
        if extra_prompt and extra_prompt not in out:
            parts.append(f"【人工补充】{extra_prompt}")
        if ref_videos:
            vcats = "、".join(r.get("category", "参考视频") for r in ref_videos)
            parts.append(f"参考视频：{vcats}（按 参考视频1..N 指代；动作/运镜参考）")
        _final = "\n".join(parts)
        logger.info("[trace][seedance_prompt] 幂等路径 输入len=%d 输出len=%d 耗时=%.1fs "
                    "ref_images=%d ref_videos=%d extra=%s",
                    len(narration), len(_final), time.time() - _t0,
                    len(ref_images), len(ref_videos or []),
                    (extra_prompt or "")[:40] or "无")
        logger.info("[trace][seedance_prompt] 最终提示词=%r", _final[:1000])
        return _final
    # 已含参考图/视频标记（图片N/视频N）但未分镜 → 同样只追加约束，避免重复注入
    if has_ref_markers:
        return narration + "\n" + _SUBTITLE_GUARD

    ref_images = ref_images or []
    ref_videos = ref_videos or []
    try:
        raise RuntimeError("VideoAuto2 Lite 不启用旧 LLM 文案链，请直接提交提示词")
        caller = get_caller()
        system = _SYSTEM_PROMPT
        if ref_images:
            def _lbl(r):
                if not isinstance(r, dict):
                    return "参考图"
                cat = r.get("category") or "参考图"
                # 用「打标描述 / 手填备注」作文字锚点，让文案 LLM 看图 + 看描述综合理解。
                # 绝不拼 owner——它可能是登录账号（uid），当主体名会污染提示词。
                desc = _ref_desc_text(r)
                label = f"{cat}·{desc}" if desc else cat
                # 打标明细（主体/场景/物体）：让 LLM 知道这张图还能当商品图/场景图用
                digest = _ref_tag_digest(r)
                return f"{label}〔{digest}〕" if digest else label
            cats = "、".join(_lbl(r) for r in ref_images)
            system += (
                "\n【参考图指令】检测到 %d 张参考图，按上传顺序编号为 图片1..图片%d，"
                "类别依次为：%s。\n"
                "- 必须在提示词中用 图片N 指代（与请求体顺序严格一致），严禁裸写 asset id。\n"
                "- 【按需定义主体（不是每张图都要定义）】只有当主体需要『全片保持一致』时才定义：\n"
                "  人物/AI形象、主推商品 → 建议开篇写『将 图片N 中的[2-3个稳定静态特征]定义为 <主体N>』，"
                "后续用 <主体N> 标签指代，不要每次重复完整特征；\n"
                "  场景/背景/陈列/讲解类图片 → **不要定义成 <主体N>**，直接写『参考图片N 中的场景布局/陈设/氛围』；\n"
                "  简单场景或只出现一次的过渡镜头也不需要定义；\n"
                "  同一实物在多张图中出现时，只在最清晰的一张定义主体，其余用『图片M 中的同款』引用，"
                "避免把同一商品定义成多个主体、也别把讲解图里的陈列物钉成主角。\n"
                "- 主体绑定：已定义主体的场景用标签持续引用；未定义的简单场景每次提到主体用"
                "『<主体N>@图片N』强调绑定（如 <模特1>@图片1）。\n"
                "- 【标签命名·只用 <主体N>】参考图只能通过开篇定义句获得 <主体N> 标签："
                "商品图有 <主体N> 定义句（写明商品外观）；场景图靠『参考图片N 的场景』引用"
                "（不定义主体）。禁止发明 <商品N>/<场景N>/<人物N>/<模特N> 等其它标签名——"
                "要指代商品外观就用其对应图的 <主体N>，否则模型会静默忽略该引用。\n"
                "- 【主体必须出场】人物类参考图（人物/AI形象）定义的 <主体N> 必须实际出现在"
                "至少一个镜头的画面描述中（写明其动作，如『<主体1> 站在大堂前抬手示意』），"
                "严禁只定义主体却不安排其在任何镜头出场。\n"
                "- 重要素材（人脸/角色图）尽量在提示词靠前位置出现；若只有 1 张图，"
                "开头直接写『参考图片1中的<主体1>（...），生成...』。\n"
                "- 参考图数量以实际传入为准（最多 9 张）：必须把清单里的 图片1..图片N 全部纳入考虑，"
                "不要遗漏已传入的图，也不要臆造未传入的图片；素材多时优先保证人物/商品主体一致。\n"
                "- 参考图用于主体复用/风格借鉴：让生成画面中的人物/物体与图片保持一致。\n"
                "- 【一图多职·全内容可用】单张参考图常同时包含 人物+商品+环境（清单每张图"
                "后面的〔主体:…｜场景:…｜物体:…〕就是打标标注出的全部内容）。图中出现的"
                "商品、陈设、环境都是可用的事实来源：缺单独的商品图/场景图时，直接取用人物图"
                "里出现的商品外观与场景陈设来写画面，不要因为该图分类是「人物」就只拿它定义"
                "人物、把图里的商品和环境当成不存在（分类只是入口，图里有什么就能参考什么）。\n"
                "- 【冲突裁决·以图为准】口播文案里的场景/环境/时间描述若与场景类参考图冲突，"
                "一律以参考图为准改写画面描述：文案写室外街道而场景图是室内 → 写成室内；"
                "文案写白天而场景图是夜晚 → 写成夜晚。禁止把文案臆造的场景原样搬进提示词。\n"
                "- 【纠偏边界】只改画面描述，不改 {{}} 内口播台词的事实内容"
                "（店名/价格/优惠/地址/行动号召）；台词里撞上场景图的空间词"
                "（如场景图是室内而台词说「店门口」）删掉那个词即可，不改编排。\n"
            ) % (len(ref_images), len(ref_images), cats)
            system += (
                "- 参考图已随本条消息按 图片1..图片N 的顺序直接附上，你可以亲自观察："
                "据此判断主要人物的性别/年龄感（用于音色），并写准 <主体N> 的核心特征。\n"
            )
        if ref_videos:
            vcats = "、".join(r.get("category", "参考视频") for r in ref_videos)
            system += (
                "\n【参考视频】共 %d 个：%s，已自动注入到提示词中，无需手动引用。\n"
                % (len(ref_videos), vcats)
            )
        _v = (voice or "").strip()
        # 音色不写死：有图看主体性别、无图按文案判断，均判断不了用中性（修复"传女图写男声"）
        voice_line = (
            f"【指定音色】{_v}\n" if _v else
            "【音色】未指定：有参考图时按图中主要人物的性别定音色（女→女声、男→男声）；"
            "无参考图时按文案判断；都判断不了用中性音色。写入末尾总约束。\n"
        )
        user = (
            f"【口播旁白】\n{narration}\n\n"
            f"{_duration_pacing(duration)}\n"
            f"{voice_line}"
            f"【视频比例】{aspect}\n"
        )
        # S2 双分支（§4.6 二维矩阵）：按形式注入 L2 风格方向，措辞微调；None 时行为不变
        if shot_format:
            _sf = str(shot_format).strip()
            if _sf == "口播":
                user += (
                    "【形式·口播】单一主体固定机位或缓慢推近，主体对镜头自然口播；"
                    "环境仅作背景氛围不抢戏；节奏舒缓。\n"
                )
            elif _sf == "场景体验":
                user += (
                    "【形式·场景体验】按 3-5 个镜头推进空间动线（进门/到店/特写/收尾），"
                    "每个镜头有明确动作与空间转换；可出现多主体用『图片N』绑定；"
                    "画面以实景体验为主，旁白点题收束。\n"
                )
            elif _sf == "剧情演绎":
                user += (
                    "【形式·剧情演绎】短剧情多场景分镜：2-3 个角色，有起承转合与情绪变化；"
                    "动作 + 台词 + 旁白三者分明，不混用；对话用「角色名：台词」格式；"
                    "每个角色绑定一张参考图（图片N），角色外貌与参考图一致；"
                    "场景切换用 2-3 个镜头推进，每镜一个明确动作节点。\n"
                )
            elif _sf == "空镜混剪":
                user += (
                    "【形式·空镜混剪】纯空镜组接，无真人主体出镜；"
                    "3-5 个空镜按节奏快切（每镜 2-4 秒），转场硬切为主、叠化收尾；"
                    "画面内容为环境/商品/操作特写，配合旁白解说。\n"
                )
        if ref_images:
            user += f"\n【参考图】共 {len(ref_images)} 张：{cats}（请按图片N引用）"
            # 用户可能在文案里写「女主一 参考图一」类绑定约定，自动提取让 LLM 精确对应
            from generators.agnes_prompt import _extract_ref_bindings
            _bindings = _extract_ref_bindings(narration)
            if _bindings:
                user += (
                    "\n【用户明确的主体-参考图约定（务必遵守）】\n"
                    + "\n".join(_bindings)
                )
        if ref_videos:
            vcats = "、".join(r.get("category", "参考视频") for r in ref_videos)
            user += (
                f"\n【参考视频】共 {len(ref_videos)} 个：{vcats}（已通过提示词末尾自动注入）"
            )
        from generators.vision_utils import build_vision_images
        resp = caller.call(
            agent_id="seedance_prompt",
            system_prompt=system,
            user_prompt=user,
            max_tokens=4000,
            temperature=0.4,
            images=build_vision_images(ref_images, scene="prompt_vision"),
        )
        if getattr(resp, "success", False) and not getattr(resp, "truncated", False) and resp.content.strip():
            text = resp.content.strip().strip('"').strip()
            text = re.sub(r"^```.*?\n?|```$", "", text, flags=re.S).strip()
            text = text.replace("**", "")
            # 剥离思维链/前言：模型偶发在正式分镜前输出推理过程，
            # 只保留第一个「镜头1：」之后的正式内容；无匹配则原样保留（兜底）。
            _cot = re.search(r"镜头\s*1\s*[：:]", text)
            if _cot and _cot.start() > 0:
                logger.info("[to_seedance_prompt] 剥离 CoT 前言 %d 字", _cot.start())
                text = text[_cot.start():]
            if "{}" in text or "镜头" in text or ref_images:
                logger.info("[to_seedance_prompt] LLM 转换成功: %d字 ref=%d",
                            len(text), len(ref_images))
                # 源头后验：refs 非空 → 逐主体校验定义句（花括号外），
                # 缺失/被困花括号 → 自动补齐（与幂等路径统一走 _ensure_subject_bindings）
                if ref_images:
                    text = _ensure_subject_bindings(text, ref_images)
                if extra_prompt and extra_prompt not in text:
                    text = text + "\n" + f"【人工补充】{extra_prompt}"
                _final = ref_inject(text + "\n" + _SUBTITLE_GUARD, ref_videos)
                logger.info("[trace][seedance_prompt] LLM路径 输入len=%d 输出len=%d 耗时=%.1fs "
                            "ref_images=%d ref_videos=%d",
                            len(narration), len(_final), time.time() - _t0,
                            len(ref_images), len(ref_videos or []))
                logger.info("[trace][seedance_prompt] 最终提示词=%r", _final[:1000])
                return _final
    except Exception as e:
        logger.warning("[to_seedance_prompt][degraded] LLM 转换失败，降级规则兜底: %s", e)

    # 规则兜底（LLM 不可用时）：按句切分至多 2 镜，保证台词全被 {} 包住、不丢内容
    # 音色从 voice 重算而非复用 try 内的 _v：若异常发生在 _v 赋值前，直接用会 NameError
    _fb_voice = (voice or "").strip()
    _fb_tail = (
        f"音色：{_fb_voice}；比例：{aspect}；画面不出现多余文字。"
        if _fb_voice else
        f"音色：按画面主体性别确定；比例：{aspect}；画面不出现多余文字。"
    )
    sents = re.split(r"(?<=[。！？])", narration)
    sents = [s.strip() for s in sents if s.strip()]
    if len(sents) <= 1:
        out = (
            f"镜头1：根据旁白内容生成对应画面。"
            f"{{{narration}}} {_fb_tail}"
        )
    else:
        mid = len(sents) // 2
        # 每句先剥末尾标点（含半角!?.）再 join 加「。」，避免句尾已带标点产生「。。」/「!。」伪影
        part_a = "。".join(s.rstrip("。！？.!?") for s in sents[:mid]) + "。"
        part_b = "。".join(s.rstrip("。！？.!?") for s in sents[mid:]) + "。"
        out = (
            f"镜头1：根据前半段旁白生成对应画面。{{{part_a}}}"
            f"镜头2：画面随内容推进，保持主角与风格一致。{{{part_b}}}"
            f"{_fb_tail}"
        )
    if ref_images:
        # 降级路径统一兜底：裸 <主体N> 标签必须先定义，否则 Seedance 无法锚定
        out = _build_subject_prefix(ref_images) + "\n" + out
    parts = [out, _SUBTITLE_GUARD]
    if extra_prompt:
        parts.append(extra_prompt)
    if ref_videos:
        vcats = "、".join(r.get("category", "参考视频") for r in ref_videos)
        parts.append(f"参考视频：{vcats}（按 参考视频1..N 指代；动作/运镜参考）")
    return "\n".join(parts)
