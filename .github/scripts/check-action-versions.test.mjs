import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import test from "node:test";
import { checkActionVersions } from "./check-action-versions.mjs";

const sha = "a".repeat(40);
const fixture = (androidUses, pin = sha) => ({
  policy: { actions: { "actions/checkout": "v7", "owner/android": pin } },
  workflows: new Map([
    ["android-ci.yml", `  - uses: actions/checkout@v7\n  ${androidUses}`],
    ["tools-gim-blender.yml", "  - uses: actions/checkout@v7"],
    ["tools-gim-device.yml", "  - uses: actions/checkout@v7"],
    ["tools-gim-element.yml", "  - uses: actions/checkout@v7"],
    ["tools-gim-info.yml", "  - uses: actions/checkout@v7"],
    ["windows-ci.yml", "  - uses: actions/checkout@v7"],
  ]),
});

test("accepts an approved GitHub major and a quoted third-party commit SHA", () => {
  const { policy, workflows } = fixture(
    `- "uses": 'owner/android@${sha}' # release v4`,
  );
  assert.deepEqual(checkActionVersions(policy, workflows), []);
});

test("rejects third-party tags, branches and shortened commits even when listed in policy", () => {
  for (const ref of ["v4", "stable", sha.slice(0, 12)]) {
    const { policy, workflows } = fixture(`- uses: owner/android@${ref}`, ref);
    assert.match(
      checkActionVersions(policy, workflows).join("\n"),
      /requires a full 40-character commit SHA/,
    );
  }
});

test("rejects an unapproved third-party commit and an alternate GitHub major", () => {
  const { policy, workflows } = fixture(
    `- uses: owner/android@${"b".repeat(40)}`,
  );
  workflows.set("tools-gim-device.yml", "- uses: actions/checkout@v6");
  const failures = checkActionVersions(policy, workflows).join("\n");
  assert.match(failures, /owner\/android.*does not match policy/);
  assert.match(failures, /actions\/checkout@v6 does not match policy v7/);
});

test("requires action references with syntax the gate can actually check", () => {
  const { policy, workflows } = fixture("- { uses: owner/android@main }");
  assert.match(
    checkActionVersions(policy, workflows).join("\n"),
    /standalone uses: entry/,
  );
  workflows.set("android-ci.yml", "- uses:\n    owner/android@main");
  assert.match(
    checkActionVersions(policy, workflows).join("\n"),
    /requires a literal action reference/,
  );
});

const toolDirectories = [
  "gim_blender",
  "gim_device",
  "gim_element",
  "gim_info",
];

test("tool workflows check out only their own directory", () => {
  for (const tool of toolDirectories) {
    const name = "tools-" + tool.replaceAll("_", "-") + ".yml";
    const workflow = readFileSync(
      new URL("../workflows/" + name, import.meta.url),
      "utf8",
    );
    const directory = "tools/" + tool;
    assert.ok(
      workflow
        .split(/\r?\n/)
        .includes("          sparse-checkout: /" + directory + "/"),
      name,
    );
    assert.match(workflow, /^\s+sparse-checkout-cone-mode: false$/m, name);
  }
});

const windows = "windows-ci";
const android = "android-ci";
const workflows = [
  windows,
  android,
  ...toolDirectories.map((tool) => "tools-" + tool.replaceAll("_", "-")),
];

test("Windows checks frontend types once through the desktop build", () => {
  const job = readFileSync(
    new URL("../workflows/windows-ci.yml", import.meta.url),
    "utf8",
  ).split("  frontend-and-rust:")[1];
  const { scripts } = JSON.parse(readFileSync(
    new URL("../../desktop/package.json", import.meta.url), "utf8",
  ));
  assert.match(scripts["check:types"], /typescript\/bin\/tsc/);
  assert.ok(scripts.build.startsWith(scripts["check:types"] + " && "));
  assert.doesNotMatch(job, /run: npm run check:types/);
  assert.match(job, /VITE_GIM_COMMIT: .*github\.sha.*\s+run: npm run build/);
});

test("Windows CI requires the portable instructions in the uploaded ZIP", () => {
  const workflow = readFileSync(
    new URL("../workflows/windows-ci.yml", import.meta.url),
    "utf8",
  );
  assert.match(
    workflow,
    /& \.\/scripts\/check-portable-zip\.ps1 -ZipPath \$zip\.FullName -ExpectedCommit \$env:EXPECTED_COMMIT/,
  );
  const verifier = readFileSync(
    new URL("../../desktop/scripts/check-portable-zip.ps1", import.meta.url),
    "utf8",
  );
  const requiredEntries = verifier.match(
    /foreach\s*\(\$entry in @\(([^)]*)\)\)/,
  )?.[1];
  assert.ok(requiredEntries, "portable ZIP entry check is missing");
  // Pin the filename independently of the encoding used to edit workflow files.
  const instructions = "\u4f7f\u7528\u8bf4\u660e.txt";
  assert.ok(
    requiredEntries.includes(`'${instructions}'`),
    `portable ZIP must contain ${instructions}`,
  );
});

