"""Generate a CycloneDX component inventory from the release target's locked npm and Rust graphs."""
import hashlib
import json
import sys
import tomllib
from pathlib import Path
from urllib.parse import quote

root = Path(__file__).resolve().parents[1]
target, output = sys.argv[1:]
if target not in {"desktop", "app"}:
    raise SystemExit("Expected desktop or app")
base = root / target
components = {}
def add(ecosystem, name, version):
    purl = f"pkg:{ecosystem}/{quote(name, safe='/')}@{quote(version, safe='.+-')}"
    components[purl] = {"type": "library", "name": name, "version": version, "purl": purl, "bom-ref": purl}

for key, entry in json.loads((base / "package-lock.json").read_text(encoding="utf8"))["packages"].items():
    if "/node_modules/" not in "/" + key or entry.get("link") or entry.get("dev") or not entry.get("version"):
        continue
    add("npm", entry.get("name") or key.rsplit("node_modules/", 1)[-1], entry["version"])
for entry in tomllib.loads((base / "src-tauri/Cargo.lock").read_text(encoding="utf8"))["package"]:
    add("cargo", entry["name"], entry["version"])
if target == "desktop":
    components["7zip"] = {"type":"application","name":"7-Zip","version":"22.01","components":[
        {"type":"file","name":name,"hashes":[{"alg":"SHA-256","content":hashlib.sha256(
            (base / "src-tauri/third_party/7zip" / name).read_bytes()).hexdigest()}]} for name in ("7z.exe","7z.dll")]}
bom = {"bomFormat":"CycloneDX","specVersion":"1.5","version":1,"components":[components[key] for key in sorted(components)]}
destination = Path(output)
destination.parent.mkdir(parents=True, exist_ok=True)
destination.write_text(json.dumps(bom,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
