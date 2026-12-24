"""SQLite schema and connection helpers."""

from __future__ import annotations

import sqlite3
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS papers (
    paper_id        INTEGER PRIMARY KEY AUTOINCREMENT,
    uid             TEXT    NOT NULL UNIQUE,
    title           TEXT    NOT NULL DEFAULT '',
    abstract        TEXT    NOT NULL DEFAULT '',
    authors         TEXT    NOT NULL DEFAULT '',
    year            INTEGER,
    venue           TEXT    NOT NULL DEFAULT '',
    doi             TEXT,
    paper_type      TEXT,
    status          TEXT    NOT NULL DEFAULT 'inbox'
                    CHECK (status IN ('inbox', 'library', 'archived')),
    primary_category TEXT,
    read_status     TEXT    NOT NULL DEFAULT 'unread',
    importance      TEXT    NOT NULL DEFAULT 'reference',
    file_path       TEXT    NOT NULL UNIQUE,
    file_sha256     TEXT    UNIQUE,
    file_size       INTEGER,
    page_count      INTEGER NOT NULL DEFAULT 0,
    text_status     TEXT    NOT NULL DEFAULT '',
    added_at        TEXT    NOT NULL,
    updated_at      TEXT    NOT NULL,
    classified_at   TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_papers_doi
    ON papers(doi) WHERE doi IS NOT NULL AND doi <> '';
CREATE INDEX IF NOT EXISTS idx_papers_category ON papers(primary_category);
CREATE INDEX IF NOT EXISTS idx_papers_status ON papers(status);
CREATE INDEX IF NOT EXISTS idx_papers_year ON papers(year);

CREATE TABLE IF NOT EXISTS paper_tags (
    paper_id INTEGER NOT NULL REFERENCES papers(paper_id) ON DELETE CASCADE,
    tag_type TEXT    NOT NULL,
    tag      TEXT    NOT NULL,
    PRIMARY KEY (paper_id, tag_type, tag)
);
CREATE INDEX IF NOT EXISTS idx_tags_lookup ON paper_tags(tag, tag_type);

CREATE TABLE IF NOT EXISTS paper_pages (
    paper_id INTEGER NOT NULL REFERENCES papers(paper_id) ON DELETE CASCADE,
    page_no  INTEGER NOT NULL,
    text     TEXT    NOT NULL,
    PRIMARY KEY (paper_id, page_no)
);

-- rowid is always papers.paper_id. Contentful FTS table = simple, portable deletes.
CREATE VIRTUAL TABLE IF NOT EXISTS papers_fts USING fts5(
    title,
    abstract,
    authors,
    venue,
    tags,
    notes,
    fulltext,
    tokenize='porter unicode61 remove_diacritics 2'
);

-- Cached leaf-category embeddings (optional semantic prefilter). Vectors are
-- stored as little-endian float32 BLOBs; the key includes the embedding model
-- id and a taxonomy content hash so switching either invalidates the cache.
CREATE TABLE IF NOT EXISTS embedding_cache (
    kind         TEXT NOT NULL,
    code         TEXT NOT NULL,
    model_id     TEXT NOT NULL,
    taxonomy_hash TEXT NOT NULL,
    text_hash    TEXT NOT NULL,
    dim          INTEGER NOT NULL,
    vector       BLOB NOT NULL,
    created_at   TEXT NOT NULL,
    PRIMARY KEY (kind, code, model_id, taxonomy_hash)
);

-- Small persistent cache for AI outputs (translation snippets, glossary
-- explanations). Keyed by scope + content hash + mode + LLM model id so a
-- model switch naturally misses; capped per scope by the writer.
CREATE TABLE IF NOT EXISTS ai_cache (
    scope      TEXT NOT NULL,
    text_hash  TEXT NOT NULL,
    mode       TEXT NOT NULL DEFAULT '',
    model_id   TEXT NOT NULL,
    value      TEXT NOT NULL,
    meta_json  TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    PRIMARY KEY (scope, text_hash, mode, model_id)
);
CREATE INDEX IF NOT EXISTS idx_ai_cache_scope_created
    ON ai_cache(scope, created_at);

-- Persistent short explanations / manual corrections for glossary terms.
-- Generated once and kept forever; never regenerated on dialog open.
CREATE TABLE IF NOT EXISTS glossary_notes (
    abbr          TEXT PRIMARY KEY,
    full_override TEXT NOT NULL DEFAULT '',
    explanation   TEXT NOT NULL DEFAULT '',
    source        TEXT NOT NULL DEFAULT 'auto',
    updated_at    TEXT NOT NULL
);
"""


def connect(db_path: str | Path) -> sqlite3.Connection:
    db_path = Path(db_path)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 10000")
    return conn


def init_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(SCHEMA)
    conn.execute("PRAGMA journal_mode = WAL")
    conn.commit()
