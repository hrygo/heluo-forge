# 小原 Brand Appearance

Provides the display name, logo, accent colour, default theme, footer text and support link for 小原, the employee-facing name. 河洛 · Heluo Forge is the engineering project name.

## Features

- **Brand tokens**: the defaults include the product name “小原”, accent `#2563EB`, theme `system`, footer “小原 · 企业专属安全工作空间” and the dual-mode Cyber-Long wordmark. The tokens are available to the other members of the same bundle via `ctx.provide('forge-brand')`.
- **In-app brand seats**: the web client takes the sidebar brand mark, the sidebar brand name and the home brand mark through the host's own slots and renders the existing Cyber-Long emblem and the name “小原”. An upstream official occupant that is still in the composition is shadowed; a missing or conflicting seat keeps the host fallback and leaves the other seats alone.
- **Page identity**: the document title, web app manifest and home-screen name use “小原”. The browser tab icon uses the Cyber-Long emblem. These values are restored on unload.
- **Safe fallbacks**: every invalid field falls back to an upstream-compatible default with a recorded note; the product name and logo are never blank. The accent must keep at least a 3:1 non-text contrast ratio on both brand surfaces (`#FFFFFF` light, `#090E1A` dark) or falls back to the default accent.
- **External references refused**: the logo and support link only accept a package-relative path / a well-formed URL; protocol, protocol-relative `//` or escaping `..` logo references are refused and the upstream logo is kept.
- **Length guard**: a product name longer than 32 characters is truncated with an ellipsis.

## Boundaries

- Branding never hides or weakens safety notices, approval or audit entries; no white labelling and no multi-tenant theming.
- The macOS Web verification on 2026-12-01 used DSH `0.2.2-rc.5` and the then-current display name “河洛”. Rendering “小原” in the target host, desktop shell and Windows, as well as browser installation and theme token coverage, remain pending. See the [implementation and verification record](../../../docs/design/plugins/forge-brand.md#实现与验证记录).
- The upstream host does not read the `forge-brand` token service. The service supplies tokens to other members of the bundle. Only authorised private enterprise builds may distribute the 小原 avatar and welcome animation.
