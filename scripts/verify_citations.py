"""Check every DOI in src/shared/references.json against Crossref.

Flags references whose Crossref title does not resemble the stored title, and
lists URL-only references that need manual checking.

    python3 scripts/verify_citations.py
"""
import difflib
import re
import json
import pathlib
import sys
import urllib.parse
import urllib.request

REFS = pathlib.Path(__file__).resolve().parent.parent / "src" / "shared" / "references.json"


def crossref(doi: str) -> dict | None:
    url = "https://api.crossref.org/works/" + urllib.parse.quote(doi)
    req = urllib.request.Request(url, headers={"User-Agent": "epi-causal-tools-citation-check/0.1"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.load(r)["message"]
    except Exception as e:  # noqa: BLE001
        print(f"  ! request failed: {e}")
        return None


def norm(s: str) -> str:
    s = re.sub(r"<[^>]+>", "", s)  # Crossref titles may contain JATS/HTML markup
    return " ".join("".join(c.lower() if c.isalnum() else " " for c in s).split())


def main() -> int:
    refs = json.loads(REFS.read_text())
    bad = 0
    for key, ref in sorted(refs.items()):
        doi = ref.get("doi")
        if not doi:
            print(f"[manual] {key}: {ref.get('url', 'no DOI/URL')}")
            continue
        msg = crossref(doi)
        if msg is None:
            bad += 1
            print(f"[FAIL]   {key}: DOI {doi} not resolved")
            continue
        title = " ".join(msg.get("title", [""]))
        year = (msg.get("issued", {}).get("date-parts") or [[None]])[0][0]
        sim = difflib.SequenceMatcher(None, norm(title), norm(ref["title"])).ratio()
        a, b = norm(title), norm(ref["title"])
        status = "ok" if sim > 0.8 or (a and b.startswith(a)) else "CHECK"
        if status != "ok":
            bad += 1
        print(f"[{status:6}] {key}: sim={sim:.2f} year={year} (stored {ref['year']}) | {title[:90]}")
    print(f"\n{bad} reference(s) need attention")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
