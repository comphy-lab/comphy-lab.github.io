#!/usr/bin/env python3
"""Validate a public CoMPhy search index without logging its contents.

Usage: validate-search-index.py INDEX [BLOG_SITEMAP]

Every blogs.comphy-lab.org entry must point at a page the live Quartz site
publishes. When BLOG_SITEMAP (the site's sitemap.xml) is given, an entry
whose page is not listed there is rejected: drafts (`publish: false`) and
Quartz-ignored folders 404 on the blog and must not ship their text here.
Without it, only the static path denylist below applies.
"""
import json
import re
from pathlib import Path, PurePosixPath
import sys
from urllib.parse import unquote, urlsplit
import xml.etree.ElementTree as ET

ALLOWED_HOSTS = {"comphy-lab.org", "blogs.comphy-lab.org"}
BLOG_HOST = "blogs.comphy-lab.org"
MAX_BYTES = 20 * 1024 * 1024
MAX_SITEMAP_BYTES = 2 * 1024 * 1024
SITEMAP_NS = "{http://www.sitemaps.org/schemas/sitemap/0.9}"

# Mirrors the folder/file entries of `ignorePatterns` in the blog's
# _quartz/quartz.config.yaml plus the lab's internal-note prefixes.
BLOG_DENIED_PARTS = {
    "_quartz", "_scripts", "docs", ".github", ".pandoc", ".obsidian",
    ".trash", "private", "templates", "readme", "agents", "claude",
    "private-todo-blog-public",
}
# Internal-note prefixes, matched like the browser filter: the prefix must
# end the path part or be followed by "-" or "_" (e.g. Private-notes).
BLOG_DENIED_PREFIX_RE = re.compile(
    r"^(?:private|0_todo|admin|medical|personal)(?:[-_]|$)", re.IGNORECASE
)


def blog_page_key(path):
    """Normalise a blog URL path to the slug Quartz lists in its sitemap."""
    slug = unquote(path).strip("/")
    if slug == "index" or slug.endswith("/index"):
        slug = slug[: -len("index")].rstrip("/")
    return slug


def is_denied_blog_path(path):
    parts = PurePosixPath(unquote(path)).parts
    return any(part.casefold().removesuffix(".md") in BLOG_DENIED_PARTS
               or BLOG_DENIED_PREFIX_RE.match(part)
               for part in parts if part != "/")


def load_published_blog_pages(path):
    if (path.is_symlink() or not path.is_file()
            or path.stat().st_size > MAX_SITEMAP_BYTES):
        raise ValueError("Invalid sitemap file or size")
    text = path.read_text(encoding="utf-8")
    if "<!DOCTYPE" in text or "<!ENTITY" in text:
        raise ValueError("Sitemap must not declare a DTD")
    pages = set()
    for loc in ET.fromstring(text).iter(f"{SITEMAP_NS}loc"):
        parsed = urlsplit((loc.text or "").strip())
        if parsed.scheme == "https" and parsed.netloc == BLOG_HOST:
            pages.add(blog_page_key(parsed.path))
    if len(pages) < 10:
        raise ValueError("Sitemap lists too few published pages")
    return pages


def is_trusted_url(value, published_blog_pages=None):
    if (not isinstance(value, str) or not value.startswith("https://")
            or value != value.strip() or "\\" in value
            or any(ord(char) < 32 or ord(char) == 127 for char in value)):
        return False
    try:
        parsed = urlsplit(value)
    except ValueError:
        return False
    if parsed.scheme != "https" or parsed.netloc not in ALLOWED_HOSTS:
        return False
    if parsed.netloc != BLOG_HOST:
        return True
    if is_denied_blog_path(parsed.path):
        return False
    return (published_blog_pages is None
            or blog_page_key(parsed.path) in published_blog_pages)


def reject_constant(_name):
    raise ValueError("Non-standard JSON constant")


def is_optional(value, kind):
    return value is None or (isinstance(value, kind)
                             and not isinstance(value, bool))


def validate(path, published_blog_pages=None):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_BYTES:
        raise ValueError("Invalid file or size")
    data = json.loads(path.read_text(encoding="utf-8"),
                      parse_constant=reject_constant)
    if not isinstance(data, list):
        raise ValueError("Expected a list")
    for entry in data:
        if (not isinstance(entry, dict)
                or not is_trusted_url(entry.get("url"), published_blog_pages)
                or not isinstance(entry.get("title"), str)
                or not isinstance(entry.get("content"), str)
                or not is_optional(entry.get("excerpt"), str)
                or not is_optional(entry.get("type"), str)
                or not is_optional(entry.get("priority"), (int, float))
                or not is_optional(entry.get("tags"), list)
                or not all(isinstance(tag, str)
                           for tag in entry.get("tags") or [])):
            raise ValueError("Invalid search-index entry")


if __name__ == "__main__":
    try:
        pages = None
        if len(sys.argv) > 2:
            pages = load_published_blog_pages(Path(sys.argv[2]))
        validate(Path(sys.argv[1]), pages)
    except (IndexError, OSError, RecursionError, ValueError, ET.ParseError):
        sys.exit("Search index rejected; no contents were logged.")
