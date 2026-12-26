"""Core library operations shared by the CLI and the MCP server."""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

from .constants import (
    DEFAULT_TAG_TYPE,
    IMPORTANCE,
    PAPER_TYPES,
    READ_STATUS,
    TAG_TYPES,
)
from .db import connect, init_schema
from .extract import extract_page_range, extract_pdf, normalize_doi
from .paths import DataLayout
from .taxonomy import Category, Taxonomy, TaxonomyError

_UNSET = object()
_TYPED_TAG_RE = re.compile(r"^([A-Za-z_]+)\s*[:：]\s*(.+)$")


def utcnow() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for block in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _clean_tag(value: str) -> str:
    value = re.sub(r"\s+", " ", value).strip()
    if not value:
        raise ValueError("标签内容不能为空。")
    if len(value) > 80:
        raise ValueError("标签过长（上限 80 字符）。")
    return value


def parse_tag_spec(spec: str) -> tuple[str, str]:
    """Parse ``type:value`` (default type: keyword).

    Examples: ``method:冷冻电镜``, ``disease:白血病``, ``铁死亡``.
    """
    spec = spec.strip()
    if not spec:
        raise ValueError("标签内容不能为空。")
    if re.match(r"^[A-Za-z_]+\s*[:：]\s*$", spec):
        raise ValueError("标签类型后缺少内容，例如应写成 method:冷冻电镜。")
    typed = _TYPED_TAG_RE.match(spec)
    if typed:
        tag_type = typed.group(1).lower()
        value = typed.group(2)
        if tag_type in TAG_TYPES:
            return tag_type, _clean_tag(value)
        # ASCII prefix that is not a known type is almost certainly a typo.
        if tag_type.isascii():
            raise ValueError(f"未知标签类型 {tag_type!r}；可用类型：{', '.join(TAG_TYPES)}")
    return DEFAULT_TAG_TYPE, _clean_tag(spec)


