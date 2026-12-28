import * as React from 'react';

export type HostTheme = 'light' | 'dark';

export function detectHostTheme(): HostTheme {
  if (typeof document === 'undefined') return 'light';
  const body = document.body;
  if (body && typeof body.hasAttribute === 'function' && body.hasAttribute('data-ds-dark-theme')) {
    return 'dark';
  }
  const hasExplicitHostTheme = Boolean(document.documentElement?.dataset?.dsThemeSource);
  if (!hasExplicitHostTheme && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    if (window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
  }
  return 'light';
}

export function useHostTheme(): HostTheme {
  const [theme, setTheme] = React.useState<HostTheme>(() => detectHostTheme());

  React.useEffect(() => {
    const sync = () => {
      setTheme((prev) => {
        const next = detectHostTheme();
        return prev === next ? prev : next;
      });
    };
    sync();

    let observer: MutationObserver | null = null;
    if (typeof MutationObserver === 'function' && typeof document !== 'undefined' && document.body) {
      observer = new MutationObserver(sync);
      observer.observe(document.body, {
        attributes: true,
        attributeFilter: ['data-ds-dark-theme'],
      });
    }

    const mq = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;
    if (mq) {
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', sync);
      else if (typeof (mq as { addListener?: (fn: () => void) => void }).addListener === 'function') {
        (mq as { addListener: (fn: () => void) => void }).addListener(sync);
      }
    }

    return () => {
      observer?.disconnect();
      if (mq) {
        if (typeof mq.removeEventListener === 'function') mq.removeEventListener('change', sync);
        else if (typeof (mq as { removeListener?: (fn: () => void) => void }).removeListener === 'function') {
          (mq as { removeListener: (fn: () => void) => void }).removeListener(sync);
        }
      }
    };
  }, []);

  return theme;
}
