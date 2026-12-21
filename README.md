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

## Manual install

Download [harborline.yaml](https://raw.githubusercontent.com/brentpabst/lovelace-harborline-theme/main/themes/harborline.yaml) into your existing themes directory, run `frontend.reload_themes` from **Tools → Actions**, then select **Harborline**. Use either Marketplace or a manual copy, not both, to avoid duplicate theme definitions. To roll back, select your previous theme before uninstalling this package or removing the manual copy.

See the [Home Assistant theme documentation](https://www.home-assistant.io/integrations/frontend/) and [Marketplace theme packaging guide](https://contributors.home-assistant.io/marketplace/guides/themes/).
