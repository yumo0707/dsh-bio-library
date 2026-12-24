"""Filesystem layout for a BioLit data directory."""

from __future__ import annotations

import re
from pathlib import Path

from .taxonomy import Category

_ILLEGAL = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def safe_component(name: str) -> str:
    """Make a taxonomy name safe to use as a single directory component."""
    cleaned = _ILLEGAL.sub("_", name).strip().rstrip(". ")
    return cleaned or "_"


class DataLayout:
    """All paths are derived from one configurable data root.

    The root is deliberately separate from the code directory, so the same
    project can run locally (``./data``) or on a server (``/data`` volume).
    """

    def __init__(self, root: str | Path):
        self.root = Path(root).expanduser().resolve()
        self.inbox = self.root / "00_inbox"
        self.library = self.root / "10_library"
        self.collections = self.root / "20_collections"
        self.exports = self.root / "30_exports"
        self.archive = self.root / "90_archive"
        self.data = self.root / "_data"
        self.db = self.data / "library.db"

    def ensure_base_dirs(self) -> None:
        for d in (
            self.inbox,
            self.library,
            self.collections,
            self.exports,
            self.archive,
            self.data,
        ):
            d.mkdir(parents=True, exist_ok=True)

    def category_relpath(self, category: Category) -> Path:
        parts = [f"{code}_{safe_component(name)}" for code, name in zip(category.path_codes, category.path_names)]
        return Path("10_library").joinpath(*parts)

    def category_dir(self, category: Category) -> Path:
        return self.root / self.category_relpath(category)

    def pdf_path(self, category: Category, uid: str) -> Path:
        return self.category_dir(category) / f"{uid}.pdf"

    @staticmethod
    def note_path(pdf_path: Path, uid: str, status: str = "library") -> Path:
        """Notes live beside their PDF as ``<uid>.md``."""
        if status == "inbox":
            return pdf_path.parent / f"{uid}.md"
        return pdf_path.with_suffix(".md")

    def relpath(self, path: Path) -> str:
        """Store paths relative to the data root, POSIX-style, for portability."""
        return path.resolve().relative_to(self.root.resolve()).as_posix()

    def resolve_rel(self, rel: str) -> Path:
        candidate = (self.root / Path(rel)).resolve()
        try:
            candidate.relative_to(self.root.resolve())
        except ValueError as exc:
            raise ValueError(f"路径越出数据目录：{rel}") from exc
        return candidate
