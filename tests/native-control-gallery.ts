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
import { contrastRatio } from "./contrast.ts";

const image = "ghcr.io/home-assistant/home-assistant:2026.12.3";
const NUMBERED_FAN_SPEED_COUNT = 4;
const NUMBERED_FAN_OBJECT_ID = "numbered_fan_speed";
const NUMBERED_FAN_UNIQUE_ID = "harborline_gallery_numbered_fan";
const NUMBERED_FAN_BUTTON_MIN_WIDTH = 24;
const PHONE_VIEWPORT = { width: 390, height: 844 };
const NARROW_STRESS_VIEWPORT = { width: 100, height: 844 };
const PHONE_TILE_MIN_WIDTH = 300;

function assertFanFillContrast(
  mode: string,
  label: string,
  foreground: string,
  fill: string,
  cardSurface: string,
) {
  assert(
    contrastRatio(foreground, fill) >= 4.5,
    `${mode}: ${label} label ${contrastRatio(foreground, fill).toFixed(2)}:1`,
  );
  assert(
    contrastRatio(fill, cardSurface, cardSurface) >= 3,
    `${mode}: ${label} fill on card ${contrastRatio(fill, cardSurface, cardSurface).toFixed(2)}:1`,
  );
}

async function assertReadableTileLabels(target: Locator, mode: string) {
  const title = target.getByText("Numbered Fan Speed", { exact: true });
  const stateLine = target.getByText("50%", { exact: true });
  await title.waitFor({ state: "visible" });
  await stateLine.waitFor({ state: "visible" });
  const cardBox = await target.boundingBox();
  assert(cardBox, `${mode}: numbered fan card bounding box`);
  assert(
    cardBox.width >= PHONE_TILE_MIN_WIDTH,
    `${mode}: phone tile width ${cardBox.width}px`,
  );
  const titleBox = await title.boundingBox();
  const stateBox = await stateLine.boundingBox();
  assert(titleBox && stateBox, `${mode}: title/state bounding boxes`);
  const within = (inner: { x: number; width: number }) =>
    inner.x >= cardBox.x - 1 &&
    inner.x + inner.width <= cardBox.x + cardBox.width + 1;
  assert(within(titleBox), `${mode}: numbered fan title clips past tile`);
  assert(within(stateBox), `${mode}: numbered fan state clips past tile`);
  const noOverflow = await target.evaluate((element) => {
    const nodes = element.querySelectorAll("*");
    for (const node of nodes) {
      const html = node as HTMLElement;
      if (html.offsetParent === null && html !== element) continue;
      if (html.scrollWidth > html.clientWidth + 1) return false;
    }
    return true;
  });
  assert(noOverflow, `${mode}: numbered fan tile has horizontal overflow`);
}

function isNumberedGalleryFan(entry: Entity): boolean {
  if (!entry.entity_id.startsWith("fan.") || entry.state === "unavailable") {
    return false;
  }
  if (entry.entity_id === `fan.${NUMBERED_FAN_OBJECT_ID}`) return true;
  if (entry.attributes.unique_id === NUMBERED_FAN_UNIQUE_ID) return true;
  return (
    entry.attributes.friendly_name === "Numbered Fan Speed" &&
    Number(entry.attributes.percentage_step) === 100 / NUMBERED_FAN_SPEED_COUNT
  );
}

async function readSelectedFanButtonContrast(select: Locator) {
  return select.evaluate((control) => {
    const option = control.shadowRoot?.querySelector(
      ".option.selected",
    ) as HTMLElement | null;
    if (!option) throw new Error("Missing selected numbered fan speed");
    return {
      text: option.textContent?.trim() ?? "",
      foreground: getComputedStyle(option).color,
      fill: getComputedStyle(option, "::before").backgroundColor,
    };
  });
}

