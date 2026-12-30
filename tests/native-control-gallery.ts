/** Actual HA Core + built-in demo integration, no custom cards or household data. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Locator, type Page } from "playwright";
import { stringify } from "yaml";

const image = "ghcr.io/home-assistant/home-assistant:2026.12.3";
const DESKTOP_VIEWPORT = { width: 1440, height: 1240 };
const PHONE_VIEWPORT = { width: 390, height: 844 };
const PHONE_TILE_MIN_WIDTH = 300;
const PHONE_LONG_LABEL =
  "Away with long narrow-width label text for phone layout";
const KNOWN_UPSTREAM_UNAVAILABLE_PAGEERROR =
  /^TypeError: Cannot read properties of undefined \(reading 'toString'\)$/;
const KNOWN_UPSTREAM_UNAVAILABLE_PAGEERROR_MESSAGE =
  /^Cannot read properties of undefined \(reading 'toString'\)$/;

function pageErrorLabel(error: Error): string {
  const message = error.message?.trim() ?? "";
  const name = error.name?.trim() ?? "";
  if (name && message && !message.startsWith(name)) {
    return `${name}: ${message}`;
  }
  return message || name;
}

function isKnownUpstreamUnavailablePageError(error: Error): boolean {
  const label = pageErrorLabel(error);
  return (
    KNOWN_UPSTREAM_UNAVAILABLE_PAGEERROR.test(label) ||
    KNOWN_UPSTREAM_UNAVAILABLE_PAGEERROR_MESSAGE.test(error.message)
  );
}
const PHONE_RELATIVE_TIME =
  /(\d+[\s\u00a0\u202f]+(second|minute|hour)s?[\s\u00a0\u202f]+ago|^now$|just\s+now|a\s+(second|minute)\s+ago|\d+[\s\u00a0\u202f]*sec\.?[\s\u00a0\u202f]+ago)/i;
/** Phone-matrix tiles that expose a native ha-control-* feature the test exercises. */
const PHONE_FEATURE_NATIVE_CONTROL_TAGS = [
  "ha-control-switch",
  "ha-control-slider",
  "ha-control-button",
  "ha-control-select",
] as const;
const MIN_PHONE_EXERCISED_NATIVE_CONTROLS = 5;

type StateRequest = (path: string, init?: RequestInit) => Promise<Response>;
type EntityStateBody = {
  state: string;
  last_updated?: string;
  attributes: Record<string, unknown>;
};

async function readEntity(
  req: StateRequest,
  headers: Record<string, string>,
  entityId: string,
): Promise<EntityStateBody> {
  const response = await req("/api/states/" + encodeURIComponent(entityId), {
    headers,
  });
  assert(response.ok, "State read " + entityId);
  return (await response.json()) as EntityStateBody;
}

async function readEntityState(
  req: StateRequest,
  headers: Record<string, string>,
  entityId: string,
): Promise<string> {
  return (await readEntity(req, headers, entityId)).state;
}

function phoneButtonRelativeLabelFromText(text: string): string {
  const match = text.match(PHONE_RELATIVE_TIME);
  return match ? match[0] : text.trim();
}

async function readPhoneButtonRelativeFromTile(tile: Locator): Promise<string> {
  const flattened = await tile.evaluate((root) => {
    const parts: string[] = [];
    const visit = (node: Element | ShadowRoot) => {
      if (node instanceof Element && node.shadowRoot) {
        visit(node.shadowRoot);
      }
      const container = node instanceof ShadowRoot ? node : node;
      for (const child of container.childNodes) {
        if (child instanceof Element) {
          visit(child);
        } else if (child.nodeType === Node.TEXT_NODE) {
          const text = child.textContent?.trim();
          if (text) parts.push(text);
        }
      }
    };
    visit(root);
    return parts.join(" ").replace(/\s+/g, " ").trim();
  });
  const fromWalk = phoneButtonRelativeLabelFromText(flattened);
  if (PHONE_RELATIVE_TIME.test(fromWalk)) return fromWalk;
  const display = tile.locator("state-display").first();
  if ((await display.count()) > 0) {
    const displayText = (await display.innerText()).replace(/\s+/g, " ").trim();
    const fromDisplay = phoneButtonRelativeLabelFromText(displayText);
    if (PHONE_RELATIVE_TIME.test(fromDisplay)) return fromDisplay;
  }
  return fromWalk;
}

/** Caller must already confirm the press via REST and hass state. */
async function waitForPhoneButtonRelativeTimeUi(tile: Locator, label: string) {
  const deadline = Date.now() + 15_000;
  let last = "";
  while (Date.now() < deadline) {
    last = await readPhoneButtonRelativeFromTile(tile);
    if (PHONE_RELATIVE_TIME.test(last)) return last;
    await delay(250);
  }
  assert.match(
    last,
    PHONE_RELATIVE_TIME,
    `${label}: visible state shows relative last-press time (last "${last}")`,
  );
  return last;
}

async function waitForInputButtonPressRecorded(
  req: StateRequest,
  headers: Record<string, string>,
  entityId: string,
  before: EntityStateBody,
  pressedAfterMs: number,
  label: string,
) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const after = await readEntity(req, headers, entityId);
    const stateMoved =
      after.state !== before.state ||
      after.last_updated !== before.last_updated;
    if (stateMoved) {
      const anchorCandidates = [
        after.attributes.last_triggered,
        after.last_updated,
        after.state,
      ].filter((value) => typeof value === "string");
      const anchors = anchorCandidates
        .map((value) => Date.parse(String(value)))
        .filter((value) => !Number.isNaN(value));
      assert(anchors.length > 0, `${label}: press timestamp parseable`);
      assert(
        anchors.some((anchor) => anchor >= pressedAfterMs - 10_000),
        `${label}: server state timestamp not after native press`,
      );
      return after;
    }
    await delay(200);
  }
  assert.fail(`${label} — server state did not record press for ${entityId}`);
}

async function assertPhoneButtonRelativeTimeAlignsWithState(
  tile: Locator,
  after: EntityStateBody,
  label: string,
) {
  const relative = tile.locator("ha-relative-time").first();
  if ((await relative.count()) === 0) return;
  const uiMs = await relative.evaluate((el) => {
    const attr = el.getAttribute("datetime");
    if (attr) return Date.parse(attr);
    const host = el as HTMLElement & { datetime?: string };
    if (typeof host.datetime === "string") return Date.parse(host.datetime);
    return Number.NaN;
  });
  const serverRaw =
    after.last_updated ??
    (typeof after.attributes.last_triggered === "string"
      ? after.attributes.last_triggered
      : undefined);
  if (typeof serverRaw !== "string") return;
  const serverMs = Date.parse(serverRaw);
  if (Number.isNaN(uiMs) || Number.isNaN(serverMs)) return;
  assert(
    Math.abs(uiMs - serverMs) < 120_000,
    `${label}: relative-time datetime aligns with server press timestamp`,
  );
}

