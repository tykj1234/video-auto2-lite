# -*- coding: utf-8 -*-
"""视频输出值对象，Lite 版只保留本地保存能力。"""
from __future__ import annotations

from pathlib import Path
from typing import Literal, Optional, Union


class VideoOutput:
    fmt: Literal["url", "bytes"]
    ext: str = "mp4"
    data: Union[str, bytes]
    usage: Optional[dict] = None

    def __init__(
        self,
        fmt: Literal["url", "bytes"],
        ext: str,
        data: Union[str, bytes],
        usage: Optional[dict] = None,
    ):
        self.fmt = fmt
        self.ext = ext
        self.data = data
        self.usage = usage or None

    def save_bytes(self, path: str) -> None:
        Path(path).write_bytes(self.data)

    def save_url(self, path: str) -> None:
        import httpx

        with httpx.Client(timeout=900, follow_redirects=True) as client:
            response = client.get(str(self.data))
            response.raise_for_status()
            Path(path).write_bytes(response.content)

    def save(self, path: str) -> None:
        getattr(self, f"save_{self.fmt}")(path)
