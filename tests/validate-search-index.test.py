import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location(
    "validate_search_index", ROOT / ".github/scripts/validate-search-index.py"
)
validator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(validator)

PUBLISHED = [
    "0_README",
    "Blog/2025-visual-pdes",
    "Blog/2025-Curvature-Inversion-in-Laser%E2%80%91Struck-Droplets",
    "Lecture-Notes/Intro-Soft-Matter/",
    "_AtomicNotes/What-is-electric-field-flux",
    "Talks/Seminar-Singularities",
    "Talks/Seminar-Drosophila-continuum-mechanics",
    "Lecture-Notes/Gauss-law-of-Electrostatics",
    "_AtomicNotes/Virial-identity",
    "_AtomicNotes/r-2-parity",
    "",
]


def entry(url):
    return {"title": "t", "content": "c", "url": url}


class ValidateSearchIndexTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        locs = "".join(
            f"<url><loc>https://blogs.comphy-lab.org/{slug}</loc></url>"
            for slug in PUBLISHED
        )
        sitemap = self.dir / "sitemap.xml"
        sitemap.write_text(
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
            f"{locs}</urlset>",
            encoding="utf-8",
        )
        self.pages = validator.load_published_blog_pages(sitemap)

    def tearDown(self):
        self.tmp.cleanup()

    def check(self, urls, pages="default"):
        index = self.dir / "search_db.json"
        index.write_text(json.dumps([entry(url) for url in urls]))
        validator.validate(index, self.pages if pages == "default" else pages)

    def test_accepts_published_blog_pages_and_main_site(self):
        self.check([
            "https://comphy-lab.org/research/#1",
            "https://blogs.comphy-lab.org/0_README/#intro",
            "https://blogs.comphy-lab.org/Blog/2025-visual-pdes/",
            "https://blogs.comphy-lab.org/Blog/"
            "2025-Curvature-Inversion-in-Laser‑Struck-Droplets/#tldr",
            "https://blogs.comphy-lab.org/Lecture-Notes/Intro-Soft-Matter/index/",
            "https://blogs.comphy-lab.org/_AtomicNotes/"
            "What-is-electric-field-flux?/",
        ])

    def test_rejects_unpublished_blog_page(self):
        with self.assertRaises(ValueError):
            self.check(["https://blogs.comphy-lab.org/Blog/2099-Draft/#a"])

    def test_rejects_quartz_ignored_folders_even_without_sitemap(self):
        for path in ("docs/publishing/", "_quartz/x/", "private/x/",
                     "templates/x/", "README/", "Admin/note/",
                     "Private-notes/", "private_x/", "0_ToDo-list/",
                     "Blog/Personal/"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                self.check([f"https://blogs.comphy-lab.org/{path}"], None)

    def test_rejects_untrusted_hosts(self):
        with self.assertRaises(ValueError):
            self.check(["https://example.org/Blog/2025-visual-pdes/"])

    def test_sitemap_with_dtd_or_too_few_pages_is_refused(self):
        bad = self.dir / "bad.xml"
        bad.write_text('<!DOCTYPE x [<!ENTITY a "b">]><urlset/>')
        with self.assertRaises(ValueError):
            validator.load_published_blog_pages(bad)
        empty = self.dir / "empty.xml"
        empty.write_text(
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"/>'
        )
        with self.assertRaises(ValueError):
            validator.load_published_blog_pages(empty)

    def test_committed_index_passes_static_denylist(self):
        validator.validate(ROOT / "assets/js/search_db.json")


if __name__ == "__main__":
    unittest.main()