async function assertPhoneMatrixGeometry(page: Page, mode: string) {
  const minControls = MIN_PHONE_EXERCISED_NATIVE_CONTROLS;
  const featureControlTags: string[] = [...PHONE_FEATURE_NATIVE_CONTROL_TAGS];
  const result = await page.evaluate(
    ({ featureControlTags: controlTags }) => {
      const tolerancePx = 1;
      const minTouchPx = 4;
      const overflowPaths: string[] = [];
      const boundIssues: string[] = [];
      const shadowHostTags = (html: HTMLElement) => {
        const tags: string[] = [];
        let node: Node | null = html;
        while (node) {
          if (node instanceof ShadowRoot && node.host instanceof HTMLElement) {
            tags.push(node.host.tagName.toLowerCase());
            node = node.host;
          } else {
            node = node.parentNode;
          }
        }
        return tags;
      };
      const decorativeOverflowIgnored = (html: HTMLElement) => {
        if (html.closest("ha-tile-info")) return true;
        if (html.closest("ha-tab-group")) return true;
        if (shadowHostTags(html).includes("ha-tab-group")) return true;
        const tag = html.tagName.toLowerCase();
        if (tag === "ha-ripple") return true;
        if (
          tag === "wa-button" &&
          (html.closest("ha-tab-group") ||
            shadowHostTags(html).includes("ha-tab-group"))
        ) {
          return true;
        }
        return false;
      };
      const isHaControlHost = (html: HTMLElement) =>
        html.tagName.toLowerCase().startsWith("ha-control-");
      const nestedInHaControlShadow = (html: HTMLElement) =>
        shadowHostTags(html).some((hostTag) =>
          hostTag.startsWith("ha-control-"),
        );
      const internalControlMarkupIgnored = (html: HTMLElement) =>
        nestedInHaControlShadow(html) && !isHaControlHost(html);
      const findPhoneTileHost = (control: HTMLElement) => {
        let node: Node | null = control;
        while (node) {
          if (
            node instanceof HTMLElement &&
            node.tagName.toLowerCase() === "hui-tile-card"
          ) {
            return node;
          }
          if (node instanceof ShadowRoot && node.host instanceof HTMLElement) {
            if (node.host.tagName.toLowerCase() === "hui-tile-card") {
              return node.host;
            }
            node = node.host;
          } else {
            node = node.parentNode;
          }
        }
        return null;
      };
      const tileRectFor = (html: HTMLElement) => {
        const tile = findPhoneTileHost(html);
        return tile ? tile.getBoundingClientRect() : null;
      };
      const spillsOutside = (html: HTMLElement) => {
        const style = getComputedStyle(html);
        if (style.display === "none" || style.visibility === "hidden") {
          return false;
        }
        const rect = html.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return false;
        if (rect.right > window.innerWidth + tolerancePx) return true;
        if (rect.left < -tolerancePx) return true;
        const tileRect = tileRectFor(html);
        if (tileRect) {
          if (rect.right > tileRect.right + tolerancePx) return true;
          if (rect.left < tileRect.left - tolerancePx) return true;
        }
        return false;
      };
      const overflows = (html: HTMLElement) => {
        if (decorativeOverflowIgnored(html)) return false;
        if (internalControlMarkupIgnored(html)) return false;
        if (isHaControlHost(html)) return spillsOutside(html);
        if (html.scrollWidth <= html.clientWidth + tolerancePx) return false;
        const style = getComputedStyle(html);
        if (style.display === "none" || style.visibility === "hidden") {
          return false;
        }
        if (html.clientWidth === 0 && html.clientHeight === 0) return false;
        return true;
      };
      const walkOverflow = (root: Element | ShadowRoot, path: string) => {
        if (root instanceof HTMLElement && overflows(root)) {
          overflowPaths.push(path);
        }
        if (root instanceof Element && root.shadowRoot) {
          walkOverflow(root.shadowRoot, `${path}/shadow-root`);
        }
        const parent = root instanceof ShadowRoot ? root : root;
        if (parent instanceof Element || parent instanceof ShadowRoot) {
          for (const child of parent.children) {
            if (child instanceof HTMLElement) {
              walkOverflow(child, `${path}>${child.tagName.toLowerCase()}`);
            }
          }
        }
      };
      const insideTileCardFeature = (control: HTMLElement) => {
        if (control.closest("hui-card-features")) return true;
        return shadowHostTags(control).some(
          (hostTag) =>
            hostTag === "hui-card-features" || hostTag.endsWith("card-feature"),
        );
      };
      const exercisedControls: string[] = [];
      const recordControlBounds = (control: HTMLElement, path: string) => {
        const tile = findPhoneTileHost(control);
        if (!tile || !insideTileCardFeature(control)) return;
        const tag = control.tagName.toLowerCase();
        if (!controlTags.includes(tag)) return;
        const tileRect = tile.getBoundingClientRect();
        const rect = control.getBoundingClientRect();
        exercisedControls.push(tag);
        const problems: string[] = [];
        if (rect.width < minTouchPx || rect.height < minTouchPx) {
          problems.push(
            `size ${rect.width.toFixed(1)}x${rect.height.toFixed(1)}`,
          );
        }
        if (rect.right > window.innerWidth + tolerancePx) {
          problems.push("past viewport right");
        }
        if (rect.left < -tolerancePx) problems.push("past viewport left");
        if (rect.right > tileRect.right + tolerancePx) {
          problems.push("past tile right");
        }
        if (rect.left < tileRect.left - tolerancePx) {
          problems.push("past tile left");
        }
        if (problems.length > 0) {
          boundIssues.push(`${path} (${tag}): ${problems.join(", ")}`);
        }
      };
      const walkControls = (root: Element | ShadowRoot, path: string) => {
        if (root instanceof HTMLElement) {
          const tag = root.tagName.toLowerCase();
          if (controlTags.includes(tag)) recordControlBounds(root, path);
        }
        if (root instanceof Element && root.shadowRoot) {
          walkControls(root.shadowRoot, `${path}/shadow-root`);
        }
        const parent = root instanceof ShadowRoot ? root : root;
        if (parent instanceof Element || parent instanceof ShadowRoot) {
          for (const child of parent.children) {
            if (child instanceof HTMLElement) {
              walkControls(child, `${path}>${child.tagName.toLowerCase()}`);
            }
          }
        }
      };
      for (const root of [document.documentElement, document.body]) {
        if (overflows(root)) {
          overflowPaths.push(`page:${root.tagName.toLowerCase()}`);
        }
      }
      if (
        document.documentElement.scrollWidth >
        window.innerWidth + tolerancePx
      ) {
        overflowPaths.push("page:viewport-horizontal-scroll");
      }
      const host =
        document.querySelector("hui-view") ??
        document.querySelector("home-assistant");
      if (host) walkOverflow(host, "matrix-root");
      if (host) walkControls(host, "matrix-root");
      return {
        overflowPaths,
        boundIssues,
        exercisedControlCount: exercisedControls.length,
        exercisedControlTags: exercisedControls,
      };
    },
    { featureControlTags },
  );
  assert.deepEqual(
    result.overflowPaths,
    [],
    `${mode}: phone-matrix horizontal overflow at ${result.overflowPaths.join(", ")}`,
  );
  assert(
    result.exercisedControlCount >= minControls,
    `${mode}: phone-matrix exercised ${result.exercisedControlCount} native feature controls (need >= ${minControls}); tags=${result.exercisedControlTags.join(", ")}`,
  );
  assert.deepEqual(
    result.boundIssues,
    [],
    `${mode}: phone-matrix native control bounds — ${result.boundIssues.join("; ")}`,
  );
}

