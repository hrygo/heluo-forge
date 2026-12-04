# XiaoYuan Work Brand Appearance

Provides the display name, logo, accent colour, default theme, footer text and support link for XiaoYuan Work (小原办公). 河洛 · Heluo Forge is the engineering project name.

## Features

- **Brand tokens**: the defaults include the product name “小原办公”, accent `#2563EB`, theme `system`, footer “小原办公 · 企业专属安全工作空间” and the dual-mode product wordmark. The tokens are available to the other members of the same bundle via `ctx.provide('forge-brand')`.
- **In-app brand seats**: the web client takes the sidebar brand mark, the sidebar brand name and the home brand mark through the host's own slots and shows XiaoYuan holding a checklist in the expanded and collapsed sidebar, with the Chinese wordmark alongside the expanded icon. The accessible name is “小原办公”. The product branding takes precedence over the upstream branding. A missing or conflicting seat keeps the host fallback for that seat.
- The **home animation** follows a dragon with a 48-segment spine. It swims clockwise from ten o’clock, returns to that spot in about 5.6 seconds and glances back at the badge. Its red and gold shoulder scales carry banknote engraving. Blue light forks and rejoins along their edges. As the dragon turns back, XiaoYuan leans towards it and the checklist glows. Click, tap or activate the central badge with the keyboard to have XiaoYuan leap onto the dragon’s shoulders, ride one lap and return to the badge. The first ride uses the digital dragon. Subsequent rides alternate between digital and physical forms. On wide screens the dragon circles the brand and composer. On narrow screens it stays above the brand. Typing or starting IME composition stops playback and cancels pending autoplay. The badge stays still when space is limited or reduced motion is enabled.
- **Page identity**: the document title, web app manifest and home-screen name use “小原办公”. The browser tab and install entries share the static product icon. Unloading restores the host values.
- **Safe fallbacks**: every invalid field falls back to an upstream-compatible default with a recorded note; the product name and logo are never blank. The accent must keep at least a 3:1 non-text contrast ratio on both brand surfaces (`#FFFFFF` light, `#090E1A` dark) or falls back to the default accent.
- **External references refused**: the logo and support link only accept a package-relative path / a well-formed URL; protocol, protocol-relative `//` or escaping `..` logo references are refused and the upstream logo is kept.
- **Length guard**: a product name longer than 32 characters is truncated with an ellipsis.

## Boundaries

- Branding never hides or weakens safety notices, approval or audit entries; no white labelling and no multi-tenant theming.
- The macOS Web verification on 2026-12-01 used DSH `0.2.2-rc.5` and the then-current display name “河洛”. On 2026-12-04, the brand package was loaded separately in an isolated macOS Web profile to verify the expanded and collapsed sidebar in both themes and the riding interaction at wide and narrow viewport sizes. The desktop shell, Windows, target deployment, browser installation and theme token coverage require separate acceptance. See the [implementation and verification record](../../../docs/design/plugins/forge-brand.md#实现与验证记录).
- The upstream host does not read the `forge-brand` token service. The service supplies tokens to other members of the bundle. The plugin list uses the Cyber-Long emblem. The welcome animation and its frame sequence are available to authorised private enterprise builds.
