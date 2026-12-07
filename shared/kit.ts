import { strToU8, zipSync } from 'fflate';
import type { AlbumList, Photo } from './domain.ts';

export function csvValue(value: string) {
  const safe = /^\s*[=+@\-\t\r\n]/.test(value) ? "'" + value : value;
  return '"' + safe.replace(/"/g, '""') + '"';
}

const copyScript = `#!/usr/bin/env python3
"""Copy approved originals from folders you select. Source files stay in place."""
import argparse
import hashlib
import json
import shutil
import sys
from collections import defaultdict
from pathlib import Path

def fingerprint(path):
    with path.open("rb") as image:
        sha = hashlib.sha256()
        for chunk in iter(lambda: image.read(1024 * 1024), b""):
            sha.update(chunk)
        return sha.hexdigest()

def choose_roots():
    try:
        import tkinter as tk
        from tkinter import filedialog, messagebox
        window = tk.Tk()
        window.withdraw()
        roots = []
        while True:
            folder = filedialog.askdirectory(title="Select a source folder containing wedding originals")
            if not folder:
                break
            roots.append(Path(folder))
            if not messagebox.askyesno("Wedding photo shortlist", "Add another original folder?"):
                break
        window.destroy()
        return roots
    except Exception:
        print('Enter the path of a folder containing the wedding originals.')
        return [Path(input('Source folder: ').strip().strip('"'))]

def copy_originals(roots, dest, manifest):
    dest.mkdir(parents=True, exist_ok=True)
    by_name = defaultdict(list)
    for root in roots:
        for path in root.rglob("*"):
            if path.is_file() and not path.is_symlink() and not path.resolve().is_relative_to(dest.resolve()):
                by_name[path.name.casefold()].append(path)
    hashes = {}
    missing = []
    copied = 0
    for photo in manifest:
        filename = photo["filename"]
        source_path = photo["relativePath"].replace("\\\\", "/")
        parts = tuple(part for part in source_path.split("/") if part and part not in (".", ".."))
        options = by_name.get(filename.casefold(), [])
        options = sorted(options, key=lambda p: tuple(p.parts[-len(parts):]) != parts)
        for candidate in options:
            if candidate not in hashes:
                hashes[candidate] = fingerprint(candidate)
            if hashes[candidate] != photo["digest"]:
                continue
            target = dest / candidate.name
            if target.exists() and fingerprint(target) != photo["digest"]:
                target = dest / (candidate.stem + "-" + photo["id"] + candidate.suffix)
            if target.exists():
                if fingerprint(target) != photo["digest"]:
                    continue
            else:
                shutil.copy2(candidate, target)
            copied += 1
            break
        else:
            missing.append(photo["source"] + "/" + photo["relativePath"])
    report = dest / "copy-report.txt"
    report.write_text(f"Copied or already present: {copied} of {len(manifest)}\\n" + "\\n".join("Missing: " + x for x in missing), encoding="utf-8")
    print(report.read_text(encoding="utf-8"))
    return len(missing)

def main():
    if sys.version_info < (3, 9):
        sys.exit("Python 3.9 or later is required.")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sources", nargs="*", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    here = Path(__file__).resolve().parent
    roots = [root.expanduser().resolve() for root in (args.sources or choose_roots())]
    if not roots or not all(path.is_dir() for path in roots):
        sys.exit("Select one or more existing original-photo folders.")
    manifest = json.loads((here / "shortlist.json").read_text(encoding="utf-8"))
    sys.exit(1 if copy_originals(roots, args.output or (here / "Approved originals"), manifest) else 0)

if __name__ == "__main__":
    main()
`;

export function makeKit(photos: Photo[], list: AlbumList, inquiry?: string) {
  const manifest = photos.map(({ id, filename, source, relativePath, digest, sourceRef }) => ({
    id,
    filename,
    source,
    relativePath,
    digest,
    sourceRef: sourceRef ?? '',
  }));
  const csv = [
    'Original filename,Source,Relative path,Photo ID,Source reference,SHA256',
    ...manifest.map((p) =>
      [p.filename, p.source, p.relativePath, p.id, p.sourceRef, p.digest].map(csvValue).join(','),
    ),
  ].join('\r\n');
  const filter = [...new Set(manifest.map((p) => p.filename))].join(', ');
  return zipSync(
    {
      'shortlist.csv': strToU8('\ufeff' + csv + '\r\n'),
      'shortlist.json': strToU8(JSON.stringify(manifest, null, 2)),
      'lightroom-filenames.txt': strToU8(filter + '\n'),
      'copy-originals.py': strToU8(copyScript),
      'Copy on Windows.cmd': strToU8(
        '@echo off\r\ncd /d "%~dp0"\r\npy -3 copy-originals.py %*\r\npause\r\n',
      ),
      'Copy on Mac.command': [
        strToU8('#!/bin/bash\ncd "$(dirname "$0")"\npython3 copy-originals.py "$@"\n'),
        { os: 3, attrs: 0o100755 << 16 },
      ],
      'READ ME.txt': strToU8(
        `${list} · ${manifest.length} approved photos\n\n` +
          'Unzip this kit beside your wedding folders. Python 3.9 or later runs the same copy script on Mac and Windows.\n' +
          'Open "Copy on Mac.command" or "Copy on Windows.cmd". On Mac, you can also run bash "Copy on Mac.command" from Terminal.\n' +
          'Choose each folder containing originals, or pass folder paths to copy-originals.py. The script verifies the original bytes and writes copies and a report in Approved originals.\n\n' +
          'Lightroom Classic: in Library Filter, select Text, Filename, Contains. Paste the string in lightroom-filenames.txt. ' +
          'Check the resulting images against shortlist.csv, particularly duplicate names and names containing spaces. The copy script resolves matches by file hash.\n' +
          (inquiry
            ? '\nInterested in using Wedding Shortlist with your clients? Contact us at ' +
              inquiry +
              '\n'
            : ''),
      ),
    },
    { level: 3 },
  );
}
