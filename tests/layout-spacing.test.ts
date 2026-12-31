import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseDocument } from "yaml";

const repo = new URL("../", import.meta.url);
const themeYaml = () =>
  parseDocument(readFileSync(new URL("themes/harborline.yaml", repo), "utf8"), {
    strict: true,
    uniqueKeys: true,
  }).toJS().Harborline as Record<string, unknown>;

function baseTokens(tree: Record<string, unknown>): Record<string, string> {
  const common = { ...tree };
  delete common.modes;
  return common as Record<string, string>;
}

test("layout spacing tokens live in the shared theme base and match Cards #352 geometry", () => {
  const base = baseTokens(themeYaml());
  const spacing = {
    "harborline-card-gutter": "16px",
    "harborline-page-heading-gutter": "var(--harborline-card-gutter)",
    "harborline-page-heading-padding-inline-start":
      "calc(var(--harborline-page-heading-gutter) + 4px)",
    "harborline-page-heading-padding-inline-end":
      "var(--harborline-page-heading-gutter)",
    "harborline-page-heading-padding-block-start": "2px",
    "harborline-page-heading-padding-block-end": "6px",
    "harborline-page-heading-eyebrow-font-size": "12px",
    "harborline-page-heading-eyebrow-line-height": "1.4",
    "harborline-page-heading-eyebrow-row-gap": "4px",
  };
  for (const [key, value] of Object.entries(spacing)) {
    assert.equal(base[key], value, key);
  }
  const modes = themeYaml().modes as Record<string, Record<string, string>>;
  for (const mode of Object.keys(modes)) {
    for (const key of Object.keys(spacing)) {
      assert.equal(
        modes[mode][key],
        undefined,
        `${key} must not vary by ${mode} mode`,
      );
    }
  }
});

test("page heading gutter aliases the card gutter without duplicating length tokens", () => {
  const base = baseTokens(themeYaml());
  assert.match(
    base["harborline-page-heading-padding-inline-start"],
    /var\(--harborline-page-heading-gutter\)/,
  );
  assert.equal(
    base["harborline-page-heading-padding-inline-end"],
    "var(--harborline-page-heading-gutter)",
  );
  assert.equal(
    base["harborline-page-heading-gutter"],
    "var(--harborline-card-gutter)",
  );
});
