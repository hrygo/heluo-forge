# XiaoYuan Work Brand Appearance

Provides the display name, logo, accent colour, default theme, footer text and support link for XiaoYuan Work (小原办公). 河洛 · Heluo Forge is the engineering project name.

## Features

- **Brand tokens**: the defaults include the product name “小原办公”, accent `#2563EB`, theme `system`, footer “小原办公 · 企业专属安全工作空间” and the dual-mode product wordmark. The tokens are available to the other members of the same bundle via `ctx.provide('forge-brand')`.
- **In-app brand seats**: the web client takes the sidebar brand mark, the sidebar brand name and the home brand mark through the host's own slots and renders the static product icon and the Chinese wordmark. The accessible name is “小原办公”. The product branding takes precedence over the upstream branding. A missing or conflicting seat keeps the host fallback for that seat.
- **Home animation**: the dragon swims with a 48-segment serpentine spine and a turning gaze, completing a clockwise lap in about 5.6 seconds from and back to the upper-left ten o’clock position. Its first appearance is red and gold, with metallic banknote engraving formed by scale geometry and blue light that branches and refocuses. The first badge activation plays the full digital texture; later activations alternate between the two forms. The wide path circles the brand and composer; the narrow path stays in the space above the brand. Input or the start of IME composition stops the animation; reduced motion keeps it static.
- **Page identity**: the document title, web app manifest and home-screen name use “小原办公”. The browser tab and install entries share the static product icon. Unloading restores the host values.
- **Safe fallbacks**: every invalid field falls back to an upstream-compatible default with a recorded note; the product name and logo are never blank. The accent must keep at least a 3:1 non-text contrast ratio on both brand surfaces (`#FFFFFF` light, `#090E1A` dark) or falls back to the default accent.
- **External references refused**: the logo and support link only accept a package-relative path / a well-formed URL; protocol, protocol-relative `//` or escaping `..` logo references are refused and the upstream logo is kept.
- **Length guard**: a product name longer than 32 characters is truncated with an ellipsis.

## Boundaries

- Branding never hides or weakens safety notices, approval or audit entries; no white labelling and no multi-tenant theming.
- The macOS Web verification on 2026-12-01 used DSH `0.2.2-rc.5` and the then-current display name “河洛”. On 2026-12-04, the brand package was loaded separately in an isolated macOS Web profile to verify the “小原办公” home animation and input interactions in light and dark themes. The desktop shell, Windows, target deployment, browser installation and theme token coverage require separate acceptance. See the [implementation and verification record](../../../docs/design/plugins/forge-brand.md#实现与验证记录).
- The upstream host does not read the `forge-brand` token service. The service supplies tokens to other members of the bundle. The plugin list uses the Cyber-Long emblem. The welcome animation and its frame sequence are available to authorised private enterprise builds.
