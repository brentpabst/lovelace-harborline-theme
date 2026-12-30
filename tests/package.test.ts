import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseDocument } from "yaml";
import { contrastRatio, luminance, opaqueOnBackdrop } from "./contrast.ts";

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
        /^[a-z][a-z0-9_-]*$/,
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

test("native color roles and RGB variants follow both Harborline modes", () => {
  const theme = parseDocument(textFile("themes/harborline.yaml")).toJS()
    .Harborline;
  const { modes, ...base } = theme;
  const keys = [
    "ha-color-surface-default",
    "ha-color-form-background",
    "ha-color-text-primary",
    "ha-color-text-link",
    "ha-color-focus",
    "ha-dialog-surface-background",
    "sidebar-background-color",
    "app-header-edit-background-color",
    "input-fill-color",
    "slider-color",
    "state-active-color",
    "state-switch-active-color",
    "state-light-active-color",
    "state-climate-heat-cool-color",
    "state-lock-unlocked-color",
    "state-alarm_control_panel-triggered-color",
    "error-color",
    "success-color",
    "warning-color",
    "info-color",
  ];
  const roles = ["primary", "neutral", "danger", "warning", "success"];
  const steps = [
    "05",
    "10",
    "20",
    "30",
    "40",
    "50",
    "60",
    "70",
    "80",
    "90",
    "95",
  ];
  for (const [mode, values] of Object.entries(modes)) {
    const tokens = { ...base, ...mapping(values, mode) } as Record<
      string,
      string
    >;
    function resolve(name: string, visited = new Set<string>()): string {
      assert(!visited.has(name), "Circular dependency " + name);
      visited.add(name);
      const value = tokens[name];
      assert(value, `Missing ${mode} ${name}`);
      const reference = value.match(/^var\(--([\w-]+)\)$/);
      return reference ? resolve(reference[1], visited) : value;
    }
    for (const key of keys) assert.match(resolve(key), /^#[\da-f]{6}$/i);
    for (const role of ["primary", "neutral"]) {
      const colors = steps.map((step) =>
        luminance(resolve(`ha-color-${role}-${step}`)),
      );
      assert(
        colors.every((value, i) => i === 0 || value > colors[i - 1]),
        `${mode} ${role} ramp must increase in luminance`,
      );
    }
    for (const key of [
      "primary-color",
      "accent-color",
      "primary-text-color",
      "secondary-text-color",
      "text-primary-color",
      "card-background-color",
      "warning-color",
      "error-color",
      "success-color",
      "info-color",
    ]) {
      const value = resolve(key);
      assert.equal(
        resolve("rgb-" + key),
        [1, 3, 5]
          .map((offset) => parseInt(value.slice(offset, offset + 2), 16))
          .join(", "),
      );
    }
    for (const role of roles) {
      for (const strength of ["quiet", "normal", "loud"]) {
        for (const state of ["resting", "hover", "active"]) {
          const fill = `ha-color-fill-${role}-${strength}-${state}`;
          // Primary and neutral quiet/normal follow the native ramp; loud and
          // all status fills are explicitly paired and tested.
          if (!Object.hasOwn(tokens, fill)) continue;
          const fg = luminance(resolve(`ha-color-on-${role}-${strength}`));
          const bg = luminance(resolve(fill));
          assert(
            (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) >= 4.5,
            `${mode}: ${fill}`,
          );
        }
      }
    }
  }
});

// homeassistant/core demo water_heater.py operation_list literals.
const DEMO_WATER_HEATER_OPERATIONS = [
  "eco",
  "electric",
  "performance",
  "high_demand",
  "heat_pump",
  "gas",
  "off",
] as const;

// homeassistant/frontend color.globals.ts state-water_heater-*-color keys (minus "off").
const HA_WATER_HEATER_STATE_OPERATIONS = [
  "eco",
  "electric",
  "gas",
  "heat_pump",
  "high_demand",
  "performance",
] as const;

test("water heater state color tokens use native operation literals", () => {
  const theme = parseDocument(textFile("themes/harborline.yaml")).toJS()
    .Harborline;
  const tokens = variables(
    Object.fromEntries(
      Object.entries(theme).filter(([key]) => key !== "modes"),
    ),
    "Harborline",
  );
  for (const operation of DEMO_WATER_HEATER_OPERATIONS) {
    if (operation === "off") continue;
    const key = `state-water_heater-${operation}-color`;
    assert(
      Object.hasOwn(tokens, key),
      `Missing Harborline override for demo operation ${operation}`,
    );
  }
  assert.equal(
    tokens["state-water_heater-heat_pump-color"],
    "var(--harborline-native-heat)",
    "Heat pump palette role must stay on the native heat role.",
  );
  assert.equal(
    tokens["state-water_heater-high_demand-color"],
    "var(--harborline-native-warning)",
    "High demand palette role must stay on the native warning role.",
  );
  for (const operation of HA_WATER_HEATER_STATE_OPERATIONS) {
    const hyphenated = operation.replaceAll("_", "-");
    if (hyphenated === operation) continue;
    assert(
      !Object.hasOwn(tokens, `state-water_heater-${hyphenated}-color`),
      `Hyphenated token state-water_heater-${hyphenated}-color does not match HA state ${operation}`,
    );
  }
});

test("native state fills balance white selected control glyphs and card contrast", () => {
  const theme = parseDocument(textFile("themes/harborline.yaml")).toJS()
    .Harborline;
  const contrast = (a: string, b: string) => {
    const x = luminance(a);
    const y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  for (const mode of ["light", "dark"]) {
    const tokens = theme.modes[mode];
    for (const role of [
      "primary",
      "inactive",
      "success",
      "error",
      "info",
      "warning",
      "heat",
    ]) {
      const fill = tokens["harborline-native-" + role];
      // Icon-only native state fills may keep the lighter info/heat palette; text
      // uses dedicated roles such as harborline-native-fan (tested separately).
      const min = ["info", "heat"].includes(role) ? 3 : 4.5;
      assert(
        contrast(fill, "#FFFFFF") >= min,
        `${mode} ${role}: selected control foreground`,
      );
      assert(
        contrast(fill, tokens["harborline-surface"]) >= 3,
        `${mode} ${role}: native state icon`,
      );
    }
  }
});

test("native fan active fill meets text contrast for numbered speed buttons", () => {
  const theme = parseDocument(textFile("themes/harborline.yaml")).toJS()
    .Harborline;
  const { modes, ...base } = theme;
  const contrast = (a: string, b: string) => {
    const x = luminance(a);
    const y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  assert.equal(
    base["state-fan-active-color"],
    "var(--harborline-native-fan)",
    "Fan tiles must use the text-capable native fan role.",
  );
  for (const mode of ["light", "dark"]) {
    const tokens = {
      ...base,
      ...modes[mode],
    } as Record<string, string>;
    const resolve = (name: string, visited = new Set<string>()): string => {
      assert(!visited.has(name), `Circular dependency ${name}`);
      visited.add(name);
      const value = tokens[name];
      assert(value, `Missing ${mode} ${name}`);
      const reference = value.match(/^var\(--([\w-]+)\)$/);
      return reference ? resolve(reference[1], visited) : value;
    };
    const fill = resolve("harborline-native-fan");
    const surface = tokens["harborline-surface"];
    assert(
      contrast(fill, "#FFFFFF") >= 4.5,
      `${mode} fan: selected speed label on fill ${fill}`,
    );
    assert(
      contrast(fill, surface) >= 3,
      `${mode} fan: active fill on card surface`,
    );
  }
});

test("contrast ratio composites transparent paints over measured backdrop", () => {
  const white = "rgb(255, 255, 255)";
  const solidFan = "rgb(82, 118, 164)";
  const translucentFan = "rgba(82, 118, 164, 0.5)";
  assert.equal(opaqueOnBackdrop(solidFan, white), solidFan);
  assert(
    contrastRatio(white, solidFan) >= 4.5,
    "opaque fan fill vs white label",
  );
  assert(
    contrastRatio(white, translucentFan, white) <
      contrastRatio(white, solidFan),
    "half-opacity fan fill must composite before ratio",
  );
  assert.throws(
    () => contrastRatio(white, translucentFan),
    /Backdrop required/,
  );
});

test("numbered fan speeds at fifty percent use selected white foreground", () => {
  const step = 25;
  const percentage = 50;
  const speedCount = Math.round(100 / step) + 1;
  const speedIndex = Math.round(percentage / step);
  const speeds =
    speedCount <= 4
      ? ["off", "low", "medium", "high"].slice(0, speedCount)
      : [
          "off",
          ...Array.from({ length: speedCount - 1 }, (_, i) => `${i + 1}`),
        ];
  assert.deepEqual(speeds, ["off", "1", "2", "3", "4"]);
  assert.equal(speeds[speedIndex], "2");
  const selectedForeground = "#FFFFFF";
  const darkInfoFill = "#6893BB";
  const ratio =
    (Math.max(luminance(selectedForeground), luminance(darkInfoFill)) + 0.05) /
    (Math.min(luminance(selectedForeground), luminance(darkInfoFill)) + 0.05);
  assert(
    ratio < 4.5,
    `Regression guard: dark info fill must not pass text contrast (${ratio.toFixed(2)}:1).`,
  );
});