async function assertNoHorizontalOverflow(target: Locator, label: string) {
  const failures = await target.evaluate((tileRoot) => {
    const tileRect = tileRoot.getBoundingClientRect();
    const tolerancePx = 1;
    const paths: string[] = [];
    const shadowHostTags = (html: HTMLElement) => {
      const tags: string[] = [];
      let node: Node | null = html;
      while (node) {
        if (node instanceof ShadowRoot && node.host instanceof HTMLElement) {
          tags.push(node.host.tagName.toLowerCase());
          node = node.host;
        } else {
          node = node.parentNode;
        }
      }
      return tags;
    };
    const decorativeOverflowIgnored = (html: HTMLElement) => {
      if (html.closest("ha-tile-info")) return true;
      if (html.closest("ha-tab-group")) return true;
      if (shadowHostTags(html).includes("ha-tab-group")) return true;
      const tag = html.tagName.toLowerCase();
      if (tag === "ha-ripple") return true;
      return false;
    };
    const isHaControlHost = (html: HTMLElement) =>
      html.tagName.toLowerCase().startsWith("ha-control-");
    const nestedInHaControlShadow = (html: HTMLElement) =>
      shadowHostTags(html).some((hostTag) => hostTag.startsWith("ha-control-"));
    const internalControlMarkupIgnored = (html: HTMLElement) =>
      nestedInHaControlShadow(html) && !isHaControlHost(html);
    const spillsOutside = (html: HTMLElement) => {
      const style = getComputedStyle(html);
      if (style.display === "none" || style.visibility === "hidden") {
        return false;
      }
      const rect = html.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      if (rect.right > window.innerWidth + tolerancePx) return true;
      if (rect.left < -tolerancePx) return true;
      if (rect.right > tileRect.right + tolerancePx) return true;
      if (rect.left < tileRect.left - tolerancePx) return true;
      return false;
    };
    const overflows = (html: HTMLElement) => {
      if (decorativeOverflowIgnored(html)) return false;
      if (internalControlMarkupIgnored(html)) return false;
      if (isHaControlHost(html)) return spillsOutside(html);
      if (html.scrollWidth <= html.clientWidth + tolerancePx) return false;
      const style = getComputedStyle(html);
      if (style.display === "none" || style.visibility === "hidden") {
        return false;
      }
      if (html.clientWidth === 0 && html.clientHeight === 0) return false;
      return true;
    };
    const walk = (root: Element | ShadowRoot, path: string) => {
      if (root instanceof HTMLElement && overflows(root)) paths.push(path);
      if (root instanceof Element && root.shadowRoot) {
        walk(root.shadowRoot, `${path}/shadow-root`);
      }
      const parent = root instanceof ShadowRoot ? root : root;
      if (parent instanceof Element || parent instanceof ShadowRoot) {
        for (const child of parent.children) {
          if (child instanceof HTMLElement) {
            walk(child, `${path}>${child.tagName.toLowerCase()}`);
          }
        }
      }
    };
    walk(tileRoot, "tile");
    return paths;
  });
  assert.deepEqual(
    failures,
    [],
    label + " horizontal overflow at " + failures.join(", "),
  );
}

async function assertPhoneTileVisible(
  target: Locator,
  mode: string,
  label: string,
) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  assert(box, `${mode}: ${label} bounding box`);
  assert(
    box.width >= PHONE_TILE_MIN_WIDTH,
    `${mode}: ${label} tile width ${box.width}px`,
  );
  await target.getByText(label, { exact: false }).waitFor({ state: "visible" });
  await assertNoHorizontalOverflow(target, `${mode}: ${label} tile overflow`);
}

function phoneLongSelectTile(page: Page) {
  return page
    .locator("hui-tile-card ha-card")
    .filter({ hasText: PHONE_LONG_LABEL, visible: true })
    .first();
}

function phoneTileHost(page: Page, label: string) {
  return page
    .locator("hui-tile-card")
    .filter({
      has: page.getByText(label, { exact: true }),
      visible: true,
    })
    .first();
}

function phoneTile(page: Page, label: string) {
  return phoneTileHost(page, label).locator("ha-card").first();
}

/** ha-control-* often expose disabled as a Lit property, not a host attribute. */
async function evaluateNativeControlDisabled(
  control: Locator,
): Promise<boolean> {
  return control.evaluate((el) => {
    const host = el as HTMLElement & { disabled?: boolean };
    if (host.disabled === true) return true;
    if (el.hasAttribute("disabled") || el.matches(":disabled")) return true;
    const root = el.shadowRoot;
    if (!root) return false;
    const roleSwitch = root.querySelector('[role="switch"]');
    if (roleSwitch instanceof HTMLElement) {
      if (
        roleSwitch.hasAttribute("disabled") ||
        roleSwitch.matches(":disabled")
      ) {
        return true;
      }
      if (roleSwitch.getAttribute("aria-disabled") === "true") return true;
    }
    return root.querySelector("[disabled], [aria-disabled='true']") !== null;
  });
}

async function applyHarborlineTheme(page: Page, mode: "light" | "dark") {
  await page.waitForFunction(() =>
    Boolean(
      (
        document.querySelector("home-assistant") as unknown as {
          hass?: { connection?: unknown };
        }
      )?.hass?.connection,
    ),
  );
  await page.evaluate(async (palette) => {
    const app = document.querySelector("home-assistant") as unknown as {
      hass: {
        connection: {
          sendMessagePromise: (
            message: Record<string, unknown>,
          ) => Promise<unknown>;
        };
      };
    };
    await app.hass.connection.sendMessagePromise({
      type: "frontend/set_user_data",
      key: "theme",
      value: { theme: "Harborline", dark: palette === "dark" },
    });
  }, mode);
  await page.waitForFunction((expected) => {
    const app = document.querySelector("home-assistant") as unknown as {
      hass?: {
        selectedTheme?: { theme?: string; dark?: boolean };
        themes?: { darkMode?: boolean };
      };
    };
    return (
      app.hass?.selectedTheme?.theme === "Harborline" &&
      app.hass.themes?.darkMode === (expected === "dark")
    );
  }, mode);
  await page.evaluate(() => document.fonts.ready);
}

async function waitForEntityState(
  req: StateRequest,
  headers: Record<string, string>,
  entityId: string,
  expected: string,
  label: string,
) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if ((await readEntityState(req, headers, entityId)) === expected) return;
    await delay(200);
  }
  assert.fail(label + " — entity " + entityId + " did not reach " + expected);
}

