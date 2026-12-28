"""Build and verify the offline distribution using Python 3.10+ and Node 18+."""

import hashlib
import json
import re
import subprocess
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / "dist"
HTML = "Local-RAG-Studio.html"


def build() -> None:
    version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError("Expected a numeric version")
    folder = "Local-RAG-Studio-" + version
    subprocess.run(["node", "scripts/package.cjs"], cwd=ROOT, check=True)
    files = {HTML: (OUTPUT / HTML).read_bytes()}
    for name in (
        "LICENSE",
        "README.md",
        "docs/zh.md",
        "docs/retrieval.md",
        f"docs/releases/v{version}.md",
        "examples/hits.jsonl",
        "examples/discovery.jsonl",
        "examples/sitemaps.jsonl",
        "examples/pdf-passages.jsonl",
        "examples/ocr-passages.jsonl",
        "examples/decimal-passages.jsonl",
    ):
        # Keep the allowlist explicit. No other files from dist or the user's
        # directories may enter the archive, even on subsequent builds.
        files[name] = (ROOT / name).read_text(encoding="utf-8").encode("utf-8")

    for name in ("examples/OCR-Decimal.pdf", "examples/OCR-Observations.pdf"):
        files[name] = (ROOT / name).read_bytes()

    # Fix metadata, order and permissions. Stored entries have no dependency on
    # the host's compression library or its version.
    archive = OUTPUT / (folder + ".zip")
    with ZipFile(archive, "w") as output:
        for name, data in sorted(files.items()):
            entry = ZipInfo(folder + "/" + name, date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            output.writestr(entry, data, compress_type=ZIP_STORED)
    with ZipFile(archive) as check:
        names = [folder + "/" + name for name in sorted(files)]
        if check.namelist() != names or check.testzip() is not None:
            raise ValueError("Unexpected ZIP contents")
        for name, data in files.items():
            if check.read(folder + "/" + name) != data:
                raise ValueError("Mismatched bytes for " + name)

    checksums = "".join(
        hashlib.sha256(path.read_bytes()).hexdigest() + "  " + path.name + "\n"
        for path in (archive, OUTPUT / HTML)
    )
    (OUTPUT / "SHA256SUMS.txt").write_bytes(checksums.encode("ascii"))
    print(checksums, end="")


if __name__ == "__main__":
    build()
