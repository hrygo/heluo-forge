# Heluo Brand Appearance

Provides the Heluo Forge brand tokens: product name, in-app logo, accent colour, default theme, footer text and support link.

## Features

- **Brand tokens**: the in-package defaults ARE the Heluo Forge identity (product name "河洛", accent `#2563EB`, default theme `system`, footer "河洛 · 企业专属安全工作空间", logo as the dual-mode Cyber-Long wordmark), exposed to the other members of the same bundle via `ctx.provide('forge-brand')`.
- **In-app brand seats**: the web client takes the sidebar brand mark, the sidebar brand name and the home brand mark through the host's own slots and renders the Cyber-Long emblem and "河洛". An upstream official occupant that is still in the composition is shadowed; a missing or conflicting seat keeps the host fallback and leaves the other seats alone.
- **Page identity**: the document title, the browser tab icon, the web app manifest and the home-screen name are switched to "河洛" and restored on unload.
- **Safe fallbacks**: every invalid field falls back to an upstream-compatible default with a recorded note; the product name and logo are never blank. The accent must keep at least a 3:1 non-text contrast ratio on both brand surfaces (`#FFFFFF` light, `#090E1A` dark) or falls back to the default accent.
- **External references refused**: the logo and support link only accept a package-relative path / a well-formed URL; protocol, protocol-relative `//` or escaping `..` logo references are refused and the upstream logo is kept.
- **Length guard**: a product name longer than 32 characters is truncated with an ellipsis.

## Boundaries

- Branding never hides or weakens safety notices, approval or audit entries; no white labelling and no multi-tenant theming.
- Verified on a real DSH `0.2.2-rc.5` web host on macOS (light and dark themes); the scope and evidence are in the [implementation and verification record](../../docs/design/plugins/forge-brand.md#实现与验证记录). Rendering inside the desktop shell and on Windows, browser install behaviour and the theme token coverage are pending real-host probing (design §12 open items). The upstream host does not read the `forge-brand` token service, and without that seam the bundle degrades to providing tokens only and never fails the mount.
