export const LIVE_DSW_TOKENS: Set<string>;
export const DEPRECATED_DSW_TOKENS: Set<string>;
export const FUI_SEMANTIC_TOKENS: Set<string>;
export type RgbaTuple = readonly [number, number, number, number];
export const DSH_LIGHT_PALETTE: Readonly<Record<string, RgbaTuple>>;
export const DSH_DARK_PALETTE: Readonly<Record<string, RgbaTuple>>;
export const DSH_PALETTES: Readonly<{
  light: Readonly<Record<string, RgbaTuple>>;
  dark: Readonly<Record<string, RgbaTuple>>;
}>;
export const FUI_Z_INDEX: Readonly<{
  sticky: 10;
  localOverlay: 30;
  popover: 100;
  drawer: 500;
  drawerPopover: 520;
  modal: 1000;
  toast: 1100;
  lightbox: 1200;
}>;