def format_tag(tag_type: str, tag: str) -> str:
    return f"{tag_type}:{tag}"


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _clamp_int(value: int, low: int, high: int, name: str) -> int:
    try:
        value = int(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{name} 必须是整数。") from exc
    return max(low, min(high, value))


def _validate_year(year: int | None) -> int | None:
    if year is None:
        return None
    try:
        year = int(year)
    except (TypeError, ValueError) as exc:
        raise ValueError("year 必须是整数年份，例如 2024。") from exc
    if not 1800 <= year <= 2100:
        raise ValueError("year 应在 1800–2100 之间。")
    return year


def _fts_terms(query: str) -> list[str]:
    """Turn free text into safe FTS5 terms.

    Words become prefix-matched quoted tokens; "quoted phrases" stay phrases.
    Everything is quoted so user text can never inject FTS operators.
    """
    terms: list[str] = []
    for match in re.finditer(r'"([^"]+)"|([^\s"]+)', query or ""):
        phrase, word = match.group(1), match.group(2)
        if phrase:
            tokens = re.findall(r"\w+", phrase, flags=re.UNICODE)
            if tokens:
                terms.append('"' + " ".join(tokens) + '"')
        else:
            for token in re.findall(r"\w+", word, flags=re.UNICODE):
                terms.append(f'"{token}"*')
    seen: set[str] = set()
    unique: list[str] = []
    for term in terms:
        key = term.lower()
        if key not in seen:
            seen.add(key)
            unique.append(term)
    return unique


def _fts_expression(terms: list[str], mode: str) -> str:
    return (" OR " if mode == "any" else " AND ").join(terms)


class BioLit:
    """Facade for the personal paper library."""

    def __init__(self, data_dir: str | Path, taxonomy_path: str | Path):
        self.layout = DataLayout(data_dir)
        self.taxonomy_path = Path(taxonomy_path).expanduser().resolve()
        self._taxonomy: Taxonomy | None = None
        self._taxonomy_mtime: int | None = None

    # ------------------------------------------------------------------ setup
    def tax(self) -> Taxonomy:
        """Return the taxonomy, hot-reloading if taxonomy.yaml changed."""
        try:
            mtime = self.taxonomy_path.stat().st_mtime_ns
        except FileNotFoundError as exc:
            raise TaxonomyError(f"找不到分类树文件：{self.taxonomy_path}") from exc
        if self._taxonomy is None or mtime != self._taxonomy_mtime:
            self._taxonomy = Taxonomy.load(self.taxonomy_path)
            self._taxonomy_mtime = mtime
        return self._taxonomy

    def init(self, materialize: bool = True) -> dict[str, Any]:
        self.layout.ensure_base_dirs()
        conn = connect(self.layout.db)
        try:
            init_schema(conn)
        finally:
            conn.close()
        tax = self.tax()
        folder_count = 0
        if materialize:
            for cat in tax.iter_nodes():
                self.layout.category_dir(cat).mkdir(parents=True, exist_ok=True)
                folder_count += 1
        return {
            "data_dir": str(self.layout.root),
            "database": str(self.layout.db),
            "taxonomy": str(self.taxonomy_path),
            "domains": len(tax.roots),
            "categories_total": len(tax.nodes),
            "leaf_categories": len(tax.leaves()),
            "folders_materialized": folder_count,
        }

    def ensure_ready(self) -> None:
        self.layout.ensure_base_dirs()
        conn = connect(self.layout.db)
        try:
            init_schema(conn)
        finally:
            conn.close()

    def reindex(self, uid: str | None = None) -> dict[str, Any]:
        """Rebuild the FTS entries (needed after editing a note file by hand)."""
        self.ensure_ready()
        conn = connect(self.layout.db)
        try:
            conn.execute("BEGIN IMMEDIATE")
            if uid:
                row = self._find_row(conn, uid)
                ids = [int(row["paper_id"])]
            else:
                ids = [int(r["paper_id"]) for r in conn.execute("SELECT paper_id FROM papers").fetchall()]
            for pid in ids:
                self._reindex(conn, pid)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        return {"action": "reindexed", "papers_reindexed": len(ids)}

    # ------------------------------------------------------------- utilities
    def _notes_path(self, row: sqlite3.Row) -> Path:
        pdf = self.layout.resolve_rel(row["file_path"])
        if row["status"] == "inbox":
            return self.layout.inbox / f"{row['uid']}.md"
        return pdf.with_suffix(".md")

    def _reindex(self, conn: sqlite3.Connection, paper_id: int) -> None:
        row = conn.execute("SELECT * FROM papers WHERE paper_id = ?", (paper_id,)).fetchone()
        if row is None:
            return
        tag_rows = conn.execute(
            "SELECT tag_type, tag FROM paper_tags WHERE paper_id = ? ORDER BY tag_type, tag",
            (paper_id,),
        ).fetchall()
        tags_text = " ".join(format_tag(r["tag_type"], r["tag"]) for r in tag_rows)
        pages = [
            r["text"]
            for r in conn.execute(
                "SELECT text FROM paper_pages WHERE paper_id = ? ORDER BY page_no", (paper_id,)
            ).fetchall()
        ]
        notes_text = ""
        note_path = self._notes_path(row)
        if note_path.exists():
            try:
                notes_text = note_path.read_text(encoding="utf-8", errors="replace")
            except OSError:
                notes_text = ""
        conn.execute("DELETE FROM papers_fts WHERE rowid = ?", (paper_id,))
        conn.execute(
            "INSERT INTO papers_fts(rowid, title, abstract, authors, venue, tags, notes, fulltext) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                paper_id,
                row["title"],
                row["abstract"],
                row["authors"],
                row["venue"],
                tags_text,
                notes_text,
                "\n\n".join(pages),
            ),
        )

    @staticmethod
    def _replace_pages(conn: sqlite3.Connection, paper_id: int, pages: Iterable[str]) -> None:
        conn.execute("DELETE FROM paper_pages WHERE paper_id = ?", (paper_id,))
        conn.executemany(
            "INSERT INTO paper_pages(paper_id, page_no, text) VALUES (?, ?, ?)",
            ((paper_id, i, text) for i, text in enumerate(pages, start=1)),
        )

    def _next_paper_id(self, conn: sqlite3.Connection) -> int:
        row = conn.execute("SELECT COALESCE(MAX(paper_id), 0) + 1 AS n FROM papers").fetchone()
        return int(row["n"])

    def _find_row(self, conn: sqlite3.Connection, identifier: str) -> sqlite3.Row:
        ident = (identifier or "").strip()
        if not ident:
            raise ValueError("需要 paper_uid（如 BL-000001）或 DOI。")
        lower = ident.lower()
        if lower.startswith("10.") or "doi.org/" in lower:
            row = conn.execute(
                "SELECT * FROM papers WHERE doi = ? COLLATE NOCASE", (normalize_doi(ident),)
            ).fetchone()
        else:
            row = conn.execute("SELECT * FROM papers WHERE uid = ? COLLATE NOCASE", (ident,)).fetchone()
        if row is None:
            raise ValueError(f"找不到论文：{identifier!r}")
        return row

    @staticmethod
    def _tags_for(conn: sqlite3.Connection, paper_ids: Iterable[int]) -> dict[int, dict[str, list[str]]]:
        ids = list(dict.fromkeys(int(i) for i in paper_ids))
        result: dict[int, dict[str, list[str]]] = {i: {} for i in ids}
        if not ids:
            return result
        placeholders = ",".join("?" for _ in ids)
        rows = conn.execute(
            f"SELECT paper_id, tag_type, tag FROM paper_tags WHERE paper_id IN ({placeholders}) "
            "ORDER BY tag_type, tag",
            ids,
        ).fetchall()
        for r in rows:
            result[r["paper_id"]].setdefault(r["tag_type"], []).append(r["tag"])
        return result

    def _public(
        self,
        row: sqlite3.Row,
        tags: dict[str, list[str]],
        tax: Taxonomy,
        *,
        include_abstract: bool = False,
    ) -> dict[str, Any]:
        category = tax.nodes.get(row["primary_category"]) if row["primary_category"] else None
        pdf_path = self.layout.resolve_rel(row["file_path"])
        note_path = self._notes_path(row)
        data: dict[str, Any] = {
            "paper_uid": row["uid"],
            "title": row["title"] or "(untitled)",
            "authors": [a.strip() for a in row["authors"].split(";") if a.strip()],
            "year": row["year"],
            "venue": row["venue"] or None,
            "doi": row["doi"] or None,
            "paper_type": row["paper_type"],
            "status": row["status"],
            "primary_category": category.as_path_dict() if category else None,
            "tags": tags,
            "read_status": row["read_status"],
            "importance": row["importance"],
            "page_count": row["page_count"],
            "text_status": row["text_status"],
            "files": {
                "pdf": row["file_path"],
                "note": self.layout.relpath(note_path) if note_path.exists() else None,
            },
            "added_at": row["added_at"],
            "updated_at": row["updated_at"],
            "classified_at": row["classified_at"],
        }
        if include_abstract:
            data["abstract"] = row["abstract"] or ""
        return data

    # ---------------------------------------------------------------- ingest
    def scan_inbox(self) -> list[dict[str, Any]]:
        """Register PDFs found in 00_inbox (recursively) without classifying them."""
        self.ensure_ready()
        events: list[dict[str, Any]] = []
        files = sorted(
            p
            for p in self.layout.inbox.rglob("*")
            if p.is_file() and p.suffix.lower() == ".pdf" and not p.name.startswith("~$")
        )
        conn = connect(self.layout.db)
        try:
            for path in files:
                try:
                    sha = _sha256(path)
                    rel = self.layout.relpath(path)
                    existing = conn.execute(
                        "SELECT uid, file_path, status FROM papers WHERE file_sha256 = ?", (sha,)
                    ).fetchone()
                    if existing:
                        events.append(
                            {
                                "action": "skipped",
                                "reason": "duplicate_sha256",
                                "file": rel,
                                "paper_uid": existing["uid"],
                                "existing_path": existing["file_path"],
                            }
                        )
                        continue

                    # Fast upload scan: only the first 2 pages are extracted here;
                    # the remaining pages are filled in lazily by ensure_fulltext().
                    extraction = extract_pdf(path, max_pages=2)
                    now = utcnow()
                    size = path.stat().st_size
                    by_path = conn.execute("SELECT * FROM papers WHERE file_path = ?", (rel,)).fetchone()
                    if by_path:
                        if by_path["status"] != "inbox":
                            events.append(
                                {
                                    "action": "skipped",
                                    "reason": "path_registered_in_library",
                                    "file": rel,
                                    "paper_uid": by_path["uid"],
                                }
                            )
                            continue
                        action = "refreshed"
                        paper_id = int(by_path["paper_id"])
                        uid = by_path["uid"]
                        conn.execute(
                            "UPDATE papers SET file_sha256=?, file_size=?, title=?, abstract=?, authors=?, "
                            "doi=?, page_count=?, text_status=?, updated_at=? WHERE paper_id=?",
                            (
                                sha,
                                size,
                                extraction.title,
                                extraction.abstract,
                                extraction.authors,
                                extraction.doi,
                                extraction.page_count,
                                extraction.text_status,
                                now,
                                paper_id,
                            ),
                        )
                        self._replace_pages(conn, paper_id, extraction.pages)
                    else:
                        action = "added"
                        paper_id = self._next_paper_id(conn)
                        uid = f"BL-{paper_id:06d}"
                        conn.execute(
                            "INSERT INTO papers(paper_id, uid, title, abstract, authors, doi, status, "
                            "file_path, file_sha256, file_size, page_count, text_status, added_at, updated_at) "
                            "VALUES (?, ?, ?, ?, ?, ?, 'inbox', ?, ?, ?, ?, ?, ?, ?)",
                            (
                                paper_id,
                                uid,
                                extraction.title,
                                extraction.abstract,
                                extraction.authors,
                                extraction.doi,
                                rel,
                                sha,
                                size,
                                extraction.page_count,
                                extraction.text_status,
                                now,
                                now,
                            ),
                        )
                        self._replace_pages(conn, paper_id, extraction.pages)
                    self._reindex(conn, paper_id)
                    conn.commit()
                    events.append(
                        {
                            "action": action,
                            "paper_uid": uid,
                            "file": rel,
                            "title": extraction.title,
                            "doi": extraction.doi,
                            "pages": extraction.page_count,
                            "extracted_pages": len(extraction.pages),
                            "text_status": extraction.text_status,
                        }
                    )
                except Exception as exc:  # keep going, per-file error is reported
                    conn.rollback()
                    events.append(
                        {
                            "action": "error",
                            "file": self.layout.relpath(path),
                            "error": f"{type(exc).__name__}: {exc}",
                        }
                    )
        finally:
            conn.close()
        return events

    # ------------------------------------------------------------ lazy text
    def ensure_fulltext(self, paper_uid: str, *, max_pages: int = 8) -> dict[str, Any]:
        """Extract the next chunk of missing pages into ``paper_pages``.

        Upload scans only extract the leading pages. This method appends a
        bounded chunk so callers can keep the worker responsive; call it again
        while ``done`` is false.
        """
        self.ensure_ready()
        max_pages = max(1, min(64, int(max_pages or 8)))
        conn = connect(self.layout.db)
        try:
            row = self._find_row(conn, paper_uid)
            pid = int(row["paper_id"])
            uid = row["uid"]
            total = int(row["page_count"] or 0)
            status = row["text_status"] or ""
            if status == "scanned":
                return {
                    "uid": uid, "done": True, "extracted": 0, "total_pages": total,
                    "skipped": "scanned", "text_status": status,
                }
            existing = [
                int(r["page_no"])
                for r in conn.execute(
                    "SELECT page_no FROM paper_pages WHERE paper_id = ? ORDER BY page_no", (pid,)
                )
            ]
            next_page = (max(existing) + 1) if existing else 1
            if total and next_page > total:
                return {
                    "uid": uid, "done": True, "extracted": 0, "total_pages": total,
                    "text_status": status,
                }
            pdf = self.layout.resolve_rel(row["file_path"])
            if not pdf.exists():
                raise FileNotFoundError(f"论文文件不存在：{row['file_path']}")
            end = next_page + max_pages - 1
            if total:
                end = min(end, total)
            pdf_total, texts = extract_page_range(pdf, next_page, end)
            if not total:
                total = pdf_total
            if end > pdf_total:
                texts = texts[: max(0, pdf_total - next_page + 1)]
            new_status = status
            chunk_has_text = any(t.strip() for t in texts)
            if chunk_has_text:
                new_status = "ok"
            elif not existing and not chunk_has_text:
                # No text layer on the first pages → treat as a scanned PDF and stop.
                new_status = "scanned"
            last_page = next_page + len(texts) - 1
            done = (
                not texts
                or new_status == "scanned"
                or (total > 0 and last_page >= total)
            )
            conn.execute("BEGIN IMMEDIATE")
            try:
                if texts:
                    conn.executemany(
                        "INSERT OR REPLACE INTO paper_pages(paper_id, page_no, text) VALUES (?, ?, ?)",
                        ((pid, next_page + i, text) for i, text in enumerate(texts)),
                    )
                conn.execute(
                    "UPDATE papers SET page_count = ?, text_status = ?, updated_at = ? WHERE paper_id = ?",
                    (total, new_status, utcnow(), pid),
                )
                self._reindex(conn, pid)
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            return {
                "uid": uid, "done": bool(done), "extracted": len(texts),
                "total_pages": total, "next_page": next_page + len(texts),
                "text_status": new_status,
            }
        finally:
            conn.close()

    # --------------------------------------------------------- classification
    def classify(
        self,
        uid: str,
        primary: str,
        *,
        tags: Iterable[str] | None = None,
        title: str | None = None,
        authors: str | None = None,
        year: int | None = None,
        venue: str | None = None,
        doi: str | None = None,
        abstract: str | None = None,
        paper_type: str | None = None,
        read_status: str | None = None,
        importance: str | None = None,
    ) -> dict[str, Any]:
        """Assign a leaf primary category, move the PDF into place and index it."""
        tax = self.tax()
        category = tax.require_leaf(primary)
        parsed_tags = [parse_tag_spec(t) for t in (tags or [])]

        if title is not None:
            title = title.strip()
            if not title:
                raise ValueError("title 不能为空。")
        if authors is not None:
            authors = authors.strip()
        if venue is not None:
            venue = venue.strip()
        if abstract is not None:
            abstract = abstract.strip()
        if doi is not None:
            doi = normalize_doi(doi)
        if paper_type is not None:
            if paper_type not in PAPER_TYPES:
                raise ValueError(f"paper_type 不合法；可选：{', '.join(PAPER_TYPES)}")
        if read_status is not None and read_status not in READ_STATUS:
            raise ValueError(f"read_status 不合法；可选：{', '.join(READ_STATUS)}")
        if importance is not None and importance not in IMPORTANCE:
            raise ValueError(f"importance 不合法；可选：{', '.join(IMPORTANCE)}")
        year = _validate_year(year)

        conn = connect(self.layout.db)
        moved_pdf = False
        moved_note = False
        old_pdf: Path | None = None
        old_note: Path | None = None
        new_pdf: Path | None = None
        new_note: Path | None = None
        try:
            conn.execute("BEGIN IMMEDIATE")
            row = self._find_row(conn, uid)
            if row["status"] == "archived" and row["uid"] != uid.strip():
                row = self._find_row(conn, row["uid"])
            pid = int(row["paper_id"])
            old_pdf = self.layout.resolve_rel(row["file_path"])
            new_pdf = self.layout.pdf_path(category, row["uid"])
            old_note = self._notes_path(row)
            new_note = new_pdf.with_suffix(".md")
            now = utcnow()

            if old_pdf != new_pdf:
                if not old_pdf.exists():
                    raise FileNotFoundError(f"论文文件不存在：{self.layout.relpath(old_pdf)}")
                if new_pdf.exists():
                    raise ValueError(f"目标位置已存在同名文件：{self.layout.relpath(new_pdf)}")
                if old_note.exists() and old_note != new_note and new_note.exists():
                    raise ValueError(f"目标位置已存在同名笔记：{self.layout.relpath(new_note)}")
                new_pdf.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(old_pdf), str(new_pdf))
                moved_pdf = True
                if old_note.exists() and old_note != new_note:
                    shutil.move(str(old_note), str(new_note))
                    moved_note = True

            updates: dict[str, Any] = {
                "primary_category": category.code,
                "status": "library",
                "file_path": self.layout.relpath(new_pdf),
                "updated_at": now,
            }
            if row["classified_at"] is None:
                updates["classified_at"] = now
            for key, value in (
                ("title", title),
                ("authors", authors),
                ("year", year),
                ("venue", venue),
                ("doi", doi),
                ("abstract", abstract),
                ("paper_type", paper_type),
                ("read_status", read_status),
                ("importance", importance),
            ):
                if value is not None:
                    updates[key] = value
            assignments = ", ".join(f"{key} = ?" for key in updates)
            conn.execute(
                f"UPDATE papers SET {assignments} WHERE paper_id = ?",
                [*updates.values(), pid],
            )
            added_tags: list[str] = []
            for tag_type, tag in parsed_tags:
                cursor = conn.execute(
                    "INSERT OR IGNORE INTO paper_tags(paper_id, tag_type, tag) VALUES (?, ?, ?)",
                    (pid, tag_type, tag),
                )
                if cursor.rowcount:
                    added_tags.append(format_tag(tag_type, tag))
            self._reindex(conn, pid)
            conn.commit()
        except sqlite3.IntegrityError as exc:
            conn.rollback()
            self._restore_moved_files(new_pdf, old_pdf, moved_pdf, new_note, old_note, moved_note)
            raise ValueError(f"数据库约束冲突（可能是 DOI 已被另一篇论文使用）：{exc}") from exc
        except Exception:
            conn.rollback()
            self._restore_moved_files(new_pdf, old_pdf, moved_pdf, new_note, old_note, moved_note)
            raise
        finally:
            conn.close()

        detail = self.get_paper(row["uid"])
        return {
            "action": "classified",
            "paper_uid": row["uid"],
            "primary_category": category.as_path_dict(),
            "tags_added": added_tags,
            "folder": str(self.layout.category_dir(category)),
            "paper": detail,
        }

    def _restore_moved_files(
        self,
        new_pdf: Path | None,
        old_pdf: Path | None,
        moved_pdf: bool,
        new_note: Path | None,
        old_note: Path | None,
        moved_note: bool,
    ) -> None:
        """Best-effort rollback of filesystem moves after a DB failure."""
        if moved_note and new_note is not None and old_note is not None and new_note.exists():
            old_note.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(new_note), str(old_note))
        if moved_pdf and new_pdf is not None and old_pdf is not None and new_pdf.exists():
            old_pdf.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(new_pdf), str(old_pdf))

    def update(
        self,
        uid: str,
        *,
        title: str | None = None,
        authors: str | None = None,
        abstract: str | None = None,
        year: int | None = None,
        venue: str | None = None,
        doi: str | None = None,
        paper_type: str | None = None,
        read_status: str | None = None,
        importance: str | None = None,
        add_tags: Iterable[str] | None = None,
        remove_tags: Iterable[str] | None = None,
    ) -> dict[str, Any]:
        """Correct metadata or reading state. ``None`` means "leave unchanged"."""
        parsed_add = [parse_tag_spec(t) for t in (add_tags or [])]
        paper_type_provided = paper_type is not None
        if paper_type_provided:
            if paper_type == "":
                paper_type = None
            elif paper_type not in PAPER_TYPES:
                raise ValueError(f"paper_type 不合法；可选：{', '.join(PAPER_TYPES)}")
        if read_status is not None and read_status not in READ_STATUS:
            raise ValueError(f"read_status 不合法；可选：{', '.join(READ_STATUS)}")
        if importance is not None and importance not in IMPORTANCE:
            raise ValueError(f"importance 不合法；可选：{', '.join(IMPORTANCE)}")
        year = _validate_year(year)
        if title is not None:
            title = title.strip()
            if not title:
                raise ValueError("title 不能为空。")

        fields: dict[str, Any] = {}
        if title is not None:
            fields["title"] = title
        if authors is not None:
            fields["authors"] = authors.strip()
        if abstract is not None:
            fields["abstract"] = abstract.strip()
        if year is not None:
            fields["year"] = year
        if venue is not None:
            fields["venue"] = venue.strip()
        if doi is not None:
            fields["doi"] = normalize_doi(doi)
        if paper_type_provided:
            fields["paper_type"] = paper_type
        if read_status is not None:
            fields["read_status"] = read_status
        if importance is not None:
            fields["importance"] = importance

        conn = connect(self.layout.db)
        try:
            conn.execute("BEGIN IMMEDIATE")
            row = self._find_row(conn, uid)
            pid = int(row["paper_id"])
            real_uid = row["uid"]
            if fields:
                fields["updated_at"] = utcnow()
                assignments = ", ".join(f"{key} = ?" for key in fields)
                conn.execute(
                    f"UPDATE papers SET {assignments} WHERE paper_id = ?",
                    [*fields.values(), pid],
                )
            added: list[str] = []
            for tag_type, tag in parsed_add:
                cursor = conn.execute(
                    "INSERT OR IGNORE INTO paper_tags(paper_id, tag_type, tag) VALUES (?, ?, ?)",
                    (pid, tag_type, tag),
                )
                if cursor.rowcount:
                    added.append(format_tag(tag_type, tag))
            for spec in remove_tags or []:
                spec = spec.strip()
                if not spec:
                    continue
                typed = _TYPED_TAG_RE.match(spec)
                if typed and typed.group(1).lower() in TAG_TYPES:
                    conn.execute(
                        "DELETE FROM paper_tags WHERE paper_id = ? AND tag_type = ? AND tag = ? COLLATE NOCASE",
                        (pid, typed.group(1).lower(), typed.group(2).strip()),
                    )
                elif typed and typed.group(1).isascii():
                    raise ValueError(f"未知标签类型 {typed.group(1)!r}。")
                else:
                    conn.execute(
                        "DELETE FROM paper_tags WHERE paper_id = ? AND tag = ? COLLATE NOCASE",
                        (pid, spec),
                    )
            self._reindex(conn, pid)
            conn.commit()
        except sqlite3.IntegrityError as exc:
            conn.rollback()
            raise ValueError(f"数据库约束冲突（可能是 DOI 已被另一篇论文使用）：{exc}") from exc
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        return {"action": "updated", "paper_uid": real_uid, "tags_added": added, "paper": self.get_paper(real_uid)}

    def delete_paper(self, uid: str) -> dict[str, Any]:
        """Remove one paper from the library and keep its files recoverable.

        The DB row and paper-specific index rows are removed in one
        transaction.  The PDF, its sidecar ``.md`` note and its reading-state
        JSON are moved to ``90_archive/trash/<UTC-stamp>-<uid>/`` together
        with a manifest so the files can still be recovered manually.  If
        anything fails before commit the DB is rolled back and moved files
        are put back.  AI text caches are keyed by text hash only (not by
        uid), so the shared cache is cleared; the taxonomy-level embedding
        cache contains no paper data and is left intact.
        """
        ident = str(uid or "").strip()
        if not ident:
            raise ValueError("缺少论文编号 uid")
        conn = connect(self.layout.db)
        moved: list[tuple[Path, Path]] = []
        trash_dir: Path | None = None
        try:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                "SELECT * FROM papers WHERE uid = ? COLLATE NOCASE", (ident,)
            ).fetchone()
            if row is None:
                raise ValueError(f"找不到论文：{ident!r}")
            real_uid = row["uid"]
            pid = int(row["paper_id"])
            pdf_path = self.layout.resolve_rel(row["file_path"])
            note_path = self._notes_path(row)
            safe_uid = re.sub(r"[^A-Za-z0-9._-]", "_", real_uid) or "_"
            reading_path = self.layout.data / "reading" / f"{safe_uid}.json"
            tags = [
                {"tag_type": t["tag_type"], "tag": t["tag"]}
                for t in conn.execute(
                    "SELECT tag_type, tag FROM paper_tags WHERE paper_id = ? ORDER BY tag_type, tag",
                    (pid,),
                ).fetchall()
            ]
            project_ids = [
                int(r["project_id"])
                for r in conn.execute(
                    "SELECT project_id FROM project_papers WHERE uid = ?", (real_uid,)
                ).fetchall()
            ]

            stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
            trash_root = self.layout.archive / "trash"
            trash_root.mkdir(parents=True, exist_ok=True)
            base = trash_root / f"{stamp}-{real_uid}"
            trash_dir = base
            suffix = 2
            while trash_dir.exists():
                trash_dir = trash_root / f"{stamp}-{real_uid}-{suffix}"
                suffix += 1
            trash_dir.mkdir(parents=True)

            def move_if_exists(source: Path, name: str) -> bool:
                if not source.exists():
                    return False
                if source.resolve() == trash_dir.resolve() or trash_dir.resolve() in source.resolve().parents:
                    raise ValueError(f"待删除文件已在回收站中：{source}")
                destination = trash_dir / name
                if destination.exists():
                    raise ValueError(f"回收站目标文件已存在：{destination.name}")
                shutil.move(str(source), str(destination))
                moved.append((source, destination))
                return True

            moved_pdf = move_if_exists(pdf_path, pdf_path.name)
            moved_note = note_path != pdf_path and move_if_exists(note_path, note_path.name)
            moved_reading = move_if_exists(reading_path, "reading.json")

            now = utcnow()
            page_count = int(conn.execute(
                "SELECT COUNT(*) FROM paper_pages WHERE paper_id = ?", (pid,)
            ).fetchone()[0])
            fts_deleted = int(conn.execute(
                "DELETE FROM papers_fts WHERE rowid = ?", (pid,)
            ).rowcount)
            tags_deleted = int(conn.execute(
                "DELETE FROM paper_tags WHERE paper_id = ?", (pid,)
            ).rowcount)
            pages_deleted = int(conn.execute(
                "DELETE FROM paper_pages WHERE paper_id = ?", (pid,)
            ).rowcount)
            project_links_deleted = int(conn.execute(
                "DELETE FROM project_papers WHERE uid = ?", (real_uid,)
            ).rowcount)
            for project_id in project_ids:
                conn.execute(
                    "UPDATE projects SET updated_at = ? WHERE id = ?", (now, project_id)
                )
            ai_cache_cleared = int(conn.execute("DELETE FROM ai_cache").rowcount)
            deleted = int(conn.execute(
                "DELETE FROM papers WHERE paper_id = ?", (pid,)
            ).rowcount)
            if deleted != 1:
                raise RuntimeError("删除论文记录失败（影响行数不为 1）")

            manifest = {
                "kind": "biolit-paper-trash",
                "format": 1,
                "deleted_at": now,
                "paper": dict(row),
                "tags": tags,
                "project_ids": project_ids,
                "files": {
                    "pdf": pdf_path.name if moved_pdf else None,
                    "note": note_path.name if moved_note else None,
                    "reading": "reading.json" if moved_reading else None,
                },
                "removed": {
                    "tags": tags_deleted,
                    "pages": pages_deleted,
                    "fts": fts_deleted,
                    "project_links": project_links_deleted,
                    "ai_cache": ai_cache_cleared,
                },
            }
            (trash_dir / "manifest.json").write_text(
                json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
            )
            conn.commit()
        except Exception:
            try:
                conn.rollback()
            except Exception:  # noqa: BLE001
                pass
            restore_failures: list[str] = []
            for source, destination in reversed(moved):
                try:
                    if destination.exists():
                        source.parent.mkdir(parents=True, exist_ok=True)
                        shutil.move(str(destination), str(source))
                except Exception as exc:  # noqa: BLE001
                    restore_failures.append(f"{destination.name}: {exc}")
            if trash_dir is not None and not restore_failures:
                shutil.rmtree(trash_dir, ignore_errors=True)
            raise
        finally:
            conn.close()
        return {
            "ok": True,
            "uid": real_uid,
            "title": row["title"] or "",
            "deleted_at": now,
            "trash_dir": self.layout.relpath(trash_dir),
            "files_moved": [d.name for _, d in moved],
            "pdf_moved": moved_pdf,
            "note_moved": moved_note,
            "reading_moved": moved_reading,
            "tags_deleted": tags_deleted,
            "pages_deleted": pages_deleted,
            "fts_deleted": fts_deleted,
            "project_links_deleted": project_links_deleted,
            "ai_cache_cleared": ai_cache_cleared,
        }

    def archive(self, uid: str) -> dict[str, Any]:
        conn = connect(self.layout.db)
        moved_pdf = False
        moved_note = False
        old_pdf: Path | None = None
        old_note: Path | None = None
        target: Path | None = None
        target_note: Path | None = None
        real_uid = uid
        try:
            conn.execute("BEGIN IMMEDIATE")
            row = self._find_row(conn, uid)
            real_uid = row["uid"]
            if row["status"] == "archived":
                conn.rollback()
                return {"action": "already_archived", "paper_uid": real_uid, "paper": self.get_paper(real_uid)}
            pid = int(row["paper_id"])
            old_pdf = self.layout.resolve_rel(row["file_path"])
            old_note = self._notes_path(row)
            target = self.layout.archive / f"{real_uid}.pdf"
            target_note = target.with_suffix(".md")
            if not old_pdf.exists():
                raise FileNotFoundError(f"论文文件不存在：{self.layout.relpath(old_pdf)}")
            if target.exists() and target != old_pdf:
                raise ValueError(f"归档目录中已有同名文件：{self.layout.relpath(target)}")
            if target != old_pdf:
                self.layout.archive.mkdir(parents=True, exist_ok=True)
                if old_note.exists() and old_note != target_note and target_note.exists():
                    raise ValueError(f"归档目录中已有同名笔记：{self.layout.relpath(target_note)}")
                shutil.move(str(old_pdf), str(target))
                moved_pdf = True
                if old_note.exists() and old_note != target_note:
                    shutil.move(str(old_note), str(target_note))
                    moved_note = True
            conn.execute(
                "UPDATE papers SET status = 'archived', file_path = ?, updated_at = ? WHERE paper_id = ?",
                (self.layout.relpath(target), utcnow(), pid),
            )
            self._reindex(conn, pid)
            conn.commit()
        except Exception:
            conn.rollback()
            if moved_note and target_note and old_note and target_note.exists():
                shutil.move(str(target_note), str(old_note))
            if moved_pdf and target and old_pdf and target.exists():
                shutil.move(str(target), str(old_pdf))
            raise
        finally:
            conn.close()
        return {"action": "archived", "paper_uid": real_uid, "archived_to": self.layout.relpath(target), "paper": self.get_paper(real_uid)}

    # ----------------------------------------------------------------- query
    @staticmethod
    def _build_filters(
        tax: Taxonomy,
        *,
        status: str = "library",
        category: str | None = None,
        tags: Iterable[str] | None = None,
        year_from: int | None = None,
        year_to: int | None = None,
        author: str | None = None,
        paper_type: str | None = None,
        read_status: str | None = None,
        importance: str | None = None,
    ) -> tuple[str, list[Any]]:
        clauses: list[str] = ["p.status = ?"]
        params: list[Any] = [status]
        if category:
            codes = tax.subtree_codes(category)
            placeholders = ",".join("?" for _ in codes)
            clauses.append(f"p.primary_category IN ({placeholders})")
            params.extend(codes)
        if year_from is not None:
            clauses.append("p.year IS NOT NULL AND p.year >= ?")
            params.append(int(year_from))
        if year_to is not None:
            clauses.append("p.year IS NOT NULL AND p.year <= ?")
            params.append(int(year_to))
        if author:
            clauses.append("p.authors LIKE ? ESCAPE '\\'")
            params.append(f"%{_escape_like(author.strip())}%")
        if paper_type:
            clauses.append("p.paper_type = ?")
            params.append(paper_type)
        if read_status:
            clauses.append("p.read_status = ?")
            params.append(read_status)
        if importance:
            clauses.append("p.importance = ?")
            params.append(importance)
        for raw in tags or []:
            spec = raw.strip()
            if not spec:
                continue
            typed = _TYPED_TAG_RE.match(spec)
            if typed and typed.group(1).lower() in TAG_TYPES:
                clauses.append(
                    "EXISTS (SELECT 1 FROM paper_tags x WHERE x.paper_id = p.paper_id "
                    "AND x.tag_type = ? AND x.tag = ? COLLATE NOCASE)"
                )
                params.extend([typed.group(1).lower(), typed.group(2).strip()])
            else:
                clauses.append(
                    "EXISTS (SELECT 1 FROM paper_tags x WHERE x.paper_id = p.paper_id "
                    "AND x.tag = ? COLLATE NOCASE)"
                )
                params.append(spec)
        return " AND ".join(clauses), params

    def search(
        self,
        query: str = "",
        *,
        category: str | None = None,
        tags: Iterable[str] | None = None,
        year_from: int | None = None,
        year_to: int | None = None,
        author: str | None = None,
        paper_type: str | None = None,
        read_status: str | None = None,
        limit: int = 10,
        offset: int = 0,
        match_mode: str = "all",
    ) -> dict[str, Any]:
        """Search library papers by full text/metadata plus structured filters."""
        if match_mode not in ("all", "any"):
            raise ValueError("match_mode 只能是 'all' 或 'any'。")
        limit = _clamp_int(limit, 1, 50, "limit")
        offset = max(0, int(offset))
        tax = self.tax()
        where, params = self._build_filters(
            tax,
            status="library",
            category=category,
            tags=tags,
            year_from=year_from,
            year_to=year_to,
            author=author,
            paper_type=paper_type,
            read_status=read_status,
        )
        terms = _fts_terms(query or "")
        conn = connect(self.layout.db)
        try:
            used_mode: str | None = None
            fallback = False
            snippet_expr = "snippet(papers_fts, -1, '[[', ']]', '…', 18)"
            if terms:
                tried = [match_mode] + (["any"] if match_mode == "all" else [])
                rows = None
                total = 0
                for mode in tried:
                    expr = _fts_expression(terms, mode)
                    count_sql = (
                        "SELECT COUNT(*) FROM papers_fts JOIN papers p ON p.paper_id = papers_fts.rowid "
                        f"WHERE papers_fts MATCH ? AND ({where})"
                    )
                    total = int(conn.execute(count_sql, [expr, *params]).fetchone()[0])
                    if total > 0:
                        used_mode = mode
                        rows = conn.execute(
                            "SELECT p.*, bm25(papers_fts, 10.0, 4.0, 1.5, 2.0, 3.0, 4.0, 1.0) AS score, "
                            f"{snippet_expr} AS snippet "
                            "FROM papers_fts JOIN papers p ON p.paper_id = papers_fts.rowid "
                            f"WHERE papers_fts MATCH ? AND ({where}) "
                            "ORDER BY score ASC, COALESCE(p.year, 0) DESC, p.paper_id DESC LIMIT ? OFFSET ?",
                            [expr, *params, limit, offset],
                        ).fetchall()
                        break
                if rows is None:
                    rows = []
                    used_mode = match_mode
                fallback = match_mode == "all" and used_mode == "any"
            else:
                count_sql = f"SELECT COUNT(*) FROM papers p WHERE {where}"
                total = int(conn.execute(count_sql, params).fetchone()[0])
                rows = conn.execute(
                    "SELECT p.*, NULL AS score, '' AS snippet FROM papers p "
                    f"WHERE {where} ORDER BY COALESCE(p.year, 0) DESC, p.updated_at DESC, p.paper_id DESC "
                    "LIMIT ? OFFSET ?",
                    [*params, limit, offset],
                ).fetchall()
            tags_by_paper = self._tags_for(conn, [r["paper_id"] for r in rows])
        finally:
            conn.close()
        results: list[dict[str, Any]] = []
        for r in rows:
            item = self._public(r, tags_by_paper.get(r["paper_id"], {}), tax)
            item["snippet"] = r["snippet"]
            if r["score"] is not None:
                item["score"] = round(float(r["score"]), 4)
            results.append(item)
        out: dict[str, Any] = {
            "query": query or "",
            "match_mode_used": used_mode,
            "total": total,
            "offset": offset,
            "limit": limit,
            "results": results,
        }
        if fallback:
            out["note"] = "No paper matched all terms; fell back to matching any term."
        return out

    def list_papers(
        self,
        *,
        category: str | None = None,
        tag: str | None = None,
        read_status: str | None = None,
        importance: str | None = None,
        paper_type: str | None = None,
        year_from: int | None = None,
        year_to: int | None = None,
        limit: int = 20,
        offset: int = 0,
        sort: str = "newest",
    ) -> dict[str, Any]:
        if sort not in ("newest", "added", "title"):
            raise ValueError("sort 只能是 'newest'、'added' 或 'title'。")
        limit = _clamp_int(limit, 1, 100, "limit")
        offset = max(0, int(offset))
        tax = self.tax()
        where, params = self._build_filters(
            tax,
            status="library",
            category=category,
            tags=[tag] if tag else None,
            year_from=year_from,
            year_to=year_to,
            paper_type=paper_type,
            read_status=read_status,
            importance=importance,
        )
        order = {
            "newest": "COALESCE(p.year, 0) DESC, p.added_at DESC, p.paper_id DESC",
            "added": "p.added_at DESC, p.paper_id DESC",
            "title": "p.title COLLATE NOCASE ASC, p.paper_id ASC",
        }[sort]
        conn = connect(self.layout.db)
        try:
            total = int(conn.execute(f"SELECT COUNT(*) FROM papers p WHERE {where}", params).fetchone()[0])
            rows = conn.execute(
                f"SELECT p.* FROM papers p WHERE {where} ORDER BY {order} LIMIT ? OFFSET ?",
                [*params, limit, offset],
            ).fetchall()
            tags_by_paper = self._tags_for(conn, [r["paper_id"] for r in rows])
        finally:
            conn.close()
        results = [self._public(r, tags_by_paper.get(r["paper_id"], {}), tax) for r in rows]
        return {"total": total, "offset": offset, "limit": limit, "sort": sort, "results": results}

    def get_paper(self, identifier: str) -> dict[str, Any]:
        tax = self.tax()
        conn = connect(self.layout.db)
        try:
            row = self._find_row(conn, identifier)
            tags_by_paper = self._tags_for(conn, [row["paper_id"]])
            return self._public(row, tags_by_paper.get(row["paper_id"], {}), tax, include_abstract=True)
        finally:
            conn.close()

    def list_categories(self, domain: str | None = None, with_counts: bool = True) -> dict[str, Any]:
        tax = self.tax()
        counts: dict[str, int] = {}
        if with_counts:
            conn = connect(self.layout.db)
            try:
                for r in conn.execute(
                    "SELECT primary_category, COUNT(*) AS n FROM papers "
                    "WHERE status = 'library' AND primary_category IS NOT NULL GROUP BY primary_category"
                ):
                    counts[r["primary_category"]] = int(r["n"])
            finally:
                conn.close()

        def node(code: str) -> dict[str, Any]:
            cat = tax.nodes[code]
            children = [node(k) for k in tax.children.get(code, [])]
            data: dict[str, Any] = {
                "code": cat.code,
                "name": cat.name,
                "level": cat.level,
                "leaf": not children,
                "description": cat.description,
            }
            if children:
                data["children"] = children
            if with_counts:
                data["papers"] = sum(ch["papers"] for ch in children) if children else counts.get(code, 0)
            return data

        root_codes = [domain] if domain else tax.roots
        # Validate first so an invalid domain raises a helpful error.
        for code in root_codes:
            tax.get(code)
        return {
            "taxonomy_title": tax.title,
            "version": tax.version,
            "with_counts": with_counts,
            "nodes": [node(code) for code in root_codes],
        }

    def list_inbox(self, limit: int = 30) -> dict[str, Any]:
        limit = _clamp_int(limit, 1, 100, "limit")
        tax = self.tax()
        conn = connect(self.layout.db)
        try:
            total = int(conn.execute("SELECT COUNT(*) FROM papers WHERE status = 'inbox'").fetchone()[0])
            rows = conn.execute(
                "SELECT * FROM papers WHERE status = 'inbox' ORDER BY added_at DESC, paper_id DESC LIMIT ?",
                (limit,),
            ).fetchall()
            tags_by_paper = self._tags_for(conn, [r["paper_id"] for r in rows])
        finally:
            conn.close()
        items = []
        for r in rows:
            item = self._public(r, tags_by_paper.get(r["paper_id"], {}), tax)
            item["abstract_excerpt"] = (r["abstract"] or "")[:600]
            items.append(item)
        return {"total_inbox": total, "returned": len(items), "items": items}

    def stats(self) -> dict[str, Any]:
        tax = self.tax()
        conn = connect(self.layout.db)
        try:
            by_status = {
                r["status"]: int(r["n"])
                for r in conn.execute("SELECT status, COUNT(*) AS n FROM papers GROUP BY status")
            }
            by_domain: list[dict[str, Any]] = []
            for root in tax.roots:
                codes = tax.subtree_codes(root)
                placeholders = ",".join("?" for _ in codes)
                n = int(
                    conn.execute(
                        f"SELECT COUNT(*) FROM papers WHERE status = 'library' AND primary_category IN ({placeholders})",
                        codes,
                    ).fetchone()[0]
                )
                by_domain.append({"code": root, "name": tax.nodes[root].name, "papers": n})
            read_counts = {
                r["read_status"]: int(r["n"])
                for r in conn.execute("SELECT read_status, COUNT(*) AS n FROM papers WHERE status = 'library' GROUP BY read_status")
            }
            type_counts = {
                (r["paper_type"] or "unspecified"): int(r["n"])
                for r in conn.execute("SELECT paper_type, COUNT(*) AS n FROM papers WHERE status = 'library' GROUP BY paper_type")
            }
            with_text = int(
                conn.execute(
                    "SELECT COUNT(*) FROM papers WHERE status = 'library' AND page_count > 0 AND text_status = 'ok'"
                ).fetchone()[0]
            )
            total_pages = int(
                conn.execute("SELECT COALESCE(SUM(page_count), 0) FROM papers WHERE status = 'library'").fetchone()[0]
            )
            used_categories = int(
                conn.execute(
                    "SELECT COUNT(DISTINCT primary_category) FROM papers WHERE status = 'library' AND primary_category IS NOT NULL"
                ).fetchone()[0]
            )
        finally:
            conn.close()
        return {
            "papers_total": sum(by_status.values()),
            "library": by_status.get("library", 0),
            "inbox_pending": by_status.get("inbox", 0),
            "archived": by_status.get("archived", 0),
            "papers_with_readable_text": with_text,
            "total_pages_library": total_pages,
            "taxonomy_domains": len(tax.roots),
            "taxonomy_categories": len(tax.nodes),
            "taxonomy_leaves": len(tax.leaves()),
            "categories_used": used_categories,
            "by_domain": by_domain,
            "by_read_status": read_counts,
            "by_paper_type": type_counts,
        }

    def read_paper(
        self,
        paper_uid: str,
        *,
        page_from: int = 1,
        page_to: int | None = None,
        max_chars: int = 12000,
        start_offset: int = 0,
    ) -> dict[str, Any]:
        tax = self.tax()
        max_chars = _clamp_int(max_chars, 500, 30000, "max_chars")
        start_offset = max(0, int(start_offset))
        page_from = max(1, int(page_from))
        conn = connect(self.layout.db)
        try:
            row = self._find_row(conn, paper_uid)
            pid = int(row["paper_id"])
            total_pages = int(row["page_count"] or 0)
            base: dict[str, Any] = {
                "paper_uid": row["uid"],
                "title": row["title"] or "(untitled)",
                "total_pages": total_pages,
            }
            if total_pages == 0 or row["text_status"] != "ok":
                base["error"] = (
                    "这篇论文没有可读的正文文本（可能是扫描版 PDF、图像型 PDF 或提取失败）。"
                    f" text_status={row['text_status'] or 'unknown'}"
                )
                return base
            if page_from > total_pages:
                raise ValueError(f"page_from={page_from} 超出总页数 {total_pages}。")
            page_to = total_pages if page_to is None else min(max(page_from, int(page_to)), total_pages)
            rows = conn.execute(
                "SELECT page_no, text FROM paper_pages WHERE paper_id = ? AND page_no BETWEEN ? AND ? ORDER BY page_no",
                (pid, page_from, page_to),
            ).fetchall()
        finally:
            conn.close()
        if not rows:
            base["error"] = "指定页码范围没有可读文本。"
            return base

        pages_out: list[dict[str, Any]] = []
        remaining = max_chars
        next_page: int | None = None
        next_start_offset = 0
        partial = False
        for i, r in enumerate(rows):
            text = r["text"] or ""
            offset = start_offset if r["page_no"] == page_from else 0
            chunk = text[offset:]
            if remaining <= 0:
                next_page = int(r["page_no"])
                next_start_offset = offset
                break
            if len(chunk) > remaining:
                pages_out.append({"page_no": int(r["page_no"]), "text": chunk[:remaining]})
                next_page = int(r["page_no"])
                next_start_offset = offset + remaining
                partial = True
                remaining = 0
                break
            pages_out.append({"page_no": int(r["page_no"]), "text": chunk})
            remaining -= len(chunk)

        base.update(
            {
                "requested_page_from": page_from,
                "requested_page_to": page_to,
                "max_chars": max_chars,
                "pages": pages_out,
                "chars_returned": sum(len(p["text"]) for p in pages_out),
                "has_more": next_page is not None,
                "next_page": next_page,
                "next_start_offset": next_start_offset if next_page is not None else None,
                "truncated_mid_page": partial,
            }
        )
        if next_page is not None:
            base["continuation_hint"] = (
                f"继续阅读请调用 read_paper(paper_uid='{row['uid']}', page_from={next_page}, "
                f"start_offset={next_start_offset})。"
            )
        return base

    def read_note(self, paper_uid: str) -> dict[str, Any]:
        conn = connect(self.layout.db)
        try:
            row = self._find_row(conn, paper_uid)
        finally:
            conn.close()
        note_path = self._notes_path(row)
        base: dict[str, Any] = {"paper_uid": row["uid"], "title": row["title"] or "(untitled)"}
        if not note_path.exists():
            base.update({"exists": False, "content": None})
            return base
        content = note_path.read_text(encoding="utf-8", errors="replace")
        cap = 50000
        base.update(
            {
                "exists": True,
                "content": content[:cap],
                "truncated": len(content) > cap,
                "note_path": self.layout.relpath(note_path),
            }
        )
        return base
