#!/usr/bin/env python3
"""Pack a directory into an Electron ASAR archive (counterpart of asarext.py).

Header layout produced (matches electron's asar/pickle layout):
    uint32 4
    uint32 8 + align4(len(json))      -> size field the loader seeks past
    uint32 4 + align4(len(json))      -> pickle payload size
    uint32 len(json)                  -> unpadded json length
    json bytes + zero padding to 4
    file contents, back to back in directory-walk order
"""
import json
import os
import sys


def align4(n):
    return (n + 3) & ~3


def build_tree(root):
    """Return (header dict, ordered list of (abs_path, entry))."""
    header = {"files": {}}
    ordered = []

    def walk(abs_dir, node):
        entries = sorted(os.listdir(abs_dir))
        # directories first keeps things tidy; order only affects data offsets
        for name in entries:
            abs_path = os.path.join(abs_dir, name)
            rel = os.path.relpath(abs_path, root)
            if os.path.isdir(abs_path) and not os.path.islink(abs_path):
                child = {"files": {}}
                node["files"][name] = child
                walk(abs_path, child)
            elif os.path.islink(abs_path):
                node["files"][name] = {"link": os.readlink(abs_path)}
            else:
                size = os.path.getsize(abs_path)
                node["files"][name] = {"size": size}
                ordered.append((rel, abs_path, node["files"][name]))

    walk(root, header)
    return header, ordered


def pack(src_dir, out_path):
    header, ordered = build_tree(src_dir)
    offset = 0
    for rel, abs_path, entry in ordered:
        entry["offset"] = str(offset)
        offset += entry["size"]
        if os.access(abs_path, os.X_OK):
            entry["executable"] = True

    raw = json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    json_len = len(raw)
    pad = align4(json_len) - json_len
    head = bytearray()
    head += (4).to_bytes(4, "little")
    head += (8 + align4(json_len)).to_bytes(4, "little")
    head += (4 + align4(json_len)).to_bytes(4, "little")
    head += json_len.to_bytes(4, "little")
    head += raw
    head += b"\x00" * pad

    with open(out_path, "wb") as out:
        out.write(head)
        for rel, abs_path, entry in ordered:
            with open(abs_path, "rb") as f:
                while True:
                    chunk = f.read(1 << 20)
                    if not chunk:
                        break
                    out.write(chunk)
    print(f"packed {len(ordered)} files -> {out_path} ({os.path.getsize(out_path)} bytes)")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("usage: asar_pack.py <dir> <out.asar>")
    pack(sys.argv[1], sys.argv[2])
