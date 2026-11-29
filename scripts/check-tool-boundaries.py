"""Keep standalone tool production and packaging paths independent of host source."""
import ast
import re
import subprocess
from pathlib import Path

root = Path(__file__).resolve().parents[1]
paths = subprocess.check_output(["git", "ls-files", "-z", "tools"], cwd=root).decode().split("\0")
violations = []
host = re.compile(r"(?:^|[/\\])(?:desktop|packages)(?:[/\\]|$)")

for name in paths:
    path = Path(name)
    if path.suffix not in {".py", ".spec"} or set(path.parts) & {"tests", "snapshot"}:
        continue
    tree = ast.parse((root / path).read_text(encoding="utf-8-sig"), filename=name)
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imports = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom):
            imports = [node.module or ""]
        else:
            imports = []
        invalid_import = any(item.split(".")[0] in {"desktop", "gim_viewer", "packages"} for item in imports)
        invalid_path = isinstance(node, ast.Constant) and isinstance(node.value, str) and bool(host.search(node.value)) and "\n" not in node.value
        if invalid_import or invalid_path:
            violations.append(f"{name}:{node.lineno}: standalone tool references host sources")
if violations:
    raise SystemExit("\n".join(violations))
