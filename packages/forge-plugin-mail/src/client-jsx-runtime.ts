import { createElement, Fragment } from 'react';

// The Host exports React only. Route JSX through React.createElement / Fragment
// instead of bundling a runtime tied to React 18/19 private internals.
export { Fragment };

export function jsx(
  type: Parameters<typeof createElement>[0],
  props: Record<string, unknown> | null,
  key?: string,
) {
  const raw = props ?? {};
  const hasChildren = Object.prototype.hasOwnProperty.call(raw, 'children');
  const rest: Record<string, unknown> = { ...raw };
  delete rest.children;
  if (key !== undefined) rest.key = key;
  // `jsx()` receives the compiler's static children array in `props`. Passing
  // it through as one children array makes React treat statically adjacent
  // nodes as dynamic children (and emit missing-key warnings); expanding it to
  // createElement's variadic children preserves the static-child semantics.
  if (hasChildren && Array.isArray(raw.children)) {
    return createElement(type as any, rest as any, ...(raw.children as unknown[] as any[]));
  }
  if (hasChildren) {
    return createElement(type as any, rest as any, raw.children as any);
  }
  return createElement(type as any, rest as any);
}

export const jsxs = jsx;
export const jsxDEV = jsx;
