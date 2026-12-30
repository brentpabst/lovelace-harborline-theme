import assert from "node:assert/strict";

type Rgba = { r: number; g: number; b: number; a: number };

function parseColor(color: string): Rgba {
  const hex = color.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const channels = [0, 2, 4].map((offset) =>
      parseInt(hex[1].slice(offset, offset + 2), 16),
    );
    return { r: channels[0], g: channels[1], b: channels[2], a: 1 };
  }
  const rgb = color.match(
    /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/i,
  );
  assert(rgb, `Unrecognized color ${color}`);
  return {
    r: Number(rgb[1]),
    g: Number(rgb[2]),
    b: Number(rgb[3]),
    a: rgb[4] === undefined ? 1 : Number(rgb[4]),
  };
}

function toRgbString({ r, g, b }: Rgba): string {
  return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
}

function compositeOver(foreground: Rgba, backdrop: Rgba): Rgba {
  const fgA = foreground.a;
  const bgA = backdrop.a;
  const outA = fgA + bgA * (1 - fgA);
  if (outA <= 0) {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  return {
    r: (foreground.r * fgA + backdrop.r * bgA * (1 - fgA)) / outA,
    g: (foreground.g * fgA + backdrop.g * bgA * (1 - fgA)) / outA,
    b: (foreground.b * fgA + backdrop.b * bgA * (1 - fgA)) / outA,
    a: outA,
  };
}

/** Resolves a computed CSS color to opaque sRGB using a measured backdrop when alpha < 1. */
export function opaqueOnBackdrop(color: string, backdrop: string): string {
  const foreground = parseColor(color);
  if (foreground.a >= 1 - 1e-4) {
    return toRgbString({ ...foreground, a: 1 });
  }
  const under = parseColor(backdrop);
  return toRgbString(compositeOver(foreground, under));
}

export function luminance(color: string, backdrop?: string): number {
  const opaque =
    parseColor(color).a >= 1 - 1e-4
      ? color
      : backdrop
        ? opaqueOnBackdrop(color, backdrop)
        : (() => {
            assert.fail(`Opaque color or backdrop required for ${color}`);
          })();
  const channels = parseColor(opaque);
  const linear = [channels.r, channels.g, channels.b].map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

export function contrastRatio(
  foreground: string,
  background: string,
  backgroundBackdrop?: string,
): number {
  const backgroundAlpha = parseColor(background).a;
  if (backgroundAlpha < 1 - 1e-4) {
    assert(
      backgroundBackdrop,
      `Backdrop required for transparent background ${background}`,
    );
  }
  const effectiveBackground = opaqueOnBackdrop(
    background,
    backgroundBackdrop ?? background,
  );
  const effectiveForeground = opaqueOnBackdrop(foreground, effectiveBackground);
  const a = luminance(effectiveForeground);
  const b = luminance(effectiveBackground);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
