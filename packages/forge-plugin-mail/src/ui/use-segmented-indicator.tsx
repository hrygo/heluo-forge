import * as React from 'react';

const useSafeLayoutEffect = typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

/**
 * Progressive-enhancement sliding pill indicator for single-choice segmented tablists.
 * Safely no-ops in Node/TestRenderer environments where layout metrics are absent,
 * preserving static `[data-active="true"]` fallback styling until measured in a live DOM.
 */
export function useSegmentedIndicator<T extends HTMLElement = HTMLDivElement>(
  activeKey: string | number | boolean,
): {
  containerRef: React.RefObject<T | null>;
  indicator: React.ReactElement;
} {
  const containerRef = React.useRef<T | null>(null);

  useSafeLayoutEffect(() => {
    const el = containerRef.current;
    if (!el || typeof el.querySelector !== 'function' || typeof window === 'undefined') return;

    const sync = () => {
      const activeBtn = el.querySelector<HTMLElement>(
        ':scope > button[data-active="true"], :scope > [role="tab"][aria-selected="true"]',
      );
      if (!activeBtn || activeBtn.offsetWidth <= 0) {
        el.removeAttribute('data-has-indicator');
        return;
      }
      el.style.setProperty('--fmail-seg-x', `${activeBtn.offsetLeft}px`);
      el.style.setProperty('--fmail-seg-w', `${activeBtn.offsetWidth}px`);
      el.setAttribute('data-has-indicator', 'true');
    };

    sync();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(() => sync());
      ro.observe(el);
      const activeBtn = el.querySelector<HTMLElement>(
        ':scope > button[data-active="true"], :scope > [role="tab"][aria-selected="true"]',
      );
      if (activeBtn) ro.observe(activeBtn);
    }

    return () => {
      ro?.disconnect();
    };
  }, [activeKey]);

  const indicator = React.createElement('span', {
    className: 'fmail-seg-indicator',
    'aria-hidden': 'true',
  });

  return { containerRef, indicator };
}
