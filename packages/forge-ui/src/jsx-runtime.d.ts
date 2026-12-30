import type { createElement, Fragment as ReactFragment } from 'react';

export declare const Fragment: typeof ReactFragment;
export declare function jsx(
  type: Parameters<typeof createElement>[0],
  props: Record<string, unknown> | null,
  key?: string,
): ReturnType<typeof createElement>;
export declare const jsxs: typeof jsx;
export declare const jsxDEV: typeof jsx;