async function waitForNumberedFanPhoneControl(
  feature: Locator,
  mode: string,
  minFeatureWidth: number,
) {
  const deadline = Date.now() + 30_000;
  let previous: "select" | "slider" | null = null;
  let stableSamples = 0;
  while (Date.now() < deadline) {
    const kind = await feature.evaluate((host, minWidth) => {
      const root = host.shadowRoot ?? host;
      const width = host.getBoundingClientRect().width;
      const hasSelect = root.querySelector("ha-control-select") !== null;
      const hasSlider = root.querySelector("ha-control-slider") !== null;
      if (width >= minWidth && hasSelect) return "select";
      if (hasSlider) return "slider";
      return "none";
    }, minFeatureWidth);
    if (kind === "select" || kind === "slider") {
      if (kind === previous) {
        stableSamples += 1;
        if (stableSamples >= 2) return kind;
      } else {
        previous = kind;
        stableSamples = 1;
      }
    } else {
      previous = null;
      stableSamples = 0;
    }
    await delay(250);
  }
  assert.fail(`${mode}: numbered fan phone control did not settle`);
}

async function readFanSliderActiveContrast(slider: Locator) {
  return slider.evaluate((host) => {
    const bar = host.shadowRoot?.querySelector(
      ".slider-track-bar",
    ) as HTMLElement | null;
    if (!bar) throw new Error("Missing fan speed slider track");
    const fill = getComputedStyle(bar).backgroundColor;
    const handle = getComputedStyle(bar, "::after").backgroundColor;
    return { fill, foreground: handle };
  });
}

