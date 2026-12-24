"""Command-line interface for BioLit."""

from __future__ import annotations

import argparse
import json
import os
import secrets
import sys
from pathlib import Path
from typing import Any, Sequence

from . import __version__
from .constants import IMPORTANCE, PAPER_TYPES, READ_STATUS
from .service import BioLit, parse_tag_spec
from .taxonomy import TaxonomyError


def _default_taxonomy() -> str | None:
    env = os.environ.get("BIOLIT_TAXONOMY")
    if env:
        return env
    candidates = [
        Path.cwd() / "taxonomy.yaml",
        Path(__file__).resolve().parent / "taxonomy.yaml",
        Path(__file__).resolve().parents[2] / "taxonomy.yaml",
    ]
    for candidate in candidates:
        if candidate.exists():
            return str(candidate)
    return None


def _add_metadata_args(p: argparse.ArgumentParser) -> None:
    p.add_argument("--title", default=None, help="论文标题（覆盖自动提取）")
    p.add_argument("--authors", default=None, help="作者，用分号分隔，如 'Zhang San; Li Si'")
    p.add_argument("--year", type=int, default=None, help="发表年份，如 2024")
    p.add_argument("--venue", default=None, help="期刊/会议/预印本来源")
    p.add_argument("--doi", default=None, help="DOI（自动规范化；update 时传空字符串可清除）")
    p.add_argument("--abstract", default=None, help="摘要")
    p.add_argument("--paper-type", choices=PAPER_TYPES, default=None, help="论文类型")
    p.add_argument("--read-status", choices=READ_STATUS, default=None, help="阅读状态")
    p.add_argument("--importance", choices=IMPORTANCE, default=None, help="重要度")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="biolit",
        description="BioLit：按主题多层分区的个人生物科学论文库（本地优先，可远程 MCP 访问）。",
    )
    parser.add_argument("--version", action="version", version=f"biolit {__version__}")
    parser.add_argument(
        "--data-dir",
        default=os.environ.get("BIOLIT_DATA_DIR") or str(Path.cwd() / "data"),
        help="论文库数据目录（默认 $BIOLIT_DATA_DIR 或 ./data）",
    )
    parser.add_argument(
        "--taxonomy",
        default=_default_taxonomy(),
        help="taxonomy.yaml 路径（默认 $BIOLIT_TAXONOMY 或项目根目录）",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("init", help="初始化数据目录、数据库与分类文件夹")
    p.add_argument("--no-folders", action="store_true", help="只建基础目录，不预先创建全部主题文件夹")

    sub.add_parser("scan", help="扫描 00_inbox 中的 PDF，抽取元数据与全文（不归类）")

    p = sub.add_parser("classify", help="给论文指定主分区（叶子分类），移动到对应文件夹并加入正式库")
    p.add_argument("uid", help="论文编号，如 BL-000001")
    p.add_argument("--primary", required=True, help="主分区叶子代码，如 06.04.03；运行 biolit tree 查看")
    p.add_argument("--tag", action="append", default=None, dest="tags", help="添加标签 type:value，可重复，如 --tag method:单细胞测序")
    _add_metadata_args(p)

    p = sub.add_parser("update", help="修改元数据、阅读状态、重要度或标签")
    p.add_argument("uid")
    _add_metadata_args(p)
    p.add_argument("--add-tag", action="append", default=None, help="添加标签 type:value，可重复")
    p.add_argument("--remove-tag", action="append", default=None, help="移除标签 type:value 或仅值，可重复")

    p = sub.add_parser("archive", help="把论文移入 90_archive 归档（不再出现在默认检索中）")
    p.add_argument("uid")

    p = sub.add_parser("reindex", help="重建全文索引（手改笔记或 PDF 后可运行）")
    p.add_argument("uid", nargs="?", default=None)

    p = sub.add_parser("search", help="命令行检索论文")
    p.add_argument("query", nargs="?", default="", help="英文关键词 / 引号短语；省略则按过滤条件浏览")
    p.add_argument("--category", default=None)
    p.add_argument("--tag", action="append", default=None, dest="tags")
    p.add_argument("--year-from", type=int, default=None)
    p.add_argument("--year-to", type=int, default=None)
    p.add_argument("--author", default=None)
    p.add_argument("--paper-type", choices=PAPER_TYPES, default=None)
    p.add_argument("--read-status", choices=READ_STATUS, default=None)
    p.add_argument("--match-mode", choices=("all", "any"), default="all")
    p.add_argument("--limit", type=int, default=10)
    p.add_argument("--offset", type=int, default=0)
    p.add_argument("--json", action="store_true", help="输出完整 JSON")

    p = sub.add_parser("show", help="显示单篇论文的完整元数据（JSON）")
    p.add_argument("identifier", help="paper_uid 或 DOI")

    p = sub.add_parser("tree", help="显示主题分类树与每个分支的论文数")
    p.add_argument("--domain", default=None, help="只显示某个分支，如 01 或 06.04")
    p.add_argument("--no-counts", action="store_true", help="不统计论文数")

    sub.add_parser("stats", help="显示论文库统计（JSON）")

    p = sub.add_parser("inbox", help="查看待分类论文")
    p.add_argument("--limit", type=int, default=30)

    p = sub.add_parser("serve", help="启动 MCP 服务（stdio 或 Streamable HTTP）")
    p.add_argument("--transport", choices=("stdio", "http"), default="stdio")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8765)

    sub.add_parser("token", help="生成一个随机 Bearer Token，用于 BIOLIT_HTTP_TOKEN")
    return parser


