"""Install one manually obtained Project Gutenberg edition. No network access."""
from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path
import gzip
import json
import re

DATA = Path(__file__).resolve().parent / "data"
DEST = DATA / "classics"


def encode(book, original):
    """Apply the catalog's page breaks and retain the full Gutenberg license."""
    if len(original) != book["originalBytes"] or sha256(original).hexdigest() != book["textSha256"]:
        raise ValueError("The source does not match the reviewed edition.")
    text = original.decode(book["originalEncoding"]).replace("\r\n", "\n").replace("\r", "\n")
    if "THE FULL PROJECT GUTENBERG LICENSE" not in text:
        text += "\n\n" + (DEST / "LICENSE-PROJECT-GUTENBERG.txt").read_text(encoding="utf-8")
    pages = []
    while text:
        end = min(len(text), 7000)
        if end < len(text):
            boundary = text.rfind("\n\n", 3000, end)
            if boundary >= 0:
                end = boundary + 2
        pages.append(text[:end])
        text = text[end:]
    raw = json.dumps({"pages": pages}, ensure_ascii=False, separators=(",", ":")).encode()
    if len(pages) != book["pageCount"] or sha256(raw).hexdigest() != book["editionVersion"]:
        raise ValueError("The formatted text does not match the edition digest.")
    # Python's default compression level and gzip OS byte vary by version.
    for level in (9, 6):
        packed = gzip.compress(raw, compresslevel=level, mtime=0)
        for os_byte in (255, 3, 19):
            candidate = packed[:9] + bytes([os_byte]) + packed[10:]
            if len(candidate) == book["assetBytes"] and sha256(candidate).hexdigest() == book["assetSha256"]:
                return candidate
    raise ValueError("The gzip output differs from the pinned asset. No file was installed.")


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("edition")
    parser.add_argument("source", type=Path)
    args = parser.parse_args()
    manifest = json.loads((DATA / "classic-books.json").read_text(encoding="utf-8"))
    book = next((item for item in manifest["books"] if item["id"] == args.edition), None)
    if not book or not re.fullmatch(r"pg-[1-9][0-9]{0,7}", args.edition):
        parser.error("Choose an edition listed in classic-books.json.")
    if not args.source.is_file() or args.source.is_symlink() or DEST.is_symlink():
        parser.error("Use a regular text file and the local classics directory.")
    try:
        with args.source.open("rb") as source:
            original = source.read(6 * 1024 * 1024 + 1)
        packed = encode(book, original)
        target = DEST / (args.edition + ".json.gz")
        with target.open("xb") as output:
            output.write(packed)
    except (ValueError, OSError) as error:
        parser.error(str(error))
    print("Installed", args.edition, "locally. Restart the gateway.")


if __name__ == "__main__":
    main()
