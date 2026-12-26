import { createElement, Fragment } from 'react';

// The Host exports React only. Route JSX through React.createElement / Fragment
// instead of bundling a runtime tied to React 18/19 private internals.
export { Fragment };

export function jsx(
  type: Parameters<typeof createElement>[0],
  props: Record<string, unknown> | null,
  key?: string,
) {
  return createElement(type, key === undefined ? props : { ...props, key });
}

export const jsxs = jsx;
export const jsxDEV = jsx;
