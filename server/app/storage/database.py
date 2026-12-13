# -*- coding: utf-8 -*-
"""SQLite 存储：只保存参考图元数据和视频任务，不引入旧工作台业务表。"""
from __future__ import annotations

import json
import sqlite3
import time
import uuid
from pathlib import Path
from typing import Any, Optional

from paths import DB_PATH


def _now() -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S")


def get_db() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    return conn


def init_db() -> None:
    with get_db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS reference_images (
                id TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                path TEXT NOT NULL,
                content_type TEXT NOT NULL,
                size INTEGER NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS reference_videos (
                id TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                path TEXT NOT NULL,
                content_type TEXT NOT NULL,
                size INTEGER NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS reference_audios (
                id TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                path TEXT NOT NULL,
                content_type TEXT NOT NULL,
                size INTEGER NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS video_tasks (
                id TEXT PRIMARY KEY,
                status TEXT NOT NULL DEFAULT 'queued',
                model TEXT NOT NULL,
                prompt TEXT NOT NULL,
                duration INTEGER NOT NULL,
                aspect_ratio TEXT NOT NULL,
                resolution TEXT NOT NULL,
                reference_ids TEXT NOT NULL DEFAULT '[]',
                reference_video_ids TEXT NOT NULL DEFAULT '[]',
                reference_audio_ids TEXT NOT NULL DEFAULT '[]',
                provider_task_id TEXT,
                output_path TEXT,
                video_url TEXT,
                error TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_video_tasks_status ON video_tasks(status);
            CREATE INDEX IF NOT EXISTS idx_video_tasks_created ON video_tasks(created_at);
            """
        )
        # 兼容已有 Lite 数据库，无损补列。
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(video_tasks)")}
        additions = {
            "reference_video_ids": "TEXT NOT NULL DEFAULT '[]'",
            "reference_audio_ids": "TEXT NOT NULL DEFAULT '[]'",
            "usage_json": "TEXT",
            "total_tokens": "INTEGER NOT NULL DEFAULT 0",
            "total_seconds": "REAL NOT NULL DEFAULT 0",
            "cost_estimate": "REAL",
            "attempts": "INTEGER NOT NULL DEFAULT 0",
            "started_at": "TEXT",
            "finished_at": "TEXT",
            "provider_base_url": "TEXT",
            "provider_name": "TEXT",
            "video_url": "TEXT",
        }
        for name, column_type in additions.items():
            if name not in columns:
                conn.execute(
                    f"ALTER TABLE video_tasks ADD COLUMN {name} {column_type}"
                )


def create_reference(
    filename: str,
    path: str,
    content_type: str,
    size: int,
    reference_id: str | None = None,
) -> str:
    reference_id = reference_id or f"ref_{uuid.uuid4().hex}"
    with get_db() as conn:
        conn.execute(
            "INSERT INTO reference_images(id, filename, path, content_type, size, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (reference_id, filename, path, content_type, size, _now()),
        )
    return reference_id


def get_reference(reference_id: str) -> Optional[dict]:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM reference_images WHERE id = ?", (reference_id,)).fetchone()
    return dict(row) if row else None


def _create_media(
    table: str,
    prefix: str,
    filename: str,
    path: str,
    content_type: str,
    size: int,
    media_id: str | None = None,
) -> str:
    media_id = media_id or f"{prefix}_{uuid.uuid4().hex}"
    with get_db() as conn:
        conn.execute(
            f"INSERT INTO {table}(id, filename, path, content_type, size, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (media_id, filename, path, content_type, size, _now()),
        )
    return media_id


def _get_media(table: str, media_id: str) -> Optional[dict]:
    with get_db() as conn:
        row = conn.execute(f"SELECT * FROM {table} WHERE id = ?", (media_id,)).fetchone()
    return dict(row) if row else None


def create_video_reference(
    filename: str, path: str, content_type: str, size: int, media_id: str | None = None
) -> str:
    return _create_media("reference_videos", "refv", filename, path, content_type, size, media_id)


def get_video_reference(media_id: str) -> Optional[dict]:
    return _get_media("reference_videos", media_id)


def create_audio_reference(
    filename: str, path: str, content_type: str, size: int, media_id: str | None = None
) -> str:
    return _create_media("reference_audios", "refa", filename, path, content_type, size, media_id)


def get_audio_reference(media_id: str) -> Optional[dict]:
    return _get_media("reference_audios", media_id)


def create_task(
    *,
    model: str,
    prompt: str,
    duration: int,
    aspect_ratio: str,
    resolution: str,
    reference_ids: list[str],
    reference_video_ids: list[str] | None = None,
    reference_audio_ids: list[str] | None = None,
    provider_base_url: str | None = None,
    provider_name: str | None = None,
) -> str:
    task_id = f"vt_{uuid.uuid4().hex}"
    now = _now()
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO video_tasks(
                id, status, model, prompt, duration, aspect_ratio, resolution,
                reference_ids, reference_video_ids, reference_audio_ids,
                provider_base_url, provider_name, created_at, updated_at
            ) VALUES (?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                task_id,
                model,
                prompt,
                duration,
                aspect_ratio,
                resolution,
                json.dumps(reference_ids, ensure_ascii=False),
                json.dumps(reference_video_ids or [], ensure_ascii=False),
                json.dumps(reference_audio_ids or [], ensure_ascii=False),
                provider_base_url or None,
                provider_name or None,
                now,
                now,
            ),
        )
    return task_id


def _parse_task(row: sqlite3.Row) -> dict:
    task = dict(row)
    for key in ("reference_ids", "reference_video_ids", "reference_audio_ids"):
        task[key] = json.loads(task.get(key) or "[]")
    try:
        task["usage"] = json.loads(task.get("usage_json") or "{}")
    except ValueError:
        task["usage"] = {}
    return task


def get_task(task_id: str) -> Optional[dict]:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM video_tasks WHERE id = ?", (task_id,)).fetchone()
    return _parse_task(row) if row else None


def list_tasks(limit: int = 100) -> list[dict]:
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM video_tasks ORDER BY created_at DESC LIMIT ?", (limit,)).fetchall()
    return [_parse_task(row) for row in rows]


def update_task(task_id: str, **fields: Any) -> None:
    if not fields:
        return
    allowed = {
        "status",
        "provider_task_id",
        "output_path",
        "video_url",
        "error",
        "usage_json",
        "total_tokens",
        "total_seconds",
        "cost_estimate",
        "started_at",
        "finished_at",
    }
    fields = {key: value for key, value in fields.items() if key in allowed}
    if not fields:
        return
    fields["updated_at"] = _now()
    assignments = ", ".join(f"{key} = ?" for key in fields)
    values = list(fields.values()) + [task_id]
    with get_db() as conn:
        conn.execute(f"UPDATE video_tasks SET {assignments} WHERE id = ?", values)


def claim_next_task() -> Optional[dict]:
    """单 Worker 原子认领下一条 queued 任务。"""
    with get_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT * FROM video_tasks WHERE status = 'queued' ORDER BY created_at LIMIT 1"
        ).fetchone()
        if not row:
            return None
        now = _now()
        conn.execute(
            "UPDATE video_tasks SET status = 'running', started_at = ?, "
            "attempts = attempts + 1, updated_at = ? WHERE id = ?",
            (now, now, row["id"]),
        )
        return _parse_task(row)


def recover_stale_tasks() -> int:
    """服务重启后，把遗留 running 任务标记失败，避免永久卡住。"""
    now = _now()
    message = "服务重启导致任务中断；如上游已提交，请先核对上游状态再决定是否重试"
    with get_db() as conn:
        cursor = conn.execute(
            "UPDATE video_tasks SET status = 'failed', error = ?, finished_at = ?, "
            "updated_at = ? WHERE status = 'running'",
            (message, now, now),
        )
        return cursor.rowcount


def requeue_failed_task(task_id: str) -> bool:
    """原子重试：仅失败且未提交过上游的任务可重新排队（内容不变）。"""
    with get_db() as conn:
        cursor = conn.execute(
            "UPDATE video_tasks SET status = 'queued', error = NULL, output_path = NULL, "
            "video_url = NULL, usage_json = NULL, total_tokens = 0, total_seconds = 0, "
            "cost_estimate = NULL, started_at = NULL, finished_at = NULL, updated_at = ? "
            "WHERE id = ? AND status = 'failed' AND provider_task_id IS NULL",
            (_now(), task_id),
        )
        return cursor.rowcount > 0


def reuse_failed_task(
    task_id: str,
    *,
    model: str,
    prompt: str,
    duration: int,
    aspect_ratio: str,
    resolution: str,
    reference_ids: list[str],
    reference_video_ids: list[str],
    reference_audio_ids: list[str],
) -> bool:
    """复用失败任务：用新内容覆盖原任务后重新排队。

    只改字段不动 created_at，所以任务编号（按创建时间排）保持不变；
    仅失败且未提交过上游的任务可复用，避免重复扣费。
    """
    with get_db() as conn:
        cursor = conn.execute(
            "UPDATE video_tasks SET model = ?, prompt = ?, duration = ?, aspect_ratio = ?, "
            "resolution = ?, reference_ids = ?, reference_video_ids = ?, reference_audio_ids = ?, "
            "status = 'queued', error = NULL, output_path = NULL, video_url = NULL, "
            "usage_json = NULL, total_tokens = 0, total_seconds = 0, cost_estimate = NULL, "
            "attempts = 0, provider_task_id = NULL, started_at = NULL, finished_at = NULL, "
            "updated_at = ? "
            "WHERE id = ? AND status = 'failed' AND provider_task_id IS NULL",
            (
                model,
                prompt,
                duration,
                aspect_ratio,
                resolution,
                json.dumps(reference_ids, ensure_ascii=False),
                json.dumps(reference_video_ids or [], ensure_ascii=False),
                json.dumps(reference_audio_ids or [], ensure_ascii=False),
                _now(),
                task_id,
            ),
        )
        return cursor.rowcount > 0
