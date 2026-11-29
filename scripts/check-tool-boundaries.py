"""Keep standalone tool production and packaging paths independent of host source."""
import ast
import re
import subprocess
from pathlib import Path

root = Path(__file__).resolve().parents[1]
paths = subprocess.check_output(["git", "ls-files", "-z", "tools"], cwd=root).decode().split("\0")
violations = []
host = re.compile(r"(?:^|[/\\])(?:desktop|packages)(?:[/\\]|$)")

script_extensions = {".js", ".cjs", ".mjs", ".ts", ".mts", ".ps1", ".sh"}
parent_literal = re.compile(r"""['"](?P<path>(?:\.\.[/\\])+[^'"\r\n]*)['"]""")

def script_references(source, path):
    """Check literal relative module, build and asset paths against their actual owning directory."""
    for line_no, line in enumerate(source.splitlines(), 1):
        if line.lstrip().startswith(("//", "#", "*")):
            continue
        for match in parent_literal.finditer(line):
            resolved = (root / path.parent / match["path"].replace("\\", "/")).resolve()
            if any(resolved.is_relative_to(root / folder) for folder in ("desktop", "app", "packages", "crates")):
                yield f"{path.as_posix()}:{line_no}: standalone tool references host sources"

for name in paths:
    path = Path(name)
    if set(path.parts) & {"tests", "snapshot", "vendor", "third_party", "node_modules"} or ".min." in path.name:
        continue
    if path.suffix in script_extensions:
        violations.extend(script_references((root / path).read_text(encoding="utf-8-sig"),path))
        continue
    if path.suffix not in {".py", ".spec"}:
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
