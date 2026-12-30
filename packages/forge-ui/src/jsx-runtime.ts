import { createElement, Fragment } from 'react';

// The DSH Host exports `react` only in its singleton module table. Routing JSX
// through `React.createElement` / `Fragment` avoids bundling a private
// `react/jsx-runtime` coupled to React 18/19 internals, while expanding static
// child arrays variadically so adjacent static children do not trigger false
// missing-key warnings.
export { Fragment };

export function jsx(
  type: Parameters<typeof createElement>[0],
  props: Record<string, unknown> | null,
  key?: string,
): ReturnType<typeof createElement> {
  const raw = props ?? {};
  const hasChildren = Object.prototype.hasOwnProperty.call(raw, 'children');
  const rest: Record<string, unknown> = { ...raw };
  delete rest.children;
  if (key !== undefined) rest.key = key;
  if (hasChildren && Array.isArray(raw.children)) {
    return createElement(type as never, rest as never, ...(raw.children as never[]));
  }
  if (hasChildren) {
    return createElement(type as never, rest as never, raw.children as never);
  }
  return createElement(type as never, rest as never);
}

export const jsxs = jsx;
export const jsxDEV = jsx;
