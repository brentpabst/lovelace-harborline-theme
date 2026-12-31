# Harborline theme contract

This repository owns Harborline's palette and typography. Harborline Cards may
consume these theme variables, but must work when none are present. Start with
the applicable Home Assistant semantic token on unthemed cards, preserving
established HA theme variables as fallbacks. Do not copy this palette into a card.

| Role              | Harborline variables (CSS names)                                                                                                             | Home Assistant fallback                                                                            |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Typography        | `--harborline-font-ui`, `--harborline-font-display`                                                                                          | `--ha-font-family-body`, then a system font                                                        |
| Surface and text  | `--harborline-surface`, `--harborline-ink`, `--harborline-muted`, `--harborline-line`, `--harborline-raised`                                 | Card background, primary and secondary text, border, and secondary background                      |
| Accent and status | `--harborline-accent`, `--harborline-good`, `--harborline-good-bg`, `--harborline-caution`, `--harborline-caution-bg`                        | Semantic HA foreground and fill pairs                                                              |
| Geometry          | `--harborline-radius-card`, `--harborline-radius-hero`, `--harborline-radius-control`, `--harborline-radius-pill`                            | HA card or matching semantic radius                                                                |
| Layout spacing    | `--harborline-card-gutter`, `--harborline-page-heading-gutter`, `--harborline-page-heading-padding-*`, `--harborline-page-heading-eyebrow-*` | Card gutter `16px`; heading inline start `calc(gutter + 4px)`; stock fallbacks in Harborline Cards |
| Hero surface      | `--harborline-hero-background`, `--harborline-hero-text`, `--harborline-hero-muted`, `--harborline-hero-line`                                | Card surface, text, and border roles                                                               |

## Page layout spacing

Harborline Cards read these variables from the active theme when present and
keep independent stock fallbacks (for example `var(--harborline-card-gutter,
16px)` inside card styles). Cards must not override theme-provided values.

| Token                                            | Role                                      |
| ------------------------------------------------ | ----------------------------------------- |
| `--harborline-card-gutter`                       | Canonical 16px Sections/card gutter       |
| `--harborline-page-heading-gutter`               | Alias of the card gutter for headings     |
| `--harborline-page-heading-padding-inline-start` | Title lead: gutter + 4px (20px desktop)   |
| `--harborline-page-heading-padding-inline-end`   | Trailing inline inset (16px desktop)      |
| `--harborline-page-heading-padding-block-start`  | Header block-start inset (2px desktop)    |
| `--harborline-page-heading-padding-block-end`    | Header block-end inset (6px desktop)      |
| `--harborline-page-heading-eyebrow-font-size`    | Reserved eyebrow label size (12px)        |
| `--harborline-page-heading-eyebrow-line-height`  | Eyebrow line box (1.4)                    |
| `--harborline-page-heading-eyebrow-row-gap`      | Space between eyebrow row and title (4px) |

Narrow-viewport padding overrides stay in Harborline Cards media queries so
existing phone geometry is unchanged. Opt-in even Sections gutters on a header
card still use the dashboard mechanism; the theme does not inject layout CSS.

Pair foreground and background tokens. Both modes define the same color roles;
components should not choose a palette by inspecting whether dark mode is enabled.
Use the theme's font tuples as provided rather than referring to its font-face
names directly. With the optional local loader, Harborline Lato and Harborline
Libre Baskerville resolve to the bundled faces. Without it, the same tuples fall
back to installed or system fonts; no internet access is required.

If you previously installed the YAML from the Cards repository, back up your
copy before switching. Remove only the old Harborline theme definition so the
new copy is the only definition with that name. Re-select Harborline after
reloading themes and verify both modes. To roll back, select another theme,
remove the new definition, restore the backup, and reload again. This procedure
does not change the cards resource.

## Native Home Assistant controls

Harborline also supplies the native primary and neutral ramps, semantic surface
and text roles, interaction fills, status foregrounds and matching RGB values.
The classic colors and modern HA component tokens are linked to the same
Harborline palette, with paired foreground contrast in light and dark mode.
Semantic state colors distinguish attention, failure, success, heating and
cooling; not every active state is an accent-colored state. Older aliases
that follow the modern variables are intentionally left to Home Assistant rather
than overriding each component. See the
[Home Assistant theme variable reference](https://contributors.home-assistant.io/marketplace/reference/theme-variables/).

The native gallery CI job starts a fresh HA Core with the built-in demo
integration, loads only this theme and its optional fonts, and captures
default controls and dialogs. Its screenshots are generated artifacts,
not a dependency on Harborline Cards or a real household.

HA's native tile controls currently hardcode a white selected glyph or text.
Separate `harborline-native-*` state fill roles therefore preserve legibility
against that foreground and the card surface; the general Harborline accent
and status colors remain unchanged. Fan tiles use `harborline-native-fan` so
numbered speed labels keep 4.5:1 contrast without lightening every info role. Device-reported RGB light colors remain
under native HA control.
