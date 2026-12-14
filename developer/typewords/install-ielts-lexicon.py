"""Install official TypeWords dictionaries for local file:// practice."""

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import quote
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parents[2]
LOCAL = ROOT / "TypeWords/local"
SOURCE = "https://files.typewords.cc"
FIELDS = ("word", "trans", "phonetic0", "phonetic1", "sentences", "phrases",
          "synos", "etymology", "relWords", "langType")


def fetch(path):
    with urlopen(SOURCE + path, timeout=30) as response:
        return json.load(response)


def read_book(filename, language="en"):
    rows = fetch(f"/dicts/{quote(language, safe='')}/word/{quote(filename, safe='')}")
    if not isinstance(rows, list) or not rows:
        raise ValueError(f"Unexpected TypeWords word list: {filename}")
    return rows


def write_script(path, target, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as output:
        output.write(f"{target} = ")
        json.dump(payload, output, ensure_ascii=False, separators=(",", ":"))
        output.write(";\n")
    os.chmod(output.name, 0o644)
    Path(output.name).replace(path)


def install_ielts():
    core = json.loads((ROOT / "assets/wordlists/ielts_core.json").read_text(encoding="utf-8"))
    def index(filename):
        return {row["word"].strip().lower(): {field: row[field] for field in FIELDS if field in row}
                for row in read_book(filename)}

    primary = index("IELTS_3_T.json")
    full = index("IELTS_disorder.json")
    remaining = {row["word"].strip().lower() for row in core}
    remaining = {word for word in remaining if word not in primary and word.replace("-", " ") not in primary}
    supplement = [full[word] for word in sorted(remaining) if word in full]
    payload = {"primary": list(primary.values()), "supplement": supplement}
    write_script(LOCAL / "ielts-lexicon.js", "window.__TYPEWORDS_IELTS_LEXICON__", payload)
    print(f"Installed {len(primary)} TypeWords IELTS entries and {len(supplement)} supplemental entries")


def install_book(book):
    path = LOCAL / "books" / f"{book['id']}.js"
    try:
        cached = json.loads(path.read_text(encoding="utf-8").split(" = ", 1)[1].strip().removesuffix(";"))
        if cached["updatedAt"] == book["updatedAt"] and cached["rows"]:
            return len(cached["rows"])
    except (OSError, ValueError, IndexError, KeyError):
        pass

    words = read_book(book["url"], book["language"])
    rows = []
    identifiers = Counter()
    for word in words:
        term = word.get("word")
        if not isinstance(term, str) or not term.strip():
            continue
        native_id = word.get("id")
        key = f"id:{native_id}" if native_id is not None else "word:" + term.strip().lower()
        identifiers[key] += 1
        identifier = key if identifiers[key] == 1 else f"{key}:{identifiers[key]}"
        rows.append(dict({field: word[field] for field in FIELDS if field in word}, id=identifier))
    if not rows:
        raise ValueError("No playable words in dictionary")
    write_script(path, "window.__TYPEWORDS_LOCAL_BOOK__", {
        "id": f"typewords:{book['id']}", "updatedAt": book["updatedAt"], "rows": rows
    })
    return len(rows)


def install_catalog():
    source = fetch("/list/word.json")
    books = [book for book in source if not book.get("hidden")]
    catalog = []
    for book in books:
        is_ielts = book["enName"] == "ielts"
        catalog.append({
            "id": "default" if is_ielts else f"typewords:{book['id']}",
            "asset": None if is_ielts else f"books/{book['id']}.js",
            "enName": book["enName"], "name": book["name"], "description": book["description"],
            "length": book["length"], "category": book["category"], "tags": book["tags"],
            "recommended": book["recommended"], "language": book["language"], "ready": is_ielts,
        })

    with ThreadPoolExecutor(max_workers=4) as pool:
        downloads = {pool.submit(install_book, book): entry for book, entry in zip(books, catalog) if entry["asset"]}
        for index, future in enumerate(as_completed(downloads), 1):
            entry = downloads[future]
            try:
                entry["length"] = future.result()
                entry["ready"] = True
            except Exception as error:
                print(f"Could not install {entry['name']} ({entry['enName']}): {error}", flush=True)
            if index % 20 == 0 or index == len(downloads):
                print(f"Checked {index}/{len(downloads)} additional dictionaries", flush=True)

    write_script(LOCAL / "catalog.js", "window.__TYPEWORDS_LOCAL_CATALOG__", catalog)
    installed = sum(entry["ready"] for entry in catalog)
    print(f"Installed {installed}/{len(catalog)} official TypeWords dictionaries", flush=True)
    if installed != len(catalog):
        raise SystemExit(1)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--all", action="store_true", help="Install every dictionary in the official catalog")
    options = parser.parse_args()
    install_ielts()
    if options.all:
        install_catalog()
