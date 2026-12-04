"""Prepare pinned Android ARM64 Node for the plugin library. Uses the Python standard library."""
import argparse
import hashlib
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tempfile
import urllib.request
import zipfile

VERSION = "18.20.4"
ZIP_NAME = f"nodejs-mobile-v{VERSION}-android.zip"
RELEASE = f"https://github.com/nodejs-mobile/nodejs-mobile/releases/download/v{VERSION}/{ZIP_NAME}"
ZIP_SHA = "bd7321eaa1a7602fbe0bb87302df2d79d87835cf4363fbdd17c350dbb485c2af"
LIB_SHA = "7c907316beb6e78e34495926c9ac1befe079369b14650d508ea812929258250c"


def sha256(path):
    with path.open("rb") as source:
        digest = hashlib.sha256()
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
        return digest.hexdigest()


def archive_for_build(cache, override):
    if override:
        archive = Path(override)
    else:
        cache.mkdir(parents=True, exist_ok=True)
        archive = cache / ZIP_NAME
        if not archive.exists():
            with tempfile.NamedTemporaryFile(dir=cache, delete=False) as temp:
                candidate = Path(temp.name)
                try:
                    with urllib.request.urlopen(RELEASE, timeout=120) as source:
                        shutil.copyfileobj(source, temp)
                except BaseException:
                    temp.close()
                    candidate.unlink(missing_ok=True)
                    raise
            if sha256(candidate) != ZIP_SHA:
                candidate.unlink()
                raise ValueError("Unexpected Node Mobile archive digest")
            candidate.replace(archive)
            return archive
    if sha256(archive) != ZIP_SHA:
        raise ValueError("Unexpected Node Mobile archive digest")
    return archive


def prepare(args):
    output = args.output / "arm64-v8a"
    output.mkdir(parents=True, exist_ok=True)
    archive = archive_for_build(args.cache, os.environ.get("GIM_NODE_MOBILE_ARCHIVE"))
    node = output / "libnode.so"
    with zipfile.ZipFile(archive) as bundle:
        with bundle.open("bin/arm64-v8a/libnode.so") as source, node.open("wb") as dest:
            shutil.copyfileobj(source, dest)
    if sha256(node) != LIB_SHA:
        raise ValueError("Unexpected Node Mobile ARM64 library digest")
    tags = {"Windows": "windows-x86_64", "Linux": "linux-x86_64", "Darwin": "darwin-x86_64"}
    llvm = args.ndk / "toolchains" / "llvm" / "prebuilt" / tags[platform.system()]
    notices = args.output.parent / "notices" / "licenses"
    notices.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(llvm / "NOTICE", notices / "android-ndk-libcxx.txt")
    compiler = llvm / "bin" / ("clang++.exe" if os.name == "nt" else "clang++")
    triple = "aarch64-linux-android"
    shutil.copyfile(llvm / "sysroot" / "usr" / "lib" / triple / "libc++_shared.so", output / "libc++_shared.so")
    subprocess.run([
        str(compiler), "--target=" + triple + "29", "-shared", "-fPIC", "-std=c++17",
        str(args.source), "-L" + str(output), "-lnode", "-Wl,-z,max-page-size=16384",
        "-o", str(output / "libgim_plugin_node.so"),
    ], check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for key in ["source", "output", "cache", "ndk"]:
        parser.add_argument("--" + key, required=True, type=Path)
    prepare(parser.parse_args())