async function exercisePhoneInteractionMatrix(
  page: Page,
  origin: string,
  mode: "light" | "dark",
  req: StateRequest,
  headers: Record<string, string>,
  json: (body: unknown, headers?: Record<string, string>) => RequestInit,
  phoneLeakEntityId: string,
  outputDir: string,
  manifestCaptures: unknown[],
) {
  const entities = {
    toggle: "input_boolean.gallery_phone_toggle",
    select: "input_select.gallery_phone_select",
    slider: "input_number.gallery_phone_slider",
    disabled: "input_number.gallery_phone_disabled",
    button: "input_button.gallery_phone_press",
    leak: phoneLeakEntityId,
  };

  assert(
    (
      await req("/api/states/" + encodeURIComponent(entities.toggle), {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ state: "off" }),
      })
    ).ok,
    "Reset phone toggle entity",
  );
  assert(
    (
      await req(
        "/api/services/input_select/select_option",
        json({ entity_id: entities.select, option: "Home" }, headers),
      )
    ).ok,
    "Reset phone select",
  );
  assert(
    (
      await req(
        "/api/services/input_number/set_value",
        json({ entity_id: entities.slider, value: 45 }, headers),
      )
    ).ok,
    "Reset phone slider",
  );
  assert(
    (
      await req("/api/states/" + encodeURIComponent(entities.disabled), {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ state: "60" }),
      })
    ).ok,
    "Reset fixed level entity",
  );

  await page.goto(origin + "/lovelace-gallery/phone-matrix");
  await applyHarborlineTheme(page, mode);
  await phoneTile(page, "Phone Toggle").waitFor({ state: "visible" });
  await delay(500);

  assert.equal(
    await page.locator("hui-error-card").count(),
    0,
    `${mode}: phone-matrix native card errors`,
  );

  const toggleTile = phoneTile(page, "Phone Toggle");
  await assertPhoneTileVisible(toggleTile, mode, "Phone Toggle");
  const toggleSwitch = toggleTile.locator(
    "hui-toggle-card-feature ha-control-switch",
  );
  await toggleSwitch.waitFor({ state: "visible" });
  assert.equal(
    await readEntityState(req, headers, entities.toggle),
    "off",
    `${mode}: phone toggle initial`,
  );
  await toggleSwitch.tap();
  await waitForEntityState(
    req,
    headers,
    entities.toggle,
    "on",
    `${mode}: phone toggle touch`,
  );

  await toggleSwitch.focus();
  const toggleFocused = await toggleSwitch.evaluate((el) => {
    if (el === document.activeElement) return true;
    const root = el.getRootNode();
    if (root instanceof ShadowRoot && root.activeElement === el) return true;
    return el.shadowRoot?.activeElement !== null;
  });
  assert(toggleFocused, `${mode}: phone toggle is keyboard focusable`);
  await page.keyboard.press(" ");
  await waitForEntityState(
    req,
    headers,
    entities.toggle,
    "off",
    `${mode}: phone toggle keyboard`,
  );
  const selectTile = phoneLongSelectTile(page);
  await selectTile.waitFor({ state: "visible" });
  await assertPhoneTileVisible(
    selectTile,
    mode,
    "narrow-width label text for phone layout",
  );
  const selectMeta = await readEntity(req, headers, entities.select);
  assert.equal(
    selectMeta.attributes.friendly_name,
    PHONE_LONG_LABEL,
    `${mode}: narrow select synthetic entity label`,
  );
  assert.ok(
    (await selectTile.innerText()).includes(PHONE_LONG_LABEL),
    `${mode}: narrow select long label visible in tile UI`,
  );
  const selectFeature = selectTile.locator("hui-select-options-card-feature");
  const selectReadyDeadline = Date.now() + 30_000;
  let selectHostReady = false;
  while (!selectHostReady && Date.now() < selectReadyDeadline) {
    selectHostReady = await selectFeature.evaluate((host) => {
      const root = host.shadowRoot ?? host;
      return (
        host.getBoundingClientRect().height > 0 &&
        (root.querySelector("ha-control-select") !== null ||
          root.querySelector("ha-select") !== null)
      );
    });
    if (!selectHostReady) await delay(250);
  }
  assert(selectHostReady, `${mode}: phone select feature host`);
  const selectControl = selectFeature.locator("ha-control-select, ha-select");
  await selectControl.waitFor({ state: "visible" });
  const awayOption = selectControl.getByRole("radio", {
    name: "Away",
    exact: true,
  });
  await awayOption.waitFor({ state: "visible" });
  await awayOption.tap();
  await waitForEntityState(
    req,
    headers,
    entities.select,
    "Away",
    `${mode}: phone select touch`,
  );
  await selectTile
    .locator("state-display")
    .getByText("Away", { exact: true })
    .waitFor({ state: "visible" });
  const sleepOption = selectControl.getByRole("radio", {
    name: "Sleep",
    exact: true,
  });
  await sleepOption.focus();
  const sleepOptionFocused = await sleepOption.evaluate((el) => {
    if (el === document.activeElement) return true;
    const root = el.getRootNode();
    return root instanceof ShadowRoot && root.activeElement === el;
  });
  assert(
    sleepOptionFocused,
    `${mode}: phone select option is keyboard focusable`,
  );
  await page.keyboard.press(" ");
  await waitForEntityState(
    req,
    headers,
    entities.select,
    "Sleep",
    `${mode}: phone select keyboard`,
  );
  assert(
    (
      await req("/api/states/" + encodeURIComponent(entities.toggle), {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ state: "unavailable" }),
      })
    ).ok,
    "Mark phone toggle unavailable for disabled proof",
  );
  await waitForEntityState(
    req,
    headers,
    entities.toggle,
    "unavailable",
    `${mode}: phone toggle unavailable`,
  );
  await page.waitForFunction((entityId) => {
    const app = document.querySelector("home-assistant") as unknown as {
      hass?: { states?: Record<string, { state?: string }> };
    };
    return app.hass?.states?.[entityId]?.state === "unavailable";
  }, entities.toggle);
  await delay(500);
  assert(
    await evaluateNativeControlDisabled(toggleSwitch),
    `${mode}: unavailable phone toggle is disabled`,
  );
  await toggleTile
    .locator("state-display")
    .getByText(/unavailable/i)
    .waitFor({ state: "visible" });

  const sliderTile = phoneTile(page, "Phone Slider");
  await assertPhoneTileVisible(sliderTile, mode, "Phone Slider");
  await sliderTile
    .locator("state-display")
    .getByText("45", { exact: false })
    .waitFor({ state: "visible" });
  const sliderControl = sliderTile.locator(
    "hui-numeric-input-card-feature ha-control-slider",
  );
  await sliderControl.waitFor({ state: "visible" });
  const sliderBox = await sliderControl.boundingBox();
  assert(sliderBox, `${mode}: phone slider bounding box`);
  await page.touchscreen.tap(
    sliderBox.x + sliderBox.width * 0.75,
    sliderBox.y + sliderBox.height / 2,
  );
  await delay(500);
  const sliderValue = Number(
    await readEntityState(req, headers, entities.slider),
  );
  assert(
    sliderValue > 45,
    `${mode}: phone slider touch raised value from 45 to ${sliderValue}`,
  );

  const fixedTile = phoneTile(page, "Fixed Level");
  await assertPhoneTileVisible(fixedTile, mode, "Fixed Level");
  await fixedTile
    .locator("state-display")
    .getByText("60", { exact: false })
    .waitFor({ state: "visible" });
  await fixedTile
    .locator("hui-numeric-input-card-feature ha-control-slider")
    .waitFor({ state: "visible" });

  const leakTile = phoneTile(page, "Leak Status");
  await assertPhoneTileVisible(leakTile, mode, "Leak Status");
  const leakState = await readEntityState(req, headers, entities.leak);
  assert.match(
    leakState,
    /^(on|off)$/,
    `${mode}: leak demo entity state is binary`,
  );
  const leakDisplay = leakTile.locator("state-display");
  await leakDisplay.waitFor({ state: "visible" });
  const leakLabel = (await leakDisplay.innerText()).trim();
  assert(
    leakLabel.length > 0,
    `${mode}: leak status shows a visible state label`,
  );
  const leakLabelPattern = leakState === "off" ? /^(dry|off)$/i : /^(wet|on)$/i;
  assert.match(
    leakLabel,
    leakLabelPattern,
    `${mode}: leak status label matches entity state ${leakState}`,
  );

  const buttonHost = phoneTileHost(page, "Phone Button");
  const buttonTile = phoneTile(page, "Phone Button");
  await assertPhoneTileVisible(buttonTile, mode, "Phone Button");
  const buttonControl = buttonHost.locator(
    "hui-button-card-feature ha-control-button",
  );
  await buttonControl.waitFor({ state: "visible" });
  const beforePress = await readEntity(req, headers, entities.button);
  const pressStartedMs = Date.now();
  await buttonControl.tap();
  const pressLabel = `${mode}: phone button`;
  const afterPress = await waitForInputButtonPressRecorded(
    req,
    headers,
    entities.button,
    beforePress,
    pressStartedMs,
    pressLabel,
  );
  await page.waitForFunction(
    ({ entityId, previousState }) => {
      const app = document.querySelector("home-assistant") as {
        hass?: { states?: Record<string, { state?: string }> };
      };
      const state = app.hass?.states?.[entityId]?.state;
      return (
        typeof state === "string" && state.length > 0 && state !== previousState
      );
    },
    { entityId: entities.button, previousState: beforePress.state },
    { timeout: 15_000 },
  );
  await buttonHost.scrollIntoViewIfNeeded();
  await waitForPhoneButtonRelativeTimeUi(buttonHost, pressLabel);
  await assertPhoneButtonRelativeTimeAlignsWithState(
    buttonHost,
    afterPress,
    pressLabel,
  );
  assert.equal(
    await page.locator("hui-error-card").count(),
    0,
    `${mode}: phone button did not surface error card`,
  );

  await assertPhoneMatrixGeometry(page, mode);

  const file = mode + "-phone-matrix.png";
  await page.screenshot({
    path: resolve(outputDir, file),
    animations: "disabled",
    fullPage: true,
  });
  manifestCaptures.push({
    file,
    mode,
    view: "phone-matrix",
    kind: "phone-interaction-dashboard",
  });
}
const dir = await mkdtemp(resolve(tmpdir(), "harborline-theme-"));
const output = resolve(".local/native-controls");
await mkdir(output, { recursive: true });
const name = "harborline-theme-" + randomBytes(6).toString("hex");
const docker = (...args: string[]) =>
  execFileSync("docker", args, { encoding: "utf8", timeout: 600_000 }).trim();