function readTriggerPaths(name) {
  const source = readFileSync(
    new URL(`../workflows/${name}.yml`, import.meta.url),
    "utf8",
  ).replaceAll("\r\n", "\n");
  const events = source.split("\non:\n")[1].split("\npermissions:")[0];
  const triggers = events.match(
    /^  push:\n    branches: \['\*\*'\]\n    paths: &(\w+)\n((?:      - '[^'\n]+'\n)+)  pull_request:\n    paths: \*(\w+)$/m,
  );
  assert.ok(
    triggers,
    `${name}: require branch-only push and shared push/PR path filters`,
  );
  assert.equal(triggers[1], triggers[3], `${name}: incorrect PR alias`);
  assert.equal(
    events.includes("  workflow_dispatch:"),
    [windows, android].includes(name),
  );
  return [...triggers[2].matchAll(/^      - '([^']+)'$/gm)].map((m) => m[1]);
}

test("branch pushes and pull requests select workflows by changed build inputs", () => {
  const filters = workflows.map((name) => [name, readTriggerPaths(name)]);
  function selected(files) {
    return filters
      .filter(([, patterns]) =>
        files.some((file) => {
          let included = false;
          for (const pattern of patterns) {
            const exclude = pattern.startsWith("!");
            if (posix.matchesGlob(file, exclude ? pattern.slice(1) : pattern))
              included = !exclude;
          }
          return included;
        }),
      )
      .map(([name]) => name);
  }
  for (const root of [
    "",
    "docs/",
    "app/",
    "desktop/",
    "crates/gim-native-core/",
    "packages/gim-sdk/",
    ...toolDirectories.map((tool) => `tools/${tool}/`),
  ]) {
    for (const asset of [
      "README.md",
      "guide.pdf",
      "notes.txt",
      "images/demo.PNG",
      "logo.svg",
      "icon.ico",
      "font.woff2",
      "preview.mp4",
    ]) {
      assert.deepEqual(selected([root + asset]), [], root + asset);
    }
  }
  const cases = [
    [["README.md", "docs/screenshots/desktop-patrol.png"], []],
    [["desktop/src/main.ts", "app/public/favicon.png"], [windows]],
    [
      [".agents/skills/gim-sample-verification/scripts/gimcheck/source.py"],
      [windows],
    ],
    [
      [".agents/skills/gim-sample-verification/tests/unit/test_rules.py"],
      [windows],
    ],
    [[".agents/skills/gim-sample-verification/tests/local/test_cli.py"], []],
    [
      ["app/src/main.ts", "README.md"],
      [windows, android],
    ],
    [["app/src-tauri/gen/android/app/src/main/AndroidManifest.xml"], [android]],
    [["desktop/src-tauri/.cargo/config.toml"], [windows]],
    [["desktop/.prettierrc.json"], [windows]],
    [
      [
        "app/src-tauri/gen/android/app/src/main/res/drawable/launcher_artwork.xml",
      ],
      [],
    ],
    [
      ["app/src-tauri/gen/android/gradle/wrapper/gradle-wrapper.jar"],
      [android],
    ],
    [["packages/plugin-ui/style.css"], [windows, android]],
    [["packages/validate-core/catalog/v1/rules.json"], [windows]],
    [["crates/gim-native-core/src/lib.rs"], [windows, android]],
    [
      ["crates/tauri-plugin-gim-import/android/runtime/plugin-runner.test.cjs"],
      [android],
    ],
    [["crates/gim-archive-reader/src/main.rs"], [windows]],
    [["contracts/native-v1.fixtures.json"], [windows, android]],
    [["contracts/validation-report-v1.schema.json"], [windows]],
    [
      ["tools/gim_blender/engine/snapshot/core/src/gim/geometry/ir.ts"],
      ["tools-gim-blender"],
    ],
    [
      ["tools/gim_element/tests/contracts/recognition_cases.json"],
      [windows, "tools-gim-element"],
    ],
    [
      ["tools/gim_device/requirements-build.txt", "tools/gim_info/README.md"],
      ["tools-gim-device"],
    ],
    [["tools/gim_info/build.ps1"], [windows, "tools-gim-info"]],
    [["desktop/docs/example.ts", "tools/gim_device/docs/example.py"], []],
    [[".github/workflows/android-ci.yml"], [windows, android]],
    [[".github/workflows/tools-gim-info.yml"], [windows, "tools-gim-info"]],
  ];
  for (const [paths, expected] of cases)
    assert.deepEqual(selected(paths), expected, paths.join(", "));
});
