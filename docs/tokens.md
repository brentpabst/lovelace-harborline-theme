# Harborline theme contract

This repository owns Harborline's palette and typography. Harborline Cards may
consume these theme variables, but must work when none are present. Start with
the applicable Home Assistant semantic token on unthemed cards, preserving
established HA theme variables as fallbacks. Do not copy this palette into a card.

| Role              | Harborline variables (CSS names)                                                                                      | Home Assistant fallback                                                       |
| ----------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Typography        | `--harborline-font-ui`, `--harborline-font-display`                                                                   | `--ha-font-family-body`, then a system font                                   |
| Surface and text  | `--harborline-surface`, `--harborline-ink`, `--harborline-muted`, `--harborline-line`, `--harborline-raised`          | Card background, primary and secondary text, border, and secondary background |
| Accent and status | `--harborline-accent`, `--harborline-good`, `--harborline-good-bg`, `--harborline-caution`, `--harborline-caution-bg` | Semantic HA foreground and fill pairs                                         |
| Geometry          | `--harborline-radius-card`, `--harborline-radius-hero`, `--harborline-radius-control`, `--harborline-radius-pill`     | HA card or matching semantic radius                                           |
| Hero surface      | `--harborline-hero-background`, `--harborline-hero-text`, `--harborline-hero-muted`, `--harborline-hero-line`         | Card surface, text, and border roles                                          |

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
