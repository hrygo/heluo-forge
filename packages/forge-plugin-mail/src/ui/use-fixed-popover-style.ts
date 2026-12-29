import * as React from 'react';

function resolveFixedContainingBlock(el: HTMLElement): HTMLElement | null {
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    let anc = el.parentElement;
    while (anc && anc !== document.documentElement) {
      const cs = window.getComputedStyle(anc);
      if (cs) {
        const hasTransform = Boolean(cs.transform && cs.transform !== 'none');
        const hasPerspective = Boolean(cs.perspective && cs.perspective !== 'none');
        const hasFilter = Boolean(cs.filter && cs.filter !== 'none');
        const backdrop = (cs as CSSStyleDeclaration & { backdropFilter?: string }).backdropFilter;
        const hasBackdrop = Boolean(backdrop && backdrop !== 'none');
        const containerType = (cs as CSSStyleDeclaration & { containerType?: string }).containerType;
        const hasContainer = Boolean(containerType && containerType !== 'normal');
        const contain = cs.contain ?? '';
        const hasContain = /\b(layout|paint|strict|content)\b/u.test(contain);
        const willChange = cs.willChange ?? '';
        const hasWillChange = /\b(transform|perspective|filter|backdrop-filter)\b/u.test(willChange);
        if (hasTransform || hasPerspective || hasFilter || hasBackdrop || hasContainer || hasContain || hasWillChange) {
          return anc;
        }
      }
      anc = anc.parentElement;
    }
  }
  if (typeof el.closest === 'function') {
    return (el.closest('.fmail-root') as HTMLElement | null) ?? null;
  }
  return null;
}

/**
 * Compute containing-block-safe `position: fixed` style for popovers so menus
 * escape `overflow: hidden/auto` parents inside the DSH container-queried root.
 * Falls back to `undefined` in headless test environments with zero rects.
 */
export function useFixedPopoverStyle(
  open: boolean,
  anchorRef: React.RefObject<HTMLElement | null>,
  {
    align = 'left',
    minWidth = 140,
    maxWidth = 320,
    zIndex = 100,
    gap = 4,
  }: {
    align?: 'left' | 'right';
    minWidth?: number;
    maxWidth?: number;
    zIndex?: number;
    gap?: number;
  } = {},
): React.CSSProperties | undefined {
  const [style, setStyle] = React.useState<React.CSSProperties | undefined>(undefined);

  React.useEffect(() => {
    if (!open) {
      setStyle(undefined);
      return undefined;
    }
    const updatePosition = () => {
      const el = anchorRef.current;
      if (!el || typeof el.getBoundingClientRect !== 'function') {
        setStyle(undefined);
        return;
      }
      const rect = el.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        setStyle(undefined);
        return;
      }
      const fixedBlock = resolveFixedContainingBlock(el);
      const blockRect = fixedBlock && typeof fixedBlock.getBoundingClientRect === 'function'
        ? fixedBlock.getBoundingClientRect()
        : null;
      const hasBlockRect = Boolean(blockRect && (blockRect.width > 0 || blockRect.height > 0));
      const offsetX = hasBlockRect ? blockRect!.left : 0;
      const offsetY = hasBlockRect ? blockRect!.top : 0;
      const containerWidth = hasBlockRect
        ? blockRect!.width
        : (typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1280);
      const containerHeight = hasBlockRect
        ? blockRect!.height
        : (typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 760);

      const width = Math.min(Math.max(minWidth, rect.width), Math.max(minWidth, Math.min(maxWidth, containerWidth - 16)));
      const rawLeft = align === 'right' ? rect.right - offsetX - width : rect.left - offsetX;
      const relLeft = Math.max(8, Math.min(rawLeft, Math.max(8, containerWidth - width - 8)));
      const relTop = rect.top - offsetY;
      const relBottom = rect.bottom - offsetY;
      const spaceBelow = Math.max(0, containerHeight - relBottom - 12);
      const spaceAbove = Math.max(0, relTop - 12);
      const openUpward = spaceBelow < 160 && spaceAbove > spaceBelow;
      const maxHeight = Math.max(96, Math.min(280, openUpward ? spaceAbove : spaceBelow));

      setStyle({
        position: 'fixed',
        left: `${relLeft}px`,
        right: 'auto',
        minWidth: `${minWidth}px`,
        maxWidth: `${Math.min(maxWidth, containerWidth - 16)}px`,
        marginTop: 0,
        ...(openUpward
          ? { top: 'auto', bottom: `${Math.max(8, containerHeight - relTop + gap)}px` }
          : { top: `${relBottom + gap}px`, bottom: 'auto' }),
        maxHeight: `${maxHeight}px`,
        zIndex,
      });
    };

    updatePosition();
    const cleanups: Array<() => void> = [];
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', updatePosition);
      window.addEventListener('scroll', updatePosition, true);
      cleanups.push(() => {
        window.removeEventListener('resize', updatePosition);
        window.removeEventListener('scroll', updatePosition, true);
      });
    }
    return () => {
      for (const fn of cleanups) fn();
    };
  }, [align, anchorRef, gap, maxWidth, minWidth, open, zIndex]);

  return style;
}
