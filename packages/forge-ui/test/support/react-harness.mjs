import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

const REACT_SHIM_URL = 'data:text/javascript,' + encodeURIComponent(`
export const Fragment = Symbol.for('react.fragment');

export function createElement(type, props, ...children) {
  const rawProps = props ? { ...props } : {};
  const key = rawProps.key !== undefined ? String(rawProps.key) : null;
  const ref = rawProps.ref !== undefined ? rawProps.ref : null;
  delete rawProps.key;
  delete rawProps.ref;
  const flatChildren = [];
  const pushChild = (c) => {
    if (Array.isArray(c)) {
      for (const item of c) pushChild(item);
    } else if (c !== undefined && c !== null && c !== false && c !== true) {
      flatChildren.push(c);
    }
  };
  if (children.length > 0) {
    for (const c of children) pushChild(c);
    rawProps.children = flatChildren.length === 1 ? flatChildren[0] : flatChildren;
  }
  return { $$typeof: Symbol.for('react.element'), type, key, ref, props: rawProps };
}

export class Component {
  constructor(props) {
    this.props = props ?? {};
    this.state = {};
  }
  setState(patch) {
    const next = typeof patch === 'function' ? patch(this.state, this.props) : patch;
    this.state = { ...this.state, ...next };
  }
}

export function useState(initial) {
  const value = typeof initial === 'function' ? initial() : initial;
  let current = value;
  const setValue = (next) => {
    current = typeof next === 'function' ? next(current) : next;
  };
  return [current, setValue];
}

export function useRef(initial = null) {
  return { current: initial };
}

export function useEffect() {}
export function useLayoutEffect() {}
export function useCallback(fn) { return fn; }
export function useMemo(fn) { return fn(); }
`);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react') {
      return { url: REACT_SHIM_URL, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.tsx')) {
      return {
        format: 'module-typescript',
        shortCircuit: true,
        source: readFileSync(fileURLToPath(url), 'utf8'),
      };
    }
    return nextLoad(url, context);
  },
});

function escapeHtml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function camelToKebab(prop) {
  if (prop === 'className') return 'class';
  if (prop === 'htmlFor') return 'for';
  if (prop === 'tabIndex') return 'tabindex';
  if (prop === 'readOnly') return 'readonly';
  if (prop === 'srcDoc') return 'srcdoc';
  if (prop === 'referrerPolicy') return 'referrerpolicy';
  if (prop === 'viewBox') return 'viewBox';
  if (prop.startsWith('data-') || prop.startsWith('aria-')) return prop;
  return prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/** Zero-dependency synchronous React element tree to HTML serializer for offline CI tests. */
export function renderToHtml(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return escapeHtml(node);
  if (Array.isArray(node)) return node.map(renderToHtml).join('');
  if (typeof node !== 'object') return '';

  const { type, props = {} } = node;
  if (type === Symbol.for('react.fragment')) {
    return renderToHtml(props.children);
  }
  if (typeof type === 'function') {
    if (type.prototype && typeof type.prototype.render === 'function') {
      const instance = new type(props);
      return renderToHtml(instance.render());
    }
    return renderToHtml(type(props));
  }
  if (typeof type !== 'string') return '';

  const attrs = [];
  for (const [rawKey, val] of Object.entries(props)) {
    if (rawKey === 'children' || val === undefined || val === null || typeof val === 'function') continue;
    if (typeof val === 'boolean') {
      if (rawKey.startsWith('aria-') || rawKey.startsWith('data-')) {
        attrs.push(`${rawKey}="${val ? 'true' : 'false'}"`);
      } else if (val) {
        attrs.push(`${camelToKebab(rawKey)}=""`);
      }
      continue;
    }
    if (rawKey === 'style' && typeof val === 'object') {
      const css = Object.entries(val)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => {
          const prop = k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          const formatted = typeof v === 'number' && prop !== 'z-index' && prop !== 'opacity' ? `${v}px` : String(v);
          return `${prop}:${formatted}`;
        })
        .join(';');
      if (css) attrs.push(`style="${escapeHtml(css)}"`);
      continue;
    }
    attrs.push(`${camelToKebab(rawKey)}="${escapeHtml(val)}"`);
  }

  const openTag = attrs.length > 0 ? `<${type} ${attrs.join(' ')}>` : `<${type}>`;
  if (VOID_TAGS.has(type)) return openTag;
  return `${openTag}${renderToHtml(props.children)}</${type}>`;
}
