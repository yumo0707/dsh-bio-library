"""Best-effort metadata and text extraction from PDF files.

Extraction is intentionally heuristic: the candidate title/abstract/DOI are
later confirmed (or corrected) by the owner or by an enrichment step. The
extracted page text is what powers full-text search and ``read_paper``.

PyMuPDF (``pymupdf``) is preferred for speed; ``pypdf`` is kept as a fallback
when PyMuPDF is unavailable. Upload scanning only reads the first few pages;
the remaining pages are extracted lazily later (see ``BioLit.ensure_fulltext``).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path

try:  # PyMuPDF (preferred, bundled in the plugin runtime)
    import pymupdf as _pdf_lib  # type: ignore
except Exception:  # noqa: BLE001
    try:
        import fitz as _pdf_lib  # type: ignore
    except Exception:  # noqa: BLE001
        _pdf_lib = None

try:
    from pypdf import PdfReader
except Exception:  # noqa: BLE001
    PdfReader = None  # type: ignore

_DOI_RE = re.compile(r'\b10\.\d{4,9}/[^\s"\'<>]+', re.IGNORECASE)


def normalize_doi(value: str | None) -> str | None:
    if value is None:
        return None
    v = value.strip()
    if not v:
        return None
    v = re.sub(r"^(?:https?://(?:dx\.)?doi\.org/|doi\s*[:：]\s*)", "", v, flags=re.IGNORECASE)
    v = v.strip().rstrip(".,;")
    while v.endswith(")") and v.count("(") < v.count(")"):
        v = v[:-1]
    return v.lower() or None


def _clean_text(text: str | None) -> str:
    if not text:
        return ""
    text = text.replace("\x00", " ")
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _collapse(text: str | None) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def _title_from_first_page(first_page: str, fallback: str) -> str:
    skip_prefixes = (
        "abstract",
        "doi",
        "http",
        "www.",
        "arxiv",
        "received",
        "accepted",
        "published",
        "copyright",
        "©",
        "keywords",
        "key words",
        "original article",
        "research article",
        "review article",
    )
    for line in first_page.splitlines():
        candidate = _collapse(line)
        if not 8 <= len(candidate) <= 350:
            continue
        low = candidate.lower()
        if low.startswith(skip_prefixes) or "@" in candidate:
            continue
        if re.fullmatch(r"[\d\s.\-–—/]+", candidate):
            continue
        if re.search(r"https?://|www\.", low):
            continue
        return candidate
    return fallback


def _abstract_from_text(text: str) -> str:
    plain = _collapse(text)
    match = re.search(
        r"\babstract\b\s*[:：\-–—]?\s*(.{60,4000}?)(?=\s+(?:introduction|keywords?|key words|background)\b)",
        plain,
        flags=re.IGNORECASE,
    )
    if match:
        return match.group(1).strip()
    match = re.search(r"\babstract\b\s*[:：\-–—]?\s*(.{60,3000})", plain, flags=re.IGNORECASE)
    return match.group(1).strip() if match else ""


@dataclass
class Extraction:
    title: str
    authors: str
    abstract: str
    doi: str | None
    pages: list[str] = field(default_factory=list)
    text_status: str = "ok"
    page_count: int = 0


def _meta_value(metadata: dict | None, *keys: str) -> str:
    if not metadata:
        return ""
    lowered = {str(k).lower(): v for k, v in metadata.items() if v}
    for key in keys:
        val = lowered.get(key.lower())
        if val:
            return _collapse(str(val))
    return ""


def _open_fitz(path: Path):
    if _pdf_lib is None:
        return None
    return _pdf_lib.open(str(path))


def _read_fitz(path: Path, first: int, last: int) -> tuple[int, list[str], dict]:
    """Read pages [first, last) (0-based) with PyMuPDF."""
    doc = _open_fitz(path)
    if doc is None:
        raise RuntimeError("PyMuPDF unavailable")
    try:
        total = int(doc.page_count)
        hi = min(total, max(0, last))
        lo = max(0, first)
        pages: list[str] = []
        for idx in range(lo, hi):
            try:
                pages.append(_clean_text(doc.load_page(idx).get_text("text")))
            except Exception:  # noqa: BLE001
                pages.append("")
        meta = dict(doc.metadata or {})
        meta["__Title"] = meta.get("title") or ""
        meta["__Author"] = meta.get("author") or ""
        return total, pages, meta
    finally:
        try:
            doc.close()
        except Exception:  # noqa: BLE001
            pass


def _read_pypdf(path: Path, first: int, last: int) -> tuple[int, list[str], dict]:
    if PdfReader is None:
        raise RuntimeError("pypdf unavailable")
    reader = PdfReader(str(path))
    if reader.is_encrypted:
        try:
            reader.decrypt("")
        except Exception:  # noqa: BLE001
            pass
    total = len(reader.pages)
    hi = min(total, max(0, last))
    lo = max(0, first)
    pages: list[str] = []
    for idx in range(lo, hi):
        try:
            pages.append(_clean_text(reader.pages[idx].extract_text()))
        except Exception:  # noqa: BLE001
            pages.append("")
    meta = dict(reader.metadata or {})
    meta["__Title"] = meta.get("/Title") or meta.get("Title") or ""
    meta["__Author"] = meta.get("/Author") or meta.get("Author") or ""
    return total, pages, meta


def _read_pages(path: Path, first: int, last: int) -> tuple[int, list[str], dict]:
    """Read pages with PyMuPDF, falling back to pypdf on any failure."""
    errors: list[str] = []
    if _pdf_lib is not None:
        try:
            return _read_fitz(path, first, last)
        except Exception as exc:  # noqa: BLE001
            errors.append(f"pymupdf: {type(exc).__name__}: {exc}")
    if PdfReader is not None:
        try:
            return _read_pypdf(path, first, last)
        except Exception as exc:  # noqa: BLE001
            errors.append(f"pypdf: {type(exc).__name__}: {exc}")
    raise RuntimeError("; ".join(errors) or "no PDF backend available")


def extract_pdf(path: str | Path, max_pages: int | None = None) -> Extraction:
    """Read a PDF without mutating it. Never raises for damaged PDFs.

    ``max_pages`` limits how many leading pages are extracted (upload scans use
    a small number for speed). ``page_count`` still reports the real total.
    """
    path = Path(path)
    fallback_title = path.stem.replace("_", " ").strip() or path.name
    requested = None if max_pages is None or max_pages <= 0 else int(max_pages)
    try:
        total, pages, metadata = _read_pages(path, 0, requested if requested is not None else 10**9)
    except Exception as exc:  # damaged or unsupported PDF
        return Extraction(
            title=fallback_title,
            authors="",
            abstract="",
            doi=None,
            pages=[],
            text_status=f"error: {type(exc).__name__}: {exc}",
            page_count=0,
        )

    meta_title = _meta_value(metadata, "__Title", "title", "/Title")
    meta_authors = _collapse(_meta_value(metadata, "__Author", "author", "/Author"))
    meta_authors = re.sub(r"\s*[;；]\s*", "; ", meta_authors)

    first_page = pages[0] if pages else ""
    title = meta_title if meta_title and len(meta_title) >= 4 else _title_from_first_page(first_page, fallback_title)
    preview = "\n".join(pages[:2])
    doi = None
    doi_match = _DOI_RE.search(preview) or _DOI_RE.search("\n".join(pages[:5]))
    if doi_match:
        doi = normalize_doi(doi_match.group(0))
    abstract = _abstract_from_text(preview)
    has_text = any(p.strip() for p in pages)
    return Extraction(
        title=title,
        authors=meta_authors,
        abstract=abstract,
        doi=doi,
        pages=pages,
        text_status="ok" if has_text else "scanned",
        page_count=total,
    )


def extract_page_range(path: str | Path, start_page: int, end_page: int) -> tuple[int, list[str]]:
    """Extract 1-based inclusive page range (used for lazy full-text loading)."""
    start = max(1, int(start_page))
    end = max(start, int(end_page))
    total, pages, _meta = _read_pages(Path(path), start - 1, end)
    if end > total:
        pages = pages[: max(0, total - (start - 1))]
    return total, pages
