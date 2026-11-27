#!/usr/bin/env python3
"""Minimal Electron ASAR extractor (no node needed).

asar layout:
  [0:4]   uint32 = 4            (size of the pickle payload-size field)
  [4:8]   uint32 = header_size  (size of the pickle: json_len + padding + json)
  [8:12]  uint32 = json_len
  [12:16] uint32 = string_len
  [16:16+string_len] json directory
"""
import json
import os
import struct
import sys


def read_header(f):
    f.seek(0)
    head = f.read(16)
    if len(head) < 16:
        raise SystemExit("file too small")
    a, b, c, d = struct.unpack("<4I", head)
    if a != 4:
        raise SystemExit(f"unexpected asar magic: {a}")
    json_len = d  # 4th uint32 = unpadded JSON length
    f.seek(16)
    raw = f.read(json_len)
    return json.loads(raw[:json_len].decode("utf-8")), 8 + b


def walk(node, prefix, out):
    for name, meta in node.get("files", {}).items():
        p = os.path.join(prefix, name)
        if "files" in meta:
            out.append((p, None, meta))
            walk(meta, p, out)
        else:
            out.append((p, meta, None))


def main(asar, dest):
    os.makedirs(dest, exist_ok=True)
    with open(asar, "rb") as f:
        header, base = read_header(f)
        entries = []
        walk(header, "", entries)
        n_files = 0
        for path, meta, _dir in entries:
            full = os.path.join(dest, path)
            if meta is None:
                os.makedirs(full, exist_ok=True)
                continue
            os.makedirs(os.path.dirname(full) or ".", exist_ok=True)
            if meta.get("link"):
                # symlink entry inside the archive
                target = meta["link"]
                if os.path.lexists(full):
                    os.remove(full)
                os.symlink(target, full)
                continue
            size = int(meta["size"])
            offset = int(meta.get("offset", 0))
            f.seek(base + offset)
            remaining = size
            with open(full, "wb") as o:
                while remaining > 0:
                    chunk = f.read(min(1 << 20, remaining))
                    if not chunk:
                        raise SystemExit(f"truncated while reading {path}")
                    o.write(chunk)
                    remaining -= len(chunk)
            mode = 0o755 if meta.get("executable") else 0o644
            os.chmod(full, mode)
            n_files += 1
    print(f"extracted {n_files} files into {dest}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "app.asar.d")
