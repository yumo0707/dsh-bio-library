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

# arXiv PDFs (and some journal layouts) put a license/attribution block before
# the paper title.  The block has no PDF metadata title to override it, so the
# plain-text fallback must not mistake those lines for the title.
_TITLE_BOILERPLATE_RE = re.compile(
    r"provided\s+proper\s+attribution"
    r"|reproduce\s+the\s+tables\s+and\s+figures"
    r"|solely\s+for\s+use\s+in\s+journalistic"
    r"|journalistic\s+or\s+scholarly\s+works?"
    r"|scholarly\s+works?\b"
    r"|hereby\s+grants?\s+permission",
    re.IGNORECASE,
)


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


def _page_line_layout(page) -> list[dict]:
    """Return line text/font metrics for one PyMuPDF page (best effort)."""
    try:
        data = page.get_text("dict")
    except Exception:  # noqa: BLE001
        return []
    out: list[dict] = []
    for block in data.get("blocks", []):
        for line in block.get("lines", []) or []:
            spans = [s for s in (line.get("spans", []) or []) if str(s.get("text", "")).strip()]
            if not spans:
                continue
            text = "".join(str(s.get("text", "")) for s in spans)
            weights = [max(1, len(str(s.get("text", "")).strip())) for s in spans]
            sizes = [float(s.get("size") or 0) for s in spans]
            weight_sum = sum(weights) or 1
            out.append({
                "text": _collapse(text),
                "size": round(sum(sz * w for sz, w in zip(sizes, weights)) / weight_sum, 2),
                "max_size": round(max(sizes), 2),
            })
    return out


def _norm_line_key(text: str) -> str:
    # PyMuPDF's dict spans sometimes omit spaces that its plain-text export
    # inserts.  Compare lines with whitespace removed so both views line up.
    return re.sub(r"\s+", "", text or "").lower()


def _title_from_first_page(
    first_page: str,
    fallback: str,
    layout: list[dict] | None = None,
) -> str:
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
    lines = first_page.splitlines()
    # Map our plain-text lines (which preserve spaces) to the font metrics of
    # the corresponding PyMuPDF layout line.  Absent/pypdf paths leave all
    # sizes at zero and fall through to the plain-text heuristic below.
    size_by_key: dict[str, float] = {}
    for item in layout or []:
        if not isinstance(item, dict):
            continue
        key = _norm_line_key(str(item.get("text", "")))
        if not key:
            continue
        size = float(item.get("max_size") or item.get("size") or 0)
        if size > size_by_key.get(key, 0):
            size_by_key[key] = size
    line_sizes = [size_by_key.get(_norm_line_key(line), 0) for line in lines]
    weights: dict[float, int] = {}
    for line, size in zip(lines, line_sizes):
        if size > 0:
            weights[round(size, 1)] = weights.get(round(size, 1), 0) + len(_norm_line_key(line))
    body_size = max(weights, key=weights.get) if weights else 0

    candidates: list[tuple[int, str, float]] = []
    for idx, line in enumerate(lines):
        candidate = _collapse(line)
        if not 8 <= len(candidate) <= 350:
            continue
        low = candidate.lower()
        # The title is normally above the Abstract heading.  Do not let a
        # long author/affiliation block or section heading become a candidate
        # once the paper body has started.
        if re.fullmatch(r"(?:abstract|summary|摘\s*要)(?:\s*[:：.\-–—].*)?", low):
            break
        if low.startswith(skip_prefixes) or "@" in candidate:
            continue
        if re.fullmatch(r"[\d\s.\-–—/]+", candidate):
            continue
        if re.search(r"https?://|www\.", low):
            continue
        if _TITLE_BOILERPLATE_RE.search(candidate):
            continue
        candidates.append((idx, candidate, line_sizes[idx]))
    if not candidates:
        return fallback

    # Journals/arXiv often use a noticeably larger font for the title.  Take
    # the largest font before Abstract (including wrapped title lines that
    # share that size).  The existing first-line heuristic remains for
    # layouts where title and body use the same size.
    max_size = max(size for _, _, size in candidates)
    if max_size >= 9 and max_size >= body_size * 1.15:
        title_lines = [
            text for _, text, size in candidates
            if size >= max_size * 0.92
        ]
        if title_lines:
            return _collapse(" ".join(title_lines))[:350]

    return candidates[0][1]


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
        first_page_layout: list[dict] | None = None
        for idx in range(lo, hi):
            try:
                page = doc.load_page(idx)
                pages.append(_clean_text(page.get_text("text")))
                if idx == lo:
                    first_page_layout = _page_line_layout(page)
            except Exception:  # noqa: BLE001
                pages.append("")
        meta = dict(doc.metadata or {})
        meta["__Title"] = meta.get("title") or ""
        meta["__Author"] = meta.get("author") or ""
        meta["__FirstPageLayout"] = first_page_layout or []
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
    title = meta_title if meta_title and len(meta_title) >= 4 else _title_from_first_page(
        first_page, fallback_title, metadata.get("__FirstPageLayout")
    )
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
