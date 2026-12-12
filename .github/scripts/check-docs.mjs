import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const files = execFileSync(
  "git",
  [
    "ls-files",
    "-z",
    "README.md",
    "CHANGELOG.md",
    "benchmarks/**/*.md",
    "benchmarks/README.md",
    "tools/README.md",
    "tools/*/README.md",
    "AGENTS.md",
    ".agents/skills/gim-sample-verification/SKILL.md",
    ".agents/skills/gim-sample-verification/scripts/README.md",
    "docs/**/*.md",
    "docs/*.md",
    "app/README.md",
    "packages/*/README.md",
    "packages/*/API.md",
    "contracts/**/*.md",
    "desktop/local-tests/README.md",
    "desktop/scripts/benchmarks/README.md",
  ],
  { encoding: "utf8" },
)
  .split("\0")
  .filter(Boolean);
const errors = [];
const anchors = new Map();
function headings(file) {
  if (anchors.has(file)) return anchors.get(file);
  const ids = new Set(),
    counts = new Map();
  let fence;
  for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(raw)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length)
        fence = undefined;
      continue;
    }
    if (fence) continue;
    const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(raw)?.[1];
    if (heading) {
      const slug = heading
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .toLowerCase()
        .replace(/[^\p{L}\p{N} _-]/gu, "")
        .replace(/ /g, "-");
      let n = counts.get(slug) ?? 0,
        id = n ? slug + "-" + n : slug;
      while (ids.has(id)) id = slug + "-" + ++n;
      counts.set(slug, n + 1);
      ids.add(id);
    }
    for (const m of raw.matchAll(/<(?:a|span)\s+(?:id|name)=["']([^"']+)["']/g))
      ids.add(m[1]);
  }
  anchors.set(file, ids);
  return ids;
}
for (const file of files) {
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  let fence;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i],
      marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length)
        fence = undefined;
      continue;
    }
    if (fence) continue;
    const links = line.matchAll(
      /\[[^\]]*\]\((?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\)/g,
    );
    const images = line.matchAll(/<img\b[^>]*?\ssrc=["']([^"']+)["']/gi);
    for (const match of [...links, ...images]) {
      const [ref, anchor] = (match[1] ?? match[2]).split("#");
      if (/^(?:[a-z]+:|\/\/)/i.test(ref)) continue;
      const target = ref
        ? resolve(dirname(file), decodeURIComponent(ref))
        : resolve(file);
      if (!existsSync(target))
        errors.push(file + ":" + (i + 1) + " missing " + ref);
      else if (
        anchor &&
        target.endsWith(".md") &&
        !headings(target).has(decodeURIComponent(anchor))
      )
        errors.push(
          file + ":" + (i + 1) + " missing anchor " + ref + "#" + anchor,
        );
    }
    if (
      line.startsWith("|") &&
      lines[i + 1]?.trim() === "" &&
      lines[i + 2]?.startsWith("|") &&
      !/^\|[\s:|-]+\|$/.test(lines[i + 3] ?? "")
    )
      errors.push(`${file}:${i + 2} interrupted table`);
  }
}
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else
  console.log(
    `Checked local links and tables in ${files.length} tracked documents.`,
  );