async function assertNumberedFanSpeedProof(
  page: Page,
  target: Locator,
  mode: string,
  outputDir: string,
  manifestCaptures: unknown[],
) {
  const feature = target.locator("hui-fan-speed-card-feature");
  const cardSurface = await target.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  const speedButtonCount = Math.round(100 / 25) + 1;
  const minFeatureWidth = speedButtonCount * NUMBERED_FAN_BUTTON_MIN_WIDTH;

  await page.setViewportSize({ width: 1440, height: 1240 });
  await target.scrollIntoViewIfNeeded();
  const select = feature.locator("ha-control-select");
  const buttonDeadline = Date.now() + 30_000;
  let buttonsReady = false;
  while (!buttonsReady && Date.now() < buttonDeadline) {
    buttonsReady = await feature.evaluate((host, minWidth) => {
      const root = host.shadowRoot ?? host;
      return (
        host.getBoundingClientRect().width >= minWidth &&
        root.querySelector("ha-control-select") !== null
      );
    }, minFeatureWidth);
    if (!buttonsReady) await delay(250);
  }
  assert(buttonsReady, `${mode}: numbered fan buttons did not fit`);
  await select.waitFor({ state: "visible" });
  const buttonMetrics = await readSelectedFanButtonContrast(select);
  assert.equal(
    buttonMetrics.text,
    "2",
    `${mode}: numbered fan at 50% should select speed 2`,
  );
  assertFanFillContrast(
    mode,
    "numbered fan",
    buttonMetrics.foreground,
    buttonMetrics.fill,
    cardSurface,
  );
  const buttonsFile = `${mode}-lighting-numbered-fan-buttons.png`;
  await target.screenshot({
    path: resolve(outputDir, buttonsFile),
    animations: "disabled",
  });
  manifestCaptures.push({
    file: buttonsFile,
    mode,
    view: "lighting",
    label: "Numbered Fan Speed",
    kind: "control-numbered-buttons",
  });

  await page.setViewportSize(PHONE_VIEWPORT);
  await target.scrollIntoViewIfNeeded();
  await assertReadableTileLabels(target, mode);
  const phoneSurface = await target.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  const phoneControlKind = await waitForNumberedFanPhoneControl(
    feature,
    mode,
    minFeatureWidth,
  );
  const phoneSelect = feature.locator("ha-control-select");
  const phoneSlider = feature.locator("ha-control-slider");
  if (phoneControlKind === "select") {
    await phoneSelect.waitFor({ state: "visible" });
    const phoneButtonMetrics = await readSelectedFanButtonContrast(phoneSelect);
    assert.equal(
      phoneButtonMetrics.text,
      "2",
      `${mode}: phone numbered fan at 50% should select speed 2`,
    );
    assertFanFillContrast(
      mode,
      "phone numbered fan",
      phoneButtonMetrics.foreground,
      phoneButtonMetrics.fill,
      phoneSurface,
    );
  } else {
    await phoneSlider.waitFor({ state: "visible" });
    const phoneSliderMetrics = await readFanSliderActiveContrast(phoneSlider);
    assert(
      contrastRatio(phoneSliderMetrics.foreground, phoneSliderMetrics.fill) >=
        4.5,
      `${mode}: phone fan slider handle ${contrastRatio(phoneSliderMetrics.foreground, phoneSliderMetrics.fill).toFixed(2)}:1`,
    );
    assert(
      contrastRatio(phoneSliderMetrics.fill, phoneSurface, phoneSurface) >= 3,
      `${mode}: phone fan slider fill on card ${contrastRatio(phoneSliderMetrics.fill, phoneSurface, phoneSurface).toFixed(2)}:1`,
    );
  }
  const mobileFile = `${mode}-lighting-numbered-fan-mobile.png`;
  await target.screenshot({
    path: resolve(outputDir, mobileFile),
    animations: "disabled",
  });
  manifestCaptures.push({
    file: mobileFile,
    mode,
    view: "lighting",
    label: "Numbered Fan Speed (390×844)",
    kind: "control-phone-numbered-fan",
  });

  await page.setViewportSize(NARROW_STRESS_VIEWPORT);
  await target.scrollIntoViewIfNeeded();
  const slider = feature.locator("ha-control-slider");
  const sliderDeadline = Date.now() + 30_000;
  let sliderReady = false;
  while (!sliderReady && Date.now() < sliderDeadline) {
    sliderReady = await feature.evaluate((host) => {
      const root = host.shadowRoot ?? host;
      return root.querySelector("ha-control-slider") !== null;
    });
    if (!sliderReady) await delay(250);
  }
  assert(sliderReady, `${mode}: fan speed narrow stress slider fallback`);
  await slider.waitFor({ state: "visible" });
  const sliderMetrics = await readFanSliderActiveContrast(slider);
  const narrowSurface = await target.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  assert(
    contrastRatio(sliderMetrics.foreground, sliderMetrics.fill) >= 4.5,
    `${mode}: narrow stress slider handle ${contrastRatio(sliderMetrics.foreground, sliderMetrics.fill).toFixed(2)}:1`,
  );
  assert(
    contrastRatio(sliderMetrics.fill, narrowSurface, narrowSurface) >= 3,
    `${mode}: narrow stress slider fill on card ${contrastRatio(sliderMetrics.fill, narrowSurface, narrowSurface).toFixed(2)}:1`,
  );
  const stressFile = `${mode}-lighting-numbered-fan-narrow-stress.png`;
  await target.screenshot({
    path: resolve(outputDir, stressFile),
    animations: "disabled",
  });
  manifestCaptures.push({
    file: stressFile,
    mode,
    view: "lighting",
    label: "Numbered Fan Speed (100px narrow stress)",
    kind: "control-narrow-stress-slider",
  });
  await page.setViewportSize({ width: 1440, height: 1240 });
}

// homeassistant/core demo water_heater.py operation_list literals under test.
const WATER_HEATER_STATE_PROOF = [
  { operation: "heat_pump", nativeRole: "harborline-native-heat" },
  { operation: "high_demand", nativeRole: "harborline-native-warning" },
] as const;