def _print_json(data: Any) -> None:
    print(json.dumps(data, ensure_ascii=False, indent=2))


def _render_search(result: dict[str, Any]) -> None:
    total = result["total"]
    shown = len(result["results"])
    print(f"共 {total} 篇匹配，显示 {shown} 篇（offset={result['offset']}）。")
    if result.get("note"):
        print(f"注意：{result['note']}")
    for i, item in enumerate(result["results"], start=result["offset"] + 1):
        authors = ", ".join(item.get("authors") or []) or "作者未知"
        year = item.get("year") or "年份未知"
        cat = item["primary_category"]["path_label"] if item.get("primary_category") else "未分类"
        print(f"\n{i}. {item['paper_uid']} | {year} | {item['title']}")
        print(f"   作者：{authors}")
        if item.get("venue"):
            print(f"   来源：{item['venue']}")
        print(f"   主分区：{cat}")
        flat_tags = [f"{k}:{v}" for k, values in (item.get("tags") or {}).items() for v in values]
        if flat_tags:
            print("   标签：" + "；".join(flat_tags))
        if item.get("snippet"):
            print("   片段：" + " ".join(str(item["snippet"]).split()))


def _render_tree(nodes: list[dict[str, Any]], with_counts: bool) -> None:
    def walk(node: dict[str, Any], depth: int) -> None:
        count = f"  [{node['papers']}]" if with_counts else ""
        print("  " * depth + f"{node['code']}  {node['name']}{count}")
        if node.get("description") and depth <= 1:
            print("  " * (depth + 1) + f"— {node['description']}")
        for child in node.get("children", []):
            walk(child, depth + 1)

    for node in nodes:
        walk(node, 0)


