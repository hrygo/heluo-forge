# XiaoYuan Work Appearance

Provides the display name, logo, accent colour, default theme, footer text and support link for XiaoYuan Work (小原 Work). 河洛 · Heluo Forge is the engineering project name.

## Features

- **Brand tokens**: the defaults include the product name “小原 Work”, accent `#2563EB`, theme `system`, footer “小原 Work · 企业专属安全工作空间” and the dual-mode product wordmark. The tokens are available to the other members of the same bundle via `ctx.provide('forge-brand')`.
- **In-app brand seats**: the web client takes the sidebar brand mark, the sidebar brand name and the home brand mark through the host's own slots and shows a single banner combining the character mark, the outlined sans-serif 小原 Work wordmark and the ✦AI badge in the expanded sidebar. The collapsed sidebar shows XiaoYuan holding the checklist. The accessible name is “小原 Work”. The product branding takes precedence over the upstream branding. A missing or conflicting seat keeps the host fallback for that seat.
- The **home animation** follows a dragon with a 48-segment spine. It swims clockwise from ten o’clock, returns to that spot in about 9 seconds and glances back at the badge. Its red and gold shoulder scales carry banknote engraving. Blue light forks and rejoins along their edges. As the dragon turns back, XiaoYuan leans towards it and the checklist glows. Click, tap or activate the central badge with the keyboard to have XiaoYuan leap onto the dragon’s shoulders, ride one lap and return to the badge. XiaoYuan lands with bent knees and braces one hand against the shoulder scales. The dragon’s shoulder partly hides the far arm and boot. The original artwork gives the turning visor its twin blue horns, wink and smile. On the first ride the blue armour, gloves and checklist clasp catch the physical dragon’s gold light. On the second they reflect the digital dragon’s cyan light. On wide screens the dragon circles the brand and composer. On narrow screens it stays above the brand. Typing or starting IME composition stops playback and cancels pending autoplay. The badge stays still when space is limited or reduced motion is enabled.
- **Page identity**: the document title and the app name use “小原 Work”, and the browser tab shows the static product icon. Unloading restores the host values.
- **Safe fallbacks**: every invalid field falls back to an upstream-compatible default with a recorded note; the product name and logo are never blank. The accent must keep at least a 3:1 non-text contrast ratio on both brand surfaces (`#FFFFFF` light, `#090E1A` dark) or falls back to the default accent.
- **External references refused**: the logo and support link only accept a package-relative path / a well-formed URL; protocol, protocol-relative `//` or escaping `..` logo references are refused and the upstream logo is kept.
- **Length guard**: a product name longer than 32 characters is truncated with an ellipsis.

## Boundaries

- Branding never hides or weakens safety notices, approval or audit entries; no white labelling and no multi-tenant theming.
- The upstream host does not read the `forge-brand` token service. The service supplies tokens to other members of the bundle. The plugin list uses the Cyber-Long emblem. The welcome animation and its frame sequence are available to authorised private enterprise builds.