type Entity = {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
};
type Card = Record<string, unknown>;
type Feature = { type: string; [key: string]: unknown };
const manifest: Record<string, unknown> = {
  image,
  revision: process.env.GITHUB_SHA,
  captures: [] as unknown[],
};
let container = false;
let network = false;
try {
  assert.match(
    docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}"),
    /^unix:\/\//,
  );
  assert(
    !process.env.DOCKER_HOST || process.env.DOCKER_HOST.startsWith("unix://"),
  );
  await mkdir(resolve(dir, "themes"));
  await mkdir(resolve(dir, "www"));
  await cp("themes/harborline.yaml", resolve(dir, "themes/harborline.yaml"));
  await cp("assets/fonts", resolve(dir, "www/harborline-fonts"), {
    recursive: true,
  });
  // The demo integration provides real native service handlers for fictional devices.
  await writeFile(
    resolve(dir, "configuration.yaml"),
    stringify({
      homeassistant: {
        name: "Harborline Demo",
        latitude: 32.87,
        longitude: -117.22,
        time_zone: "Etc/UTC",
      },
      default_config: {},
      demo: {},
      lovelace: {
        dashboards: {
          "lovelace-gallery": {
            mode: "yaml",
            title: "Native Control Gallery",
            filename: "gallery.yaml",
            show_in_sidebar: true,
            require_admin: false,
          },
        },
      },
      frontend: {
        themes: {
          Harborline: (await import("yaml")).parse(
            await (
              await import("node:fs/promises")
            ).readFile("themes/harborline.yaml", "utf8"),
          ).Harborline,
        },
        extra_module_url: ["/local/harborline-fonts/fonts.js"],
      },
      input_boolean: {
        gallery_switch: { name: "Sample Toggle", initial: true },
        gallery_phone_toggle: { name: "Phone Toggle", initial: false },
      },
      input_select: {
        gallery_select: {
          name: "Sample Options",
          options: ["Home", "Away", "Sleep"],
          initial: "Home",
        },
        gallery_phone_select: {
          name: PHONE_LONG_LABEL,
          options: ["Home", "Away", "Sleep"],
          initial: "Home",
        },
      },
      input_number: {
        gallery_number: {
          name: "Sample Level",
          min: 0,
          max: 100,
          step: 5,
          initial: 45,
        },
        gallery_phone_slider: {
          name: "Phone Slider",
          min: 0,
          max: 100,
          step: 5,
          initial: 45,
        },
        gallery_phone_disabled: {
          name: "Fixed Level",
          min: 0,
          max: 100,
          step: 5,
          initial: 60,
        },
      },
      input_button: {
        gallery_press: { name: "Sample Button" },
        gallery_phone_press: { name: "Phone Button" },
      },
      // default_config initializes the scene and script components before the
      // demo integration's late setup, so give the gallery real local fixtures.
      scene: [
        {
          name: "Sample Scene",
          entities: { "input_boolean.gallery_switch": "on" },
        },
      ],
      script: {
        gallery_script: {
          alias: "Sample Script",
          sequence: [{ delay: { seconds: 1 } }],
        },
      },
      counter: { gallery_counter: { name: "Sample counter", initial: 3 } },
      timer: { gallery_timer: { name: "Sample timer", duration: "00:05:00" } },
      input_text: {
        gallery_text: { name: "Sample text", initial: "Harborline" },
      },
      input_datetime: {
        gallery_date: {
          name: "Sample date and time",
          has_date: true,
          has_time: true,
        },
      },
    }),
  );
  await writeFile(resolve(dir, "gallery.yaml"), "views: []\n");
  docker("pull", image);
  manifest.imageId = docker("image", "inspect", "--format", "{{.Id}}", image);
  docker("network", "create", "--driver", "bridge", name);
  network = true;
  docker(
    "run",
    "-d",
    "--rm",
    "--name",
    name,
    "--network",
    name,
    "-p",
    "127.0.0.1::8123",
    "--mount",
    "type=bind,source=" + dir + ",target=/config",
    "--user",
    (process.getuid?.() ?? 1000) + ":" + (process.getgid?.() ?? 1000),
    "--env",
    "HOME=/config",
    "--env",
    "PYTHONNOUSERSITE=1",
    "--entrypoint",
    "python3",
    image,
    "-P",
    "-m",
    "homeassistant",
    "--config",
    "/config",
  );
  container = true;
  const host = docker("port", name, "8123/tcp");
  assert.match(host, /^127\.0\.0\.1:\d+$/);
  const origin = "http://" + host;
  const clientId = origin + "/";
  const req = (path: string, init?: RequestInit) =>
    fetch(origin + path, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  const json = (body: unknown, headers: Record<string, string> = {}) => ({
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const deadline = Date.now() + 180_000;
  let ready = false;
  while (!ready && Date.now() < deadline) {
    try {
      ready = (await req("/api/onboarding")).ok;
    } catch {
      /* cold server */
    }
    if (!ready) await delay(1000);
  }
  assert(ready, "Disposable instance did not start");
  const status = (await (await req("/api/onboarding")).json()) as {
    step: string;
    done: boolean;
  }[];
  assert(
    status.some((step) => step.step === "user" && !step.done),
    "Only onboard new local HA",
  );
  const onboard = await req(
    "/api/onboarding/users",
    json({
      client_id: clientId,
      name: "Harborline Demo",
      username: "harborline-demo",
      password: randomBytes(24).toString("hex"),
      language: "en",
    }),
  );
  assert(onboard.ok, "Onboarding failed");
  const { auth_code } = (await onboard.json()) as { auth_code: string };
  const exchange = await req("/auth/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: auth_code,
      client_id: clientId,
    }),
  });
  assert(exchange.ok, "Token exchange failed");
  const token = (await exchange.json()) as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
  };
  const headers = { Authorization: "Bearer " + token.access_token };
  for (const step of status.filter((x) => x.step !== "user" && !x.done)) {
    assert(
      (
        await req(
          "/api/onboarding/" + step.step,
          json({ client_id: clientId, redirect_uri: clientId }, headers),
        )
      ).ok,
      "Onboarding " + step.step,
    );
  }
  assert(
    (
      await req(
        "/api/services/frontend/set_theme",
        json({ name: "Harborline", name_dark: "Harborline" }, headers),
      )
    ).ok,
  );
  const domains = [
    "light",
    "switch",
    "fan",
    "climate",
    "cover",
    "lock",
    "alarm_control_panel",
    "media_player",
    "humidifier",
    "vacuum",
    "update",
    "water_heater",
    "valve",
    "lawn_mower",
    "siren",
    "number",
    "select",
    "button",
    "date",
    "datetime",
    "time",
    "text",
    "input_boolean",
    "input_select",
    "input_number",
    "input_text",
    "input_datetime",
    "input_button",
    "counter",
    "timer",
    "scene",
    "script",
    "sensor",
    "binary_sensor",
  ];
  let states: Entity[] = [];
  for (let attempt = 0; attempt < 120; attempt++) {
    states = (await (await req("/api/states", { headers })).json()) as Entity[];
    if (
      domains.every((domain) =>
        states.some(
          (e) =>
            e.entity_id.startsWith(domain + ".") && e.state !== "unavailable",
        ),
      )
    )
      break;
    await delay(1000);
  }
  const missing = domains.filter(
    (domain) =>
      !states.some(
        (e) =>
          e.entity_id.startsWith(domain + ".") && e.state !== "unavailable",
      ),
  );
  assert.deepEqual(missing, [], "Demo controls missing");
  const entity = (domain: string, test: (e: Entity) => boolean = () => true) =>
    states
      .filter(
        (e) =>
          e.entity_id.startsWith(domain + ".") &&
          e.state !== "unavailable" &&
          test(e),
      )
      .sort(
        (a, b) =>
          Number(b.attributes.supported_features ?? 0) -
          Number(a.attributes.supported_features ?? 0),
      )[0];
  const has = (key: string) => (e: Entity) => e.attributes[key] !== undefined;
  const supported = (bit: number) => (e: Entity) =>
    (Number(e.attributes.supported_features ?? 0) & bit) !== 0;
  const modes = (key: string) => (e: Entity) =>
    Array.isArray(e.attributes[key]) &&
    (e.attributes[key] as unknown[]).length > 0;
  const feature = (
    type: string,
    extras: Record<string, unknown> = {},
  ): Feature => ({ type, ...extras });
  const tile = (
    domain: string,
    label: string,
    features: Feature[] = [],
    predicate?: (e: Entity) => boolean,
  ): Card => {
    const e = entity(domain, predicate);
    assert(e, "Missing requested demo fixture " + label);
    return {
      type: "tile",
      name: label,
      entity: e.entity_id,
      tap_action: { action: "more-info" },
      icon_tap_action: { action: "more-info" },
      grid_options: { columns: 12, rows: "auto" },
      ...(features.length ? { features } : {}),
    };
  };
  const playable = (e: Entity) =>
    supported(1)(e) && supported(4)(e) && supported(16384)(e);
  const lightDimmable = (e: Entity) =>
    (e.attributes.supported_color_modes as string[] | undefined)?.some(
      (m) => m !== "onoff" && m !== "unknown",
    ) ?? false;
  const views: { title: string; path: string; cards: Card[] }[] = [
    {
      title: "Lights & Power",
      path: "lighting",
      cards: [
        tile(
          "light",
          "Brightness",
          [feature("light-brightness")],
          lightDimmable,
        ),
        tile(
          "light",
          "Color Temperature",
          [feature("light-color-temp")],
          (e) =>
            (
              e.attributes.supported_color_modes as string[] | undefined
            )?.includes("color_temp") ?? false,
        ),
        tile(
          "light",
          "Color",
          [feature("light-color", { controls: "hue_saturation" })],
          (e) =>
            (e.attributes.supported_color_modes as string[] | undefined)?.some(
              (m) => ["hs", "rgb", "xy", "rgbw", "rgbww"].includes(m),
            ) ?? false,
        ),
        tile(
          "light",
          "Light Effects",
          [feature("light-effect")],
          modes("effect_list"),
        ),
        tile("switch", "Power Switch", [feature("toggle")]),
        tile("input_boolean", "Boolean Toggle", [feature("toggle")]),
        tile("fan", "Fan Speed", [feature("fan-speed")], supported(1)),
        tile(
          "fan",
          "Fan Speed Slider",
          [feature("fan-speed", { style: "slider" })],
          supported(1),
        ),
        tile("fan", "Oscillation", [feature("fan-oscillate")], supported(2)),
        tile("fan", "Fan Direction", [feature("fan-direction")], supported(4)),
        tile(
          "fan",
          "Fan Presets",
          [feature("fan-preset-modes")],
          modes("preset_modes"),
        ),
      ],
    },
    {
      title: "Climate",
      path: "climate",
      cards: [
        {
          type: "thermostat",
          entity: entity("climate").entity_id,
          name: "Thermostat",
          features: [feature("climate-hvac-modes")],
        },
        tile(
          "climate",
          "Temperature Setpoint",
          [
            feature("target-temperature"),
            feature("climate-hvac-modes", { style: "dropdown" }),
          ],
          (e) => supported(1)(e) || supported(2)(e),
        ),
        tile(
          "climate",
          "HVAC Mode Buttons",
          [feature("climate-hvac-modes")],
          modes("hvac_modes"),
        ),
        tile(
          "climate",
          "Climate Fan Modes",
          [feature("climate-fan-modes")],
          modes("fan_modes"),
        ),
        tile(
          "climate",
          "Climate Presets",
          [feature("climate-preset-modes")],
          modes("preset_modes"),
        ),
        tile(
          "climate",
          "Swing Modes",
          [feature("climate-swing-modes")],
          modes("swing_modes"),
        ),
        tile(
          "climate",
          "Horizontal Swing",
          [feature("climate-swing-horizontal-modes")],
          modes("swing_horizontal_modes"),
        ),
        tile(
          "climate",
          "Climate Humidity",
          [feature("target-humidity")],
          supported(4),
        ),
        {
          type: "humidifier",
          entity: entity("humidifier").entity_id,
          name: "Humidity",
        },
        tile("humidifier", "Humidity Setpoint", [
          feature("target-humidity"),
          feature("humidifier-toggle"),
        ]),
        tile(
          "humidifier",
          "Humidifier Modes",
          [feature("humidifier-modes")],
          modes("available_modes"),
        ),
        tile(
          "water_heater",
          "Water Heater",
          [
            feature("target-temperature"),
            feature("water-heater-operation-modes"),
          ],
          has("operation_list"),
        ),
      ],
    },
    {
      title: "Security & Covers",
      path: "security",
      cards: [
        {
          type: "alarm-panel",
          entity: entity("alarm_control_panel").entity_id,
          name: "Alarm Panel",
        },
        tile("alarm_control_panel", "Alarm Modes", [feature("alarm-modes")]),
        tile("lock", "Lock Commands", [feature("lock-commands")]),
        tile("lock", "Open Door", [feature("lock-open-door")], supported(1)),
        tile("cover", "Cover Open / Close", [feature("cover-open-close")]),
        tile(
          "cover",
          "Cover Position",
          [feature("cover-position")],
          supported(4),
        ),
        tile("cover", "Cover Tilt", [feature("cover-tilt")], supported(16)),
        tile(
          "cover",
          "Tilt Position",
          [feature("cover-tilt-position")],
          supported(128),
        ),
        tile("valve", "Valve", [feature("valve-open-close")]),
        tile(
          "valve",
          "Valve Position",
          [feature("valve-position")],
          supported(4),
        ),
        tile("siren", "Siren"),
        tile(
          "binary_sensor",
          "Water Leak Status",
          [],
          (e) => e.attributes.device_class === "moisture",
        ),
      ],
    },
    {
      title: "Media & Appliances",
      path: "appliances",
      cards: [
        {
          type: "media-control",
          entity: entity("media_player", playable).entity_id,
          name: "Media Player",
        },
        tile(
          "media_player",
          "Playback",
          [feature("media-player-playback")],
          playable,
        ),
        tile(
          "media_player",
          "Volume",
          [feature("media-player-volume-slider")],
          playable,
        ),
        tile(
          "media_player",
          "Volume Buttons",
          [feature("media-player-volume-buttons")],
          supported(1024),
        ),
        tile(
          "media_player",
          "Media Source",
          [feature("media-player-source")],
          modes("source_list"),
        ),
        tile(
          "media_player",
          "Sound Mode",
          [feature("media-player-sound-mode")],
          playable,
        ),
        tile("vacuum", "Vacuum Commands", [feature("vacuum-commands")]),
        tile(
          "vacuum",
          "Vacuum Fan Speed",
          [feature("vacuum-fan-speed")],
          modes("fan_speed_list"),
        ),
        tile(
          "update",
          "Update Actions",
          [feature("update-actions")],
          supported(1),
        ),
        tile("lawn_mower", "Mower Commands", [feature("lawn-mower-commands")]),
        tile("scene", "Scene", [feature("button")]),
        tile("script", "Script", [feature("button")]),
        tile("button", "Button", [feature("button")]),
        tile("input_button", "Helper Button", [feature("button")]),
      ],
    },
    {
      title: "Inputs & Helpers",
      path: "inputs",
      cards: [
        tile("number", "Number Slider", [
          feature("numeric-input", { style: "slider" }),
        ]),
        tile("input_number", "Number Buttons", [
          feature("numeric-input", { style: "buttons" }),
        ]),
        tile("select", "Select Dropdown", [
          feature("select-options", { style: "dropdown" }),
        ]),
        tile("input_select", "Select Buttons", [
          feature("select-options", { style: "buttons" }),
        ]),
        tile("date", "Date Picker", [feature("date-set")]),
        tile("time", "Time Picker"),
        tile("datetime", "Date and Time", [feature("date-set")]),
        tile("counter", "Counter", [feature("counter-actions")]),
        tile("timer", "Timer", [feature("timer-actions")]),
        {
          type: "entities",
          title: "Native Entity Rows",
          entities: [
            "input_boolean",
            "input_number",
            "input_select",
            "input_text",
            "input_datetime",
            "text",
            "date",
            "time",
            "datetime",
          ].map((domain) => entity(domain).entity_id),
        },
      ],
    },
    {
      title: "Phone Interactions",
      path: "phone-matrix",
      cards: [
        {
          type: "tile",
          name: "Phone Toggle",
          entity: "input_boolean.gallery_phone_toggle",
          tap_action: { action: "more-info" },
          icon_tap_action: { action: "more-info" },
          grid_options: { columns: 12, rows: "auto" },
          features: [feature("toggle")],
        },
        {
          type: "tile",
          entity: "input_select.gallery_phone_select",
          tap_action: { action: "more-info" },
          icon_tap_action: { action: "more-info" },
          grid_options: { columns: 12, rows: "auto" },
          features: [feature("select-options", { style: "buttons" })],
        },
        {
          type: "tile",
          name: "Phone Slider",
          entity: "input_number.gallery_phone_slider",
          tap_action: { action: "more-info" },
          icon_tap_action: { action: "more-info" },
          grid_options: { columns: 12, rows: "auto" },
          features: [feature("numeric-input", { style: "slider" })],
        },
        {
          type: "tile",
          name: "Fixed Level",
          entity: "input_number.gallery_phone_disabled",
          tap_action: { action: "more-info" },
          icon_tap_action: { action: "more-info" },
          grid_options: { columns: 12, rows: "auto" },
          features: [feature("numeric-input", { style: "slider" })],
        },
        tile(
          "binary_sensor",
          "Leak Status",
          [],
          (e) => e.attributes.device_class === "moisture",
        ),
        {
          type: "tile",
          name: "Phone Button",
          entity: "input_button.gallery_phone_press",
          secondary: "state",
          tap_action: { action: "more-info" },
          icon_tap_action: { action: "more-info" },
          grid_options: { columns: 12, rows: "auto" },
          features: [feature("button")],
        },
      ],
    },
  ];
  const phoneLeakEntityId = String(
    views.at(-1)?.cards.find((card) => card.name === "Leak Status")?.entity,
  );
  assert(phoneLeakEntityId.startsWith("binary_sensor."), "Phone leak fixture");
  // Exercise enabled slider states on the official demo only. This origin
  // was created above on a randomized local Docker port, not a household.
  const lightIds = [
    ...new Set(
      views[0].cards
        .filter((card) => String(card.entity).startsWith("light."))
        .map((card) => String(card.entity)),
    ),
  ];
  for (const entity_id of lightIds) {
    assert(
      (
        await req(
          "/api/services/light/turn_on",
          json({ entity_id, brightness_pct: 65 }, headers),
        )
      ).ok,
      "Demo light activation",
    );
  }
  const media = entity("media_player", playable);
  assert(
    (
      await req(
        "/api/services/media_player/volume_set",
        json({ entity_id: media.entity_id, volume_level: 0.45 }, headers),
      )
    ).ok,
    "Demo media volume",
  );
  const config = {
    title: "Native Control Gallery",
    views: views.map(({ title, path, cards }) =>
      path === "phone-matrix"
        ? {
            title,
            path,
            type: "sections",
            max_columns: 1,
            sections: [{ type: "grid", cards }],
          }
        : {
            title,
            path,
            type: "sections",
            max_columns: 3,
            sections: Array.from(
              { length: Math.ceil(cards.length / 4) },
              (_, i) => ({
                type: "grid",
                ...(cards
                  .slice(i * 4, (i + 1) * 4)
                  .some((card) => card.type === "entities")
                  ? { column_span: 2 }
                  : {}),
                cards: cards.slice(i * 4, (i + 1) * 4),
              }),
            ),
          },
    ),
  };
  await writeFile(resolve(dir, "gallery.yaml"), stringify(config));
  assert(
    (
      await req("/api/services/homeassistant/reload_core_config", {
        method: "POST",
        headers,
      })
    ).ok,
    "Reload core config so Lovelace picks up gallery.yaml",
  );
  await delay(2000);
  manifest.views = views.map((view) => ({
    path: view.path,
    cards: view.cards.map((card) => ({
      type: card.type,
      name: card.name ?? card.title,
      features: card.features,
    })),
  }));
  const browser = await chromium.launch();
  try {
    const storageState = {
      cookies: [],
      origins: [
        {
          origin,
          localStorage: [
            {
              name: "hassTokens",
              value: JSON.stringify({
                ...token,
                expires: Date.now() + token.expires_in * 1000,
                hassUrl: origin,
                clientId,
              }),
            },
          ],
        },
      ],
    };
    for (const mode of ["light", "dark"] as const) {
      const context = await browser.newContext({
        storageState,
        viewport: DESKTOP_VIEWPORT,
        colorScheme: mode,
      });
      await context.route("**/*", (route) =>
        new URL(route.request().url()).origin === origin
          ? route.continue()
          : route.abort(),
      );
      await context.addInitScript(
        (dark) =>
          localStorage.setItem(
            "selectedTheme",
            JSON.stringify({ theme: "Harborline", dark }),
          ),
        mode === "dark",
      );
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.setDefaultTimeout(30_000);
      await page.goto(origin + "/lovelace-gallery/lighting");
      await page.waitForFunction(() =>
        Boolean(
          (
            document.querySelector("home-assistant") as unknown as {
              hass?: { connection?: unknown; themes?: unknown };
            }
          )?.hass?.connection,
        ),
      );
      await page.evaluate(async (mode) => {
        const app = document.querySelector("home-assistant") as unknown as {
          hass: {
            connection: {
              sendMessagePromise: (
                message: Record<string, unknown>,
              ) => Promise<unknown>;
            };
          };
        };
        await app.hass.connection.sendMessagePromise({
          type: "frontend/set_user_data",
          key: "theme",
          value: { theme: "Harborline", dark: mode === "dark" },
        });
      }, mode);
      for (const view of views.filter(
        (entry) => entry.path !== "phone-matrix",
      )) {
        await page.goto(origin + "/lovelace-gallery/" + view.path);
        const cards = page.locator("hui-card");
        const tiles = page
          .locator("hui-tile-card ha-card")
          .filter({ visible: true });
        try {
          await tiles.first().waitFor({ state: "visible" });
        } catch (error) {
          await page.screenshot({
            path: resolve(
              output,
              "diagnostic-" + mode + "-" + view.path + ".png",
            ),
          });
          console.log("Gallery route:", new URL(page.url()).pathname);
          console.log(
            "Tile hosts:",
            await page.locator("hui-tile-card").count(),
          );
          console.log("Native cards:", await page.locator("ha-card").count());
          console.log("Page errors:", errors);
          throw error;
        }
        await page.waitForFunction((expected) => {
          const app = document.querySelector("home-assistant") as unknown as {
            hass?: {
              selectedTheme?: { theme?: string; dark?: boolean };
              themes?: { darkMode?: boolean };
            };
          };
          return (
            app.hass?.selectedTheme?.theme === "Harborline" &&
            app.hass.themes?.darkMode === (expected === "dark")
          );
        }, mode);
        await page.evaluate(() => document.fonts.ready);
        await tiles.last().waitFor({ state: "visible" });
        await delay(1000);
        const expected = mode === "light" ? "#203A60" : "#B9D3F9";
        const actual = await tiles
          .first()
          .evaluate((element) =>
            getComputedStyle(element)
              .getPropertyValue("--harborline-accent")
              .trim(),
          );
        assert.equal(
          actual.toUpperCase(),
          expected.toUpperCase(),
          "Active theme palette",
        );
        assert.equal(
          await page.locator("hui-error-card").count(),
          0,
          view.path + " native card errors",
        );
        assert.equal(
          await tiles.count(),
          view.cards.filter((c) => c.type === "tile").length,
          "Expected native tile count",
        );
        await page.screenshot({
          path: resolve(output, mode + "-" + view.path + ".png"),
          animations: "disabled",
        });
        (manifest.captures as unknown[]).push({
          file: mode + "-" + view.path + ".png",
          mode,
          view: view.path,
          kind: "dashboard",
        });
        // Each native control, including below-the-fold content, gets its own capture.
        for (const [i, card] of view.cards.entries()) {
          const type = String(card.type);
          const label = String(card.name ?? card.title ?? type);
          const locator = page
            .locator("hui-" + type + "-card ha-card")
            .filter({
              has: page.getByText(label, { exact: true }),
              visible: true,
            })
            .first();
          // Some dedicated cards use automatic entity labels; identify those by their unique type.
          const target =
            type === "tile"
              ? locator
              : page
                  .locator("hui-" + type + "-card ha-card")
                  .filter({ visible: true })
                  .first();
          await target.scrollIntoViewIfNeeded();
          const configuredFeatures = card.features as Feature[] | undefined;
          if (configuredFeatures?.length) {
            const actualFeatures = target.locator("hui-card-feature");
            assert.equal(
              await actualFeatures.count(),
              configuredFeatures.length,
              label + " feature count",
            );
            const sizes = await actualFeatures.evaluateAll((elements) =>
              elements.map((element) => element.getBoundingClientRect().height),
            );
            assert(
              sizes.every((height) => height > 0),
              label + " hidden feature",
            );
          }
          const file =
            mode +
            "-" +
            view.path +
            "-" +
            String(i + 1).padStart(2, "0") +
            ".png";
          await target.screenshot({
            path: resolve(output, file),
            animations: "disabled",
          });
          (manifest.captures as unknown[]).push({
            file,
            mode,
            view: view.path,
            label,
            kind: "control",
          });
        }
        // Native More Info dialog, not custom card markup.
        // Open the actual HA dialog through its standard native event. This
        // is a visual coverage test, not a test of the tile's action handler.
        await page.evaluate(
          (entityId) => {
            document.querySelector("home-assistant")?.dispatchEvent(
              new CustomEvent("hass-more-info", {
                detail: { entityId },
                bubbles: true,
                composed: true,
              }),
            );
          },
          String(view.cards.find((card) => card.type === "tile")?.entity),
        );
        // The More Info custom element is a zero-size host; the adaptive
        // native dialog exposes the accessible dialog role in its shadow root.
        const dialog = page
          .getByRole("dialog")
          .filter({ visible: true })
          .first();
        try {
          await dialog.waitFor({ state: "visible" });
        } catch (error) {
          await page.screenshot({
            path: resolve(
              output,
              "diagnostic-dialog-" + mode + "-" + view.path + ".png",
            ),
          });
          errors.push(
            "Dialog " + mode + "/" + view.path + ": " + String(error),
          );
          continue;
        }
        await delay(500);
        const file = mode + "-" + view.path + "-dialog.png";
        await page.screenshot({
          path: resolve(output, file),
          animations: "disabled",
        });
        (manifest.captures as unknown[]).push({
          file,
          mode,
          view: view.path,
          kind: "more-info-dialog",
        });
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        console.log(
          "Captured",
          mode,
          view.path,
          await cards.count(),
          "card hosts",
        );
      }
      manifest[mode + "Errors"] = errors;
      await context.close();

      const phoneFailures: string[] = [];
      const phonePageErrorsUnexpected: string[] = [];
      const phonePageErrorsKnownUpstream: string[] = [];
      const phoneContext = await browser.newContext({
        storageState,
        viewport: PHONE_VIEWPORT,
        colorScheme: mode,
        hasTouch: true,
        isMobile: true,
      });
      await phoneContext.route("**/*", (route) =>
        new URL(route.request().url()).origin === origin
          ? route.continue()
          : route.abort(),
      );
      await phoneContext.addInitScript(
        (dark) =>
          localStorage.setItem(
            "selectedTheme",
            JSON.stringify({ theme: "Harborline", dark }),
          ),
        mode === "dark",
      );
      const phonePage = await phoneContext.newPage();
      phonePage.on("pageerror", (error) => {
        const labeled = pageErrorLabel(error);
        if (isKnownUpstreamUnavailablePageError(error)) {
          phonePageErrorsKnownUpstream.push(labeled);
          return;
        }
        phonePageErrorsUnexpected.push(labeled);
      });
      phonePage.setDefaultTimeout(30_000);
      try {
        await exercisePhoneInteractionMatrix(
          phonePage,
          origin,
          mode,
          req,
          headers,
          json,
          phoneLeakEntityId,
          output,
          manifest.captures as unknown[],
        );
      } catch (error) {
        await phonePage.screenshot({
          path: resolve(output, "diagnostic-phone-" + mode + "-matrix.png"),
        });
        phoneFailures.push(String(error));
        throw error;
      } finally {
        manifest[mode + "PhoneFailures"] = phoneFailures;
        manifest[mode + "PhonePageErrorsUnexpected"] =
          phonePageErrorsUnexpected;
        manifest[mode + "PhonePageErrorsKnownUpstream"] =
          phonePageErrorsKnownUpstream;
        await phoneContext.close();
      }
    }
  } finally {
    await browser.close();
  }
  await writeFile(
    resolve(output, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  assert.deepEqual(manifest.lightErrors, [], "Light rendering errors");
  assert.deepEqual(manifest.darkErrors, [], "Dark rendering errors");
  assert.deepEqual(
    manifest.lightPhoneFailures,
    [],
    "Light phone interaction failures",
  );
  assert.deepEqual(
    manifest.darkPhoneFailures,
    [],
    "Dark phone interaction failures",
  );
  assert.deepEqual(
    manifest.lightPhonePageErrorsUnexpected,
    [],
    "Light phone unexpected page errors",
  );
  assert.deepEqual(
    manifest.darkPhonePageErrorsUnexpected,
    [],
    "Dark phone unexpected page errors",
  );
} finally {
  if (container) docker("rm", "-f", name);
  if (network) docker("network", "rm", name);
  await rm(dir, { recursive: true, force: true });
}