async function assertWaterHeaterSyntheticStateColors(
  page: Page,
  target: Locator,
  entityId: string,
  mode: string,
  viewPath: string,
  outputDir: string,
  manifestCaptures: unknown[],
) {
  for (const { operation, nativeRole } of WATER_HEATER_STATE_PROOF) {
    await page.evaluate(
      async ({ entityId, operation }) => {
        const app = document.querySelector("home-assistant") as unknown as {
          hass: {
            callService: (
              domain: string,
              service: string,
              data: Record<string, unknown>,
            ) => Promise<unknown>;
          };
        };
        await app.hass.callService("water_heater", "set_operation_mode", {
          entity_id: entityId,
          operation_mode: operation,
        });
      },
      { entityId, operation },
    );
    await page.waitForFunction(
      ({ entityId, operation }) => {
        const app = document.querySelector("home-assistant") as unknown as {
          hass?: { states?: Record<string, { state: string }> };
        };
        return app.hass?.states?.[entityId]?.state === operation;
      },
      { entityId, operation },
      { timeout: 15_000 },
    );
    await delay(500);
    const tokenName = `state-water_heater-${operation}-color`;
    const colors = await target.evaluate(
      (card, { tokenName, nativeRole }) => {
        function canonical(cssColor: string) {
          if (!cssColor) throw new Error("Missing CSS color to canonicalize");
          const probe = document.createElement("span");
          probe.style.color = cssColor;
          document.documentElement.appendChild(probe);
          const normalized = getComputedStyle(probe)
            .color.replace(/\s+/g, "")
            .toLowerCase();
          probe.remove();
          return normalized;
        }
        const root = document.documentElement;
        const stateRaw = getComputedStyle(root)
          .getPropertyValue(`--${tokenName}`)
          .trim();
        const roleRaw = getComputedStyle(root)
          .getPropertyValue(`--${nativeRole}`)
          .trim();
        const icon =
          card.querySelector("state-badge") ??
          card.querySelector("ha-state-icon");
        const iconRaw = icon ? getComputedStyle(icon).color : "";
        return {
          stateToken: canonical(stateRaw),
          nativeRole: canonical(roleRaw),
          icon: iconRaw ? canonical(iconRaw) : "",
        };
      },
      { tokenName, nativeRole },
    );
    assert(colors.stateToken, `${mode} ${operation}: --${tokenName}`);
    assert(colors.icon, `${mode} ${operation}: tile state icon color`);
    assert.equal(
      colors.stateToken,
      colors.nativeRole,
      `${mode} ${operation}: state token should resolve the native palette role`,
    );
    assert.equal(
      colors.icon,
      colors.stateToken,
      `${mode} ${operation}: tile icon should use the themed state color`,
    );
    const file = `${mode}-${viewPath}-water-heater-${operation}.png`;
    await target.screenshot({
      path: resolve(outputDir, file),
      animations: "disabled",
    });
    manifestCaptures.push({
      file,
      mode,
      view: viewPath,
      label: "Water Heater",
      operation,
      stateToken: tokenName,
      nativeRole,
      colors,
      kind: "control-water-heater-state",
    });
  }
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
      },
      input_select: {
        gallery_select: {
          name: "Sample Options",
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
        gallery_fan_pct: {
          name: "Gallery fan percentage",
          min: 0,
          max: 100,
          step: 25,
          initial: 50,
          mode: "box",
        },
      },
      template: [
        {
          fan: [
            {
              name: "Numbered Fan Speed",
              unique_id: NUMBERED_FAN_UNIQUE_ID,
              default_entity_id: `fan.${NUMBERED_FAN_OBJECT_ID}`,
              state:
                "{{ states('input_number.gallery_fan_pct') | float(0) > 0 }}",
              percentage:
                "{{ states('input_number.gallery_fan_pct') | int(0) }}",
              speed_count: NUMBERED_FAN_SPEED_COUNT,
              turn_on: [
                {
                  action: "input_number.set_value",
                  target: { entity_id: "input_number.gallery_fan_pct" },
                  data: { value: 50 },
                },
              ],
              turn_off: [
                {
                  action: "input_number.set_value",
                  target: { entity_id: "input_number.gallery_fan_pct" },
                  data: { value: 0 },
                },
              ],
              set_percentage: [
                {
                  action: "input_number.set_value",
                  target: { entity_id: "input_number.gallery_fan_pct" },
                  data: { value: "{{ percentage }}" },
                },
              ],
            },
          ],
        },
      ],
      input_button: { gallery_press: { name: "Sample Button" } },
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
  for (let attempt = 0; attempt < 90; attempt++) {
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
  let numberedFan: Entity | undefined;
  const fanDeadline = Date.now() + 120_000;
  while (Date.now() < fanDeadline) {
    states = (await (await req("/api/states", { headers })).json()) as Entity[];
    numberedFan = states.find(isNumberedGalleryFan);
    if (numberedFan && Number(numberedFan.attributes.percentage) === 50) break;
    await delay(1000);
  }
  if (!numberedFan) {
    const fans = states
      .filter((entry) => entry.entity_id.startsWith("fan."))
      .map((entry) => ({
        entity_id: entry.entity_id,
        state: entry.state,
        friendly_name: entry.attributes.friendly_name,
        percentage: entry.attributes.percentage,
        percentage_step: entry.attributes.percentage_step,
        unique_id: entry.attributes.unique_id,
      }));
    assert(numberedFan, `Numbered fan fixture: ${JSON.stringify(fans)}`);
  }
  assert(numberedFan, "Numbered fan fixture");
  const numberedFanEntity = numberedFan.entity_id;
  if (Number(numberedFan.attributes.percentage) !== 50) {
    assert(
      (
        await req(
          "/api/services/input_number/set_value",
          json(
            { entity_id: "input_number.gallery_fan_pct", value: 50 },
            headers,
          ),
        )
      ).ok,
      "Gallery fan percentage fixture",
    );
    const syncDeadline = Date.now() + 30_000;
    while (Date.now() < syncDeadline) {
      states = (await (
        await req("/api/states", { headers })
      ).json()) as Entity[];
      numberedFan = states.find(
        (entry) => entry.entity_id === numberedFanEntity,
      );
      if (numberedFan && Number(numberedFan.attributes.percentage) === 50) {
        break;
      }
      await delay(500);
    }
    assert(numberedFan, "Numbered fan percentage sync");
    assert.equal(Number(numberedFan.attributes.percentage), 50);
  }
  assert(numberedFan, "Numbered fan fixture");
  assert.equal(numberedFan.state, "on");
  assert.equal(Number(numberedFan.attributes.percentage_step), 25);
  assert.equal(
    Math.round(100 / Number(numberedFan.attributes.percentage_step)),
    NUMBERED_FAN_SPEED_COUNT,
  );
  assert.equal(Number(numberedFan.attributes.percentage), 50);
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
        {
          type: "tile",
          name: "Numbered Fan Speed",
          entity: numberedFanEntity,
          tap_action: { action: "more-info" },
          icon_tap_action: { action: "more-info" },
          grid_options: { columns: 12, rows: "auto" },
          features: [feature("fan-speed")],
        },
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
  ];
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
    views: views.map(({ title, path, cards }) => ({
      title,
      path,
      type: "sections",
      max_columns: 3,
      sections: Array.from({ length: Math.ceil(cards.length / 4) }, (_, i) => ({
        type: "grid",
        ...(cards
          .slice(i * 4, (i + 1) * 4)
          .some((card) => card.type === "entities")
          ? { column_span: 2 }
          : {}),
        cards: cards.slice(i * 4, (i + 1) * 4),
      })),
    })),
  };
  await writeFile(resolve(dir, "gallery.yaml"), stringify(config));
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
        viewport: { width: 1440, height: 1240 },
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
      for (const view of views) {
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
          if (label === "Water Heater" && card.entity) {
            await assertWaterHeaterSyntheticStateColors(
              page,
              target,
              String(card.entity),
              mode,
              view.path,
              output,
              manifest.captures as unknown[],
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
          if (label === "Numbered Fan Speed") {
            await assertNumberedFanSpeedProof(
              page,
              target,
              mode,
              output,
              manifest.captures as unknown[],
            );
          }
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
} finally {
  if (container) docker("rm", "-f", name);
  if (network) docker("network", "rm", name);
  await rm(dir, { recursive: true, force: true });
}
