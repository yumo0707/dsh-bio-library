"""MCP server exposing the paper library as read-only tools.

Uses the official MCP Python SDK (v2, ``MCPServer``): stdio for local hosts
such as DSH, and Streamable HTTP (stateless, JSON responses) for remote hosts.
"""

from __future__ import annotations

import hmac
from typing import Any

from mcp.server.mcpserver import MCPServer
from mcp.server.transport_security import TransportSecuritySettings

from . import __version__
from .service import BioLit

INSTRUCTIONS = (
    "BioLit 是用户的个人生物科学论文库（只读）。"
    "用户用中文提问时，先把问题转成精准的英文关键词（可给同义词）再调用 search_papers；"
    "可按分类代码（先 list_categories）、标签（如 method:cryo-EM、disease:白血病）、年份、作者、论文类型过滤。"
    "search_papers 默认要求所有词都匹配，若为 0 会自动放宽为任一词，并在 note 中说明。"
    "用 get_paper 查看摘要、主分区、标签、阅读状态；需要原文证据时用 read_paper 按页阅读，"
    "并在回答中给出 paper_uid 与页码。read_paper 一次最多返回 30000 字符；"
    "若 has_more=true，用返回的 next_page 与 next_start_offset 继续读取。"
    "files.pdf/note 是服务器上的相对路径，不能假定本地可打开；用户笔记用 read_note 读取。"
    "MCP 工具是只读的，不能新增、分类或修改论文；这些操作由用户在服务器上用 biolit CLI 完成。"
    "不要编造检索结果；检索不到时明确说明。"
)

TOOL_SEARCH = (
    "检索论文库（元数据 + 抽取的英文全文 + 标签 + 笔记）。"
    "query 建议用英文关键词，可加双引号做短语匹配；返回按相关度排序的结果与命中片段。"
    "其它参数是精确/范围过滤条件，多个条件之间是 AND。"
    "query 为空时按结构化过滤列出结果（按年份新到旧）。"
)

TOOL_LIST = (
    "列出论文库中的论文（不做全文相关度排序），适合按主题分区、标签、阅读状态或年份浏览。"
    "可用 list_categories 先获取分类代码；sort 可选 newest / added / title。"
)

TOOL_CATEGORIES = (
    "返回主题分类树（代码、名称、层级、描述）。传 domain 可只看某个分支，如 '01' 或 '06.04'。"
    "with_counts=true 时附带每个分支下已入库论文数。"
)


