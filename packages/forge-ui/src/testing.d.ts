export function contrastRatio(fg: readonly number[], bg: readonly number[]): number;
export function parseCssAliases(css: string, prefixPattern?: RegExp): Map<string, string>;
export function resolveColorExpression(
  expr: string,
  palette: Readonly<Record<string, readonly number[]>>,
  aliases: Map<string, string>,
  depth?: number,
): number[];

export function assertLiveDswTokens(css: string, options?: { allow?: Iterable<string> }): Set<string>;
export function assertZeroBareColors(css: string, options?: { allowPatterns?: RegExp[] }): void;
export function assertDualThemeWcagContrast(
  css: string,
  checks: Array<
    | { type?: 'contrast'; name?: string; fg: string; bg: string; surface?: string; minRatio?: number }
    | { type: 'separation'; name?: string; a: string; b: string; minDelta?: number }
  >,
  options?: { palettes?: Readonly<Record<string, Readonly<Record<string, readonly number[]>>>> },
): Array<{ mode: string; name?: string; ratio?: number; delta?: number }>;
export function assertGeometryAndElevation(
  css: string,
  options?: { banViewportUnits?: boolean; requireCornerShapeRound?: boolean },
): void;
export function assertStyleLifecycleDisposal(source: string): void;
export function assertHoverAndReducedMotion(
  css: string,
  options?: { requireReducedMotion?: boolean; requireHoverMedia?: boolean },
): void;
export function assertAccessibilityAndIme(source: string, options?: { requireImeGuard?: boolean }): void;
export function assertNoTechnicalJargon(text: string, options?: { terms?: readonly string[] }): void;