def _dispatch(args: argparse.Namespace) -> int:
    taxonomy = args.taxonomy
    if not taxonomy:
        print("错误：找不到 taxonomy.yaml；请用 --taxonomy 或环境变量 BIOLIT_TAXONOMY 指定。", file=sys.stderr)
        return 2
    svc = BioLit(args.data_dir, taxonomy)
    cmd = args.command

    if cmd == "init":
        summary = svc.init(materialize=not args.no_folders)
        print("BioLit 初始化完成：")
        print(f"  数据目录：{summary['data_dir']}")
        print(f"  数据库：{summary['database']}")
        print(f"  分类树：{summary['taxonomy']}")
        print(f"  顶级领域 {summary['domains']} 个，分类节点 {summary['categories_total']} 个，其中叶子 {summary['leaf_categories']} 个")
        if summary["folders_materialized"]:
            print(f"  已创建/确认 {summary['folders_materialized']} 个主题文件夹")
        return 0

    if cmd == "scan":
        events = svc.scan_inbox()
        if not events:
            print("00_inbox 中没有找到 PDF。把论文 PDF 放进 00_inbox 后重新运行 biolit scan。")
            return 0
        for event in events:
            action = event["action"]
            if action in ("added", "refreshed"):
                status = "正文可读" if event.get("text_status") == "ok" else f"文本状态={event.get('text_status')}"
                print(f"[{action}] {event['paper_uid']}  {event['file']}  ({event.get('pages', 0)} 页, {status})")
                print(f"         候选标题：{event.get('title', '')}")
                if event.get("doi"):
                    print(f"         候选 DOI：{event['doi']}")
            elif action == "skipped":
                print(f"[skipped:{event.get('reason')}] {event.get('file')} -> {event.get('paper_uid', '')}")
            else:
                print(f"[error] {event.get('file')}: {event.get('error')}")
        print("\n下一步：用 biolit inbox 查看待分类候选，再运行 biolit classify <uid> --primary <叶子代码> [--tag ...]。")
        return 1 if any(e["action"] == "error" for e in events) else 0

    if cmd == "classify":
        result = svc.classify(
            args.uid,
            args.primary,
            tags=args.tags,
            title=args.title,
            authors=args.authors,
            year=args.year,
            venue=args.venue,
            doi=args.doi,
            abstract=args.abstract,
            paper_type=args.paper_type,
            read_status=args.read_status,
            importance=args.importance,
        )
        cat = result["primary_category"]
        print(f"已归类 {result['paper_uid']} -> {cat['code']} {cat['name']}")
        print(f"主题路径：{cat['path_label']}")
        print(f"文件夹：{result['folder']}")
        if result["tags_added"]:
            print("新增标签：" + "；".join(result["tags_added"]))
        return 0

    if cmd == "update":
        result = svc.update(
            args.uid,
            title=args.title,
            authors=args.authors,
            abstract=args.abstract,
            year=args.year,
            venue=args.venue,
            doi=args.doi,
            paper_type=args.paper_type,
            read_status=args.read_status,
            importance=args.importance,
            add_tags=args.add_tag,
            remove_tags=args.remove_tag,
        )
        print(f"已更新 {result['paper_uid']}。")
        if result["tags_added"]:
            print("新增标签：" + "；".join(result["tags_added"]))
        return 0

    if cmd == "archive":
        result = svc.archive(args.uid)
        print(f"{result['action']} {result['paper_uid']}" + (f" -> {result.get('archived_to')}" if result.get("archived_to") else ""))
        return 0

    if cmd == "reindex":
        result = svc.reindex(args.uid)
        print(f"已重建 {result['papers_reindexed']} 篇论文的索引。")
        return 0

    if cmd == "search":
        result = svc.search(
            args.query,
            category=args.category,
            tags=args.tags,
            year_from=args.year_from,
            year_to=args.year_to,
            author=args.author,
            paper_type=args.paper_type,
            read_status=args.read_status,
            limit=args.limit,
            offset=args.offset,
            match_mode=args.match_mode,
        )
        if args.json:
            _print_json(result)
        else:
            _render_search(result)
        return 0

    if cmd == "show":
        _print_json(svc.get_paper(args.identifier))
        return 0

    if cmd == "tree":
        result = svc.list_categories(domain=args.domain, with_counts=not args.no_counts)
        print(result["taxonomy_title"] + f"（version {result['version']}）")
        _render_tree(result["nodes"], with_counts=not args.no_counts)
        return 0

    if cmd == "stats":
        _print_json(svc.stats())
        return 0

    if cmd == "inbox":
        result = svc.list_inbox(limit=args.limit)
        if not result["items"]:
            print("00_inbox 中没有待分类论文。")
            return 0
        print(f"待分类 {result['total_inbox']} 篇，显示 {result['returned']} 篇：")
        for item in result["items"]:
            print(f"\n{item['paper_uid']} | {item['title']} | {item['page_count']} 页 | text_status={item['text_status']}")
            if item.get("doi"):
                print(f"  DOI: {item['doi']}")
            print(f"  文件: {item['files']['pdf']}")
            if item.get("abstract_excerpt"):
                print("  摘要片段: " + " ".join(item["abstract_excerpt"].split())[:300])
        return 0

    if cmd == "token":
        print(secrets.token_urlsafe(32))
        return 0

    if cmd == "serve":
        from .mcp_server import build_server, create_http_app

        mcp = build_server(args.data_dir, taxonomy)
        if args.transport == "stdio":
            # Never write logs to stdout: it is the MCP JSON-RPC channel.
            print("BioLit MCP stdio server starting…", file=sys.stderr)
            mcp.run(transport="stdio")
            return 0

        token = os.environ.get("BIOLIT_HTTP_TOKEN", "").strip()
        if len(token) < 24:
            print("错误：远程 HTTP 模式需要环境变量 BIOLIT_HTTP_TOKEN（至少 24 个字符）。", file=sys.stderr)
            print("可运行 `biolit token` 生成，然后设置为 BIOLIT_HTTP_TOKEN。", file=sys.stderr)
            return 2
        allowed_hosts = [h.strip() for h in os.environ.get("BIOLIT_ALLOWED_HOSTS", "").split(",") if h.strip()]
        allowed_origins = [o.strip() for o in os.environ.get("BIOLIT_ALLOWED_ORIGINS", "").split(",") if o.strip()]
        loopback = {"127.0.0.1", "localhost", "::1"}
        if args.host not in loopback and not allowed_hosts:
            print(
                "错误：绑定非本机地址时必须设置 BIOLIT_ALLOWED_HOSTS（逗号分隔的公网域名，如 library.example.com），"
                "用于 DNS 重绑定防护；并请通过 HTTPS 反向代理对外提供服务。",
                file=sys.stderr,
            )
            return 2
        import uvicorn

        app = create_http_app(
            mcp,
            token,
            host=args.host,
            allowed_hosts=allowed_hosts or None,
            allowed_origins=allowed_origins or None,
        )
        print(f"BioLit MCP Streamable HTTP: http://{args.host}:{args.port}/mcp (health: /healthz)", file=sys.stderr)
        uvicorn.run(app, host=args.host, port=args.port, log_level=os.environ.get("BIOLIT_LOG_LEVEL", "info"))
        return 0

    print(f"未知命令：{cmd}", file=sys.stderr)
    return 2


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return _dispatch(args)
    except (ValueError, TaxonomyError, FileNotFoundError, OSError) as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
