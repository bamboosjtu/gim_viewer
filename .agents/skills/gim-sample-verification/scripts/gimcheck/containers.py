"""Read source bytes without creating paths supplied by an archive."""

from __future__ import annotations

import hashlib
import io
import os
import stat
import tempfile
import zipfile
from contextlib import contextmanager
from pathlib import Path

MIB = 1024**2
MAX_FILE = 1024 * MIB
MAX_TOTAL = 8 * 1024 * MIB
MAX_ENTRIES = 200_000
HEAD = MIB
SIGNATURES = {"7z": b"7z\xbc\xaf\x27\x1c", "zip": b"PK\x03\x04"}


class InvalidInput(ValueError):
    """A short machine code, safe to include in the public summary."""


def locate(head: bytes) -> dict:
    magic = next((m for m in (b"GIMPKGS", b"GIMPKGT", b"GIMPKG") if head.startswith(m)), b"")
    offsets = []
    for fmt, signature in SIGNATURES.items():
        pos = head.find(signature, len(magic))
        if 0 <= pos <= HEAD and (magic or pos == 0):
            offsets.append((pos, fmt))
    if not offsets:
        raise InvalidInput("payload-not-found")
    pos, fmt = min(offsets)
    return {"magic": magic.decode() or None, "format": fmt, "offset": pos}


def probe(stream) -> dict:
    head = stream.read(HEAD + 6)
    digest = hashlib.sha256(head)
    size = len(head)
    for chunk in iter(lambda: stream.read(MIB), b""):
        digest.update(chunk)
        size += len(chunk)
        if size > 2 * MAX_FILE:
            raise InvalidInput("archive-size-limit")
    return {"kind": "archive", "sha256": digest.hexdigest(), "bytes": size, **locate(head)}


def member(name: str) -> str:
    path = name.replace("\\", "/").rstrip("/")
    parts = path.split("/")
    if (
        not path
        or ":" in path
        or len(parts) > 256
        or len(path.encode()) > 4096
        or any(p in ("", ".", "..") for p in parts)
        or any(ord(c) < 32 for c in path)
    ):
        raise InvalidInput("invalid-entry-path")
    return path


class Slice(io.RawIOBase):
    """Seekable, bounded range. All reads sharing a stream are sequential."""

    def __init__(self, stream, start, length):
        self.stream, self.start, self.length = stream, start, length
        self.pos = 0

    def readable(self):
        return True

    def seekable(self):
        return True

    def seek(self, offset, whence=0):
        target = (0, self.pos, self.length)[whence] + offset
        if target < 0:
            raise InvalidInput("negative-offset")
        self.pos = target
        return target

    def tell(self):
        return self.pos

    def readinto(self, buf):
        n = min(len(buf), self.length - self.pos)
        if n <= 0:
            return 0
        self.stream.seek(self.start + self.pos)
        actual = self.stream.readinto(memoryview(buf)[:n])
        self.pos += actual
        return actual


class Inventory:
    def __init__(self, raw_size=0):
        self.paths = set()
        self.files = {}
        self.total = 0
        self.limit = min(MAX_TOTAL, raw_size * 1000) if raw_size else MAX_TOTAL

    def add(self, name, size, directory=False):
        path = member(name)
        key = path.casefold()
        if key in self.paths:
            raise InvalidInput("duplicate-entry")
        self.paths.add(key)
        if len(self.paths) > MAX_ENTRIES or not 0 <= size <= MAX_FILE:
            raise InvalidInput("entry-limit")
        if not directory:
            self.files[path] = (self.total, size)
            self.total += size
            if self.total > self.limit:
                raise InvalidInput("unpacked-size-limit")
        return path