def build_server(data_dir: str, taxonomy_path: str) -> MCPServer:
    svc = BioLit(data_dir, taxonomy_path)
    svc.ensure_ready()

    mcp = MCPServer(
        name="biolit",
        title="BioLit — personal biology paper library",
        description="Taxonomy-driven personal paper library: search, browse and read papers with page-level citations.",
        version=__version__,
        instructions=INSTRUCTIONS,
    )

    @mcp.tool(name="search_papers", description=TOOL_SEARCH)
    def search_papers(
        query: str = "",
        category: str | None = None,
        tags: list[str] | None = None,
        year_from: int | None = None,
        year_to: int | None = None,
        author: str | None = None,
        paper_type: str | None = None,
        read_status: str | None = None,
        limit: int = 10,
        offset: int = 0,
        match_mode: str = "all",
    ) -> dict[str, Any]:
        """Full-text/metadata search.

        Args:
            query: English keywords or quoted phrases; empty = filter-only browse.
            category: Taxonomy code prefix, e.g. '06' or '06.04' (includes descendants).
            tags: Tags that must all be present, e.g. ['method:冷冻电镜', 'disease:白血病'].
            year_from: Minimum publication year.
            year_to: Maximum publication year.
            author: Case-insensitive substring of the authors field.
            paper_type: review/research/method/protocol/dataset/software/benchmark/theory/clinical_trial/case_report/perspective/other.
            read_status: unread/skimming/close_reading/noted/reproduced.
            limit: Max results, 1-50 (default 10).
            offset: Pagination offset.
            match_mode: 'all' (default) requires every term; 'any' allows any term.
        """
        return svc.search(
            query,
            category=category,
            tags=tags,
            year_from=year_from,
            year_to=year_to,
            author=author,
            paper_type=paper_type,
            read_status=read_status,
            limit=limit,
            offset=offset,
            match_mode=match_mode,
        )

    @mcp.tool(name="get_paper", description="获取单篇论文的完整元数据、摘要、主题路径、标签、阅读状态与文件信息。identifier 可以是 paper_uid（如 BL-000001）或 DOI。")
    def get_paper(identifier: str) -> dict[str, Any]:
        """Get one paper's full metadata and abstract by paper_uid or DOI."""
        return svc.get_paper(identifier)

    @mcp.tool(name="read_paper", description="按页读取论文全文文本（来自 PDF 抽取）。默认从第 1 页读起，最多返回 max_chars 字符；若 has_more=true，按返回的 next_page / next_start_offset 继续读取。没有可读文本时返回 error。")
    def read_paper(
        paper_uid: str,
        page_from: int = 1,
        page_to: int | None = None,
        max_chars: int = 12000,
        start_offset: int = 0,
    ) -> dict[str, Any]:
        """Read extracted page text.

        Args:
            paper_uid: Paper UID such as BL-000001 (DOI also accepted).
            page_from: First page number (1-based).
            page_to: Last page number; omitted = as many as fit in max_chars.
            max_chars: Character budget for this call, 500-30000 (default 12000).
            start_offset: Character offset inside page_from, for continuation of a truncated page.
        """
        return svc.read_paper(
            paper_uid,
            page_from=page_from,
            page_to=page_to,
            max_chars=max_chars,
            start_offset=start_offset,
        )

    @mcp.tool(name="list_papers", description=TOOL_LIST)
    def list_papers(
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
        """Browse library papers with filters.

        Args:
            category: Taxonomy code prefix, e.g. '06.04'.
            tag: One required tag, e.g. 'disease:白血病' or 'CRISPR'.
            read_status: unread/skimming/close_reading/noted/reproduced.
            importance: core/important/reference/archive.
            paper_type: Type of paper (review, method, dataset, ...).
            year_from: Minimum year.
            year_to: Maximum year.
            limit: Page size, 1-100 (default 20).
            offset: Pagination offset.
            sort: 'newest', 'added' or 'title'.
        """
        return svc.list_papers(
            category=category,
            tag=tag,
            read_status=read_status,
            importance=importance,
            paper_type=paper_type,
            year_from=year_from,
            year_to=year_to,
            limit=limit,
            offset=offset,
            sort=sort,
        )

    @mcp.tool(name="list_categories", description=TOOL_CATEGORIES)
    def list_categories(domain: str | None = None, with_counts: bool = True) -> dict[str, Any]:
        """Return the taxonomy tree, optionally for one subtree and with paper counts."""
        return svc.list_categories(domain=domain, with_counts=with_counts)

    @mcp.tool(name="library_stats", description="论文库总览：各状态数量、七个领域的论文数、阅读状态、论文类型、可读全文覆盖率与分类树规模。")
    def library_stats() -> dict[str, Any]:
        """Return aggregate counts for the library."""
        return svc.stats()

    @mcp.tool(name="list_inbox", description="列出已扫描但尚未分类的待入库论文（00_inbox），附候选标题、DOI、摘要片段与文本提取状态，供确定主分区和标签。")
    def list_inbox(limit: int = 30) -> dict[str, Any]:
        """List inbox papers waiting for classification."""
        return svc.list_inbox(limit=limit)

    @mcp.tool(name="read_note", description="读取某篇论文的 Markdown 阅读笔记（与 PDF 同目录的 <paper_uid>.md）。")
    def read_note(paper_uid: str) -> dict[str, Any]:
        """Read the Markdown reading note beside a paper, if present."""
        return svc.read_note(paper_uid)

    return mcp


class BearerAuthMiddleware:
    """Pure-ASGI bearer-token guard + unauthenticated /healthz."""

    def __init__(self, app: Any, token: str):
        self.app = app
        self.token = token

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "")
        if path == "/healthz" and scope.get("method") == "GET":
            await self._json(send, 200, {"status": "ok", "service": "biolit"})
            return
        auth = ""
        for key, value in scope.get("headers", []):
            if key.lower() == b"authorization":
                auth = value.decode("latin-1")
                break
        expected = f"Bearer {self.token}"
        if not self.token or not hmac.compare_digest(auth.encode("utf-8"), expected.encode("utf-8")):
            await self._json(
                send,
                401,
                {"error": "unauthorized", "message": "Provide Authorization: Bearer <BIOLIT_HTTP_TOKEN>."},
                extra_headers=[(b"www-authenticate", b"Bearer")],
            )
            return
        await self.app(scope, receive, send)

    @staticmethod
    async def _json(send: Any, status: int, body: dict[str, Any], extra_headers: list[tuple[bytes, bytes]] | None = None) -> None:
        import json

        payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers = [
            (b"content-type", b"application/json; charset=utf-8"),
            (b"content-length", str(len(payload)).encode("ascii")),
            *(extra_headers or []),
        ]
        await send({"type": "http.response.start", "status": status, "headers": headers})
        await send({"type": "http.response.body", "body": payload})


def create_http_app(
    mcp: MCPServer,
    token: str,
    *,
    host: str = "127.0.0.1",
    allowed_hosts: list[str] | None = None,
    allowed_origins: list[str] | None = None,
) -> Any:
    """Build the Streamable HTTP app wrapped with bearer-token auth."""
    if allowed_hosts:
        security = TransportSecuritySettings(
            enable_dns_rebinding_protection=True,
            allowed_hosts=list(allowed_hosts),
            allowed_origins=list(allowed_origins or []),
            validate_host=True,
            validate_origin=True,
        )
    else:
        # Without an explicit allow-list, rely on the bearer token and TLS.
        security = TransportSecuritySettings(enable_dns_rebinding_protection=False)
    app = mcp.streamable_http_app(
        streamable_http_path="/mcp",
        stateless_http=True,
        json_response=True,
        transport_security=security,
        host=host,
    )
    return BearerAuthMiddleware(app, token)
