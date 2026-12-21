# Harborline Theme

An optional light and dark theme for Home Assistant. It styles native Home Assistant cards and supplies presentation tokens for [Harborline Cards](https://github.com/brentpabst/lovelace-harborline). Neither package requires the other. This repository contains no dashboard configuration, entity bindings, or device controls.

## Install from Home Assistant Marketplace

1. Open **Settings → Marketplace** and add `https://github.com/brentpabst/lovelace-harborline-theme` by link.
2. Select the **Theme** category and install **Harborline Theme**. If you also want the custom cards, install the linked cards repository separately as a **Dashboard**.
3. Select **Harborline** on a dashboard view, or in your profile. Light and dark are both included.

If the theme does not appear, check that your Home Assistant configuration loads its theme directory:

```yaml
frontend:
  themes: !include_dir_merge_named themes
```

Merge this into the existing `frontend:` block rather than adding a duplicate. If you changed the root configuration, validate it and restart Home Assistant.

## Optional offline fonts

Harborline falls back to system fonts when its bundled fonts are not installed. To use Lato and Libre Baskerville offline:

1. Download this repository and copy the contents of `assets/fonts/` into `www/harborline-fonts/` in your Home Assistant config directory. On Home Assistant OS the resulting path is `/config/www/harborline-fonts/`.
2. In **Settings → Dashboards → Resources**, register `/local/harborline-fonts/fonts.js` as a **JavaScript Module**. For YAML-managed resources, register the same URL and module type in your existing resource list.
3. Refresh the dashboard. The loader and font files are served by your instance. Marketplace installs the theme YAML only, so this local-font step is separate.

The upstream files are redistributed unmodified under the SIL Open Font License. See [Lato](assets/fonts/Lato-OFL.txt), [Libre Baskerville](assets/fonts/LibreBaskerville-OFL.txt), and [the source files](assets/fonts/SOURCES.md).

## Manual install

Download [harborline.yaml](https://raw.githubusercontent.com/brentpabst/lovelace-harborline-theme/main/themes/harborline.yaml) into your existing themes directory, run `frontend.reload_themes` from **Tools → Actions**, then select **Harborline**. Use either Marketplace or a manual copy, not both, to avoid duplicate theme definitions. To roll back, select your previous theme before uninstalling this package or removing the manual copy.

See the [Home Assistant theme documentation](https://www.home-assistant.io/integrations/frontend/) and [Marketplace theme packaging guide](https://contributors.home-assistant.io/marketplace/guides/themes/).

## Development

Home Assistant still installs `themes/harborline.yaml` directly. Its values are edited in YAML. Only the optional browser loader is compiled, from `src/fonts.ts` into the checked-in `assets/fonts/fonts.js`. The stylesheet and font files do not need a build. Installing the theme or fonts in Home Assistant does not require Node or Python.

For development, use Node.js 22.18 or later in the 22.x series, or Node.js 24+. The same commands run on both Node 22 and 24 in CI:

```sh
npm ci
npm run build
npm run check
```

After editing the loader, run `npm run build` and commit both source and generated JavaScript. `npm test` checks the theme and font package, runs the generated loader, and compiles in a temporary directory to detect stale output without modifying the checked-in file. `npm run check` additionally runs ESLint and strict TypeScript checking.

## License

Harborline’s original theme, code, and documentation are [MIT licensed](LICENSE). Bundled fonts retain their respective SIL Open Font License terms and notices.