def linked(path):
    return path.is_symlink() or bool(
        getattr(path.lstat(), "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


def directory_input(root, inventory):
    pending = [root]
    while pending:
        for path in pending.pop().iterdir():
            if linked(path) or not (path.is_dir() or path.is_file()):
                raise InvalidInput("non-regular-entry")
            inventory.add(path.relative_to(root).as_posix(), path.stat().st_size, path.is_dir())
            if path.is_dir():
                pending.append(path)


def unpack_zip(payload, inventory, store):
    with zipfile.ZipFile(payload) as archive:
        files = []
        for info in archive.infolist():
            kind = stat.S_IFMT(info.external_attr >> 16)
            if kind not in (0, stat.S_IFREG, stat.S_IFDIR) or info.flag_bits & 1:
                raise InvalidInput("unsupported-zip-entry")
            inventory.add(info.orig_filename, info.file_size, info.is_dir())
            if not info.is_dir():
                files.append(info)
        for info in files:
            remaining = info.file_size
            with archive.open(info) as stream:
                for chunk in iter(lambda: stream.read(MIB), b""):
                    remaining -= len(chunk)
                    if remaining < 0:
                        raise InvalidInput("entry-size-mismatch")
                    store.write(chunk)
            if remaining:
                raise InvalidInput("entry-size-mismatch")


class Sink:
    """py7zr writer factory product backed by one private temporary file."""

    def __init__(self, store, start, length):
        self.store, self.start, self.length = store, start, length
        self.written = 0

    def write(self, block):
        if self.written + len(block) > self.length:
            raise InvalidInput("entry-size-mismatch")
        self.store.seek(self.start + self.written)
        self.written += self.store.write(block)
        return len(block)

    def seekable(self):
        return False

    def flush(self):
        self.store.flush()

    def close(self):
        if self.written != self.length:
            raise InvalidInput("entry-size-mismatch")


def unpack_7z(payload, inventory, store, scratch):
    try:
        import py7zr
    except ImportError as exc:
        raise InvalidInput("py7zr-required") from exc

    class Factory:
        def __init__(self):
            self.created = {}

        def create(self, filename):
            path = Path(filename).relative_to(scratch).as_posix()
            if path not in inventory.files or path in self.created:
                raise InvalidInput("entry-name-mismatch")
            sink = Sink(store, *inventory.files[path])
            self.created[path] = sink
            return sink

    with py7zr.SevenZipFile(payload, "r", max_extract_size=inventory.limit) as archive:
        if archive.needs_password():
            raise InvalidInput("encrypted-archive")
        for info in archive.files:
            if info.is_symlink or info.is_junction or info.is_socket:
                raise InvalidInput("non-regular-entry")
            inventory.add(info.filename, info.uncompressed, info.is_directory)
        factory = Factory()
        archive.extractall(path=scratch, factory=factory)
        for path, (_, length) in inventory.files.items():
            if length and (path not in factory.created or factory.created[path].written != length):
                raise InvalidInput("entry-size-mismatch")


@contextmanager
def open_input(path: Path, scratch: Path, expected=None):
    """Yield metadata and a reader. Caller reads each entry once for the directory digest."""
    if linked(path):
        raise InvalidInput("linked-source")
    if path.is_dir():
        inv = Inventory()
        directory_input(path, inv)
        yield (
            {"kind": "directory", "bytes": inv.total, "magic": None},
            inv,
            lambda p: (path / p).open("rb"),
        )
        return
    with path.open("rb") as stream, tempfile.TemporaryFile(dir=scratch) as store:
        initial = os.fstat(stream.fileno())
        identity = probe(stream)
        if expected and expected != identity["sha256"]:
            raise InvalidInput("source-sha-mismatch")
        start = identity["offset"]
        payload = io.BufferedReader(Slice(stream, start, identity["bytes"] - start))
        inv = Inventory(identity["bytes"] - start)
        try:
            if identity["format"] == "7z":
                unpack_7z(payload, inv, store, scratch)
            else:
                unpack_zip(payload, inv, store)
        except InvalidInput:
            raise
        except Exception as exc:
            raise InvalidInput("archive-decode-failed") from exc
        finally:
            payload.close()
        current = path.stat()
        if (initial.st_ino, initial.st_size, initial.st_mtime_ns) != (
            current.st_ino,
            current.st_size,
            current.st_mtime_ns,
        ):
            raise InvalidInput("source-changed")
        yield identity, inv, lambda p: io.BufferedReader(Slice(store, *inv.files[p]))
