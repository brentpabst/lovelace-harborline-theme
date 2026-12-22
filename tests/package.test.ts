import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseDocument } from "yaml";

const repo = new URL("../", import.meta.url);
const textFile = (path: string) => readFileSync(new URL(path, repo), "utf8");

function mapping(value: unknown, label: string): Record<string, unknown> {
  assert(
    value !== null && typeof value === "object" && !Array.isArray(value),
    `${label} must be a mapping.`,
  );
  return value as Record<string, unknown>;
}

function variables(value: unknown, label: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(mapping(value, label)).map(([name, token]) => {
      assert.match(
        name,
        /^[a-z][a-z0-9-]*$/,
        `Invalid token name: ${label}.${name}`,
      );
      assert(
        typeof token === "string" && token.trim(),
        `${label}.${name} must be a nonempty string.`,
      );
      return [name, token];
    }),
  );
}

function assertLocalReferences(tokens: Record<string, string>, mode: string) {
  const resolved = new Set<string>();
  const resolving = new Set<string>();
  function visit(key: string) {
    assert(
      Object.hasOwn(tokens, key),
      `Undefined CSS variable --${key} in ${mode} mode.`,
    );
    assert(
      !resolving.has(key),
      `Circular CSS reference to --${key} in ${mode} mode.`,
    );
    if (resolved.has(key)) return;
    resolving.add(key);
    for (const [, reference] of tokens[key].matchAll(
      /var\(\s*--(harborline-[\w-]+)/g,
    ))
      visit(reference);
    resolving.delete(key);
    resolved.add(key);
  }
  for (const key of Object.keys(tokens)) visit(key);
}

test("Marketplace installs one plain YAML theme with complete light and dark token sets", () => {
  const manifest = mapping(JSON.parse(textFile("hacs.json")), "hacs.json");
  assert.equal(manifest.name, "Harborline Theme");
  assert.equal(manifest.render_readme, true);
  assert.notEqual(manifest.content_in_root, true);

  const yaml = parseDocument(textFile("themes/harborline.yaml"), {
    strict: true,
    uniqueKeys: true,
  });
  assert.deepEqual(
    yaml.errors.map((issue) => issue.message),
    [],
  );
  const tree = mapping(
    yaml.toJS({ maxAliasCount: 0 }),
    "themes/harborline.yaml",
  );
  assert.deepEqual(Object.keys(tree), ["Harborline"]);

  const { modes, ...common } = mapping(tree.Harborline, "Harborline");
  const base = variables(common, "Harborline");
  const modeMap = mapping(modes, "Harborline.modes");
  assert.deepEqual(Object.keys(modeMap).sort(), ["dark", "light"]);

  const light = variables(modeMap.light, "Harborline.modes.light");
  const dark = variables(modeMap.dark, "Harborline.modes.dark");
  assert(
    Object.keys(light).length > 0,
    "Each mode must define its color tokens.",
  );
  assert.deepEqual(Object.keys(light).sort(), Object.keys(dark).sort());
  assertLocalReferences({ ...base, ...light }, "light");
  assertLocalReferences({ ...base, ...dark }, "dark");

  assert.match(
    base["harborline-font-display"],
    /^"Harborline Libre Baskerville",.+,\s*serif$/,
  );
  assert.match(
    base["harborline-font-ui"],
    /^"Harborline Lato",.+,\s*sans-serif$/,
  );
});

test("the optional font stylesheet points exclusively to the four bundled fonts", () => {
  const css = textFile("assets/fonts/fonts.css");
  const urls = [...css.matchAll(/\burl\(\s*(["']?)([^"')\s]+)\1\s*\)/gi)].map(
    (match) => match[2],
  );
  assert.equal(
    urls.length,
    [...css.matchAll(/\burl\s*\(/gi)].length,
    "Every CSS URL must be recognized.",
  );
  assert.deepEqual(urls.sort(), [
    "./Lato-Black.ttf",
    "./Lato-Bold.ttf",
    "./Lato-Regular.ttf",
    "./LibreBaskerville-Variable.ttf",
  ]);
  assert.match(css, /font-family:\s*"Harborline Lato"/);
  assert.match(css, /font-family:\s*"Harborline Libre Baskerville"/);

  for (const path of urls) {
    const bytes = readFileSync(new URL(path, new URL("assets/fonts/", repo)));
    assert.equal(
      bytes.readUInt32BE(0),
      0x00010000,
      `${path} is not a TrueType font.`,
    );
  }
  for (const license of ["Lato-OFL.txt", "LibreBaskerville-OFL.txt"]) {
    assert.match(textFile(`assets/fonts/${license}`), /SIL OPEN FONT LICENSE/i);
  }
});

function luminance(color: string): number {
  assert.match(color, /^#[0-9a-f]{6}$/i);
  const rgb = [1, 3, 5].map((offset) => {
    const channel = parseInt(color.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

test("published foreground roles remain readable on their paired surfaces", () => {
  const tree = mapping(
    parseDocument(textFile("themes/harborline.yaml")).toJS(),
    "theme",
  );
  const { modes, ...common } = mapping(tree.Harborline, "Harborline");
  const base = variables(common, "Harborline");
  const pairs = [
    ["ink", "surface"],
    ["muted", "surface"],
    ["good", "good-bg"],
    ["caution", "caution-bg"],
    ["hero-text", "hero-background"],
    ["hero-muted", "hero-background"],
    ["drawer-ink", "drawer-surface"],
    ["drawer-muted", "drawer-surface"],
    ["drawer-ink", "drawer-raised"],
    ["drawer-muted", "drawer-raised"],
    ["drawer-accent", "drawer-surface"],
  ];
  for (const [mode, values] of Object.entries(mapping(modes, "modes"))) {
    const tokens = { ...base, ...variables(values, mode) };
    for (const [fg, bg] of pairs) {
      const a = luminance(tokens[`harborline-${fg}`]);
      const b = luminance(tokens[`harborline-${bg}`]);
      const contrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      assert(contrast >= 4.5, `${mode} ${fg}/${bg}: ${contrast.toFixed(2)}:1`);
    }
  }
});

test("drawer roles preserve a distinct surface in each palette", () => {
  const theme = parseDocument(textFile("themes/harborline.yaml")).toJS()
    .Harborline;
  const { light, dark } = theme.modes;
  for (const tokens of [light, dark]) {
    for (const key of ["surface", "raised", "ink", "muted", "line", "accent"]) {
      assert.match(tokens["harborline-drawer-" + key], /^#[0-9a-f]{6}$/i);
    }
    assert.notEqual(
      tokens["harborline-drawer-surface"],
      tokens["harborline-surface"],
    );
  }
  assert.equal(light["harborline-drawer-surface"], "#F6F8FC");
  assert.equal(light["harborline-drawer-raised"], "#E8EFF7");
  assert.equal(light["harborline-drawer-ink"], "#132740");
  assert.equal(light["harborline-drawer-muted"], "#485F79");
});
