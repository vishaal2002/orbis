import { useEffect, type RefObject } from 'react';

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function focusable(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    el =>
      // Skip nodes taken out of the tab order (e.g. the palette's roving-focus
      // rows are `tabindex="-1"`). Without this the trap's `last` element could
      // be an untabbable button, so Tab was never intercepted and focus escaped
      // the "modal" into the page behind it.
      el.tabIndex >= 0 &&
      (el.offsetWidth > 0 || el.offsetHeight > 0 || el === document.activeElement),
  );
}

/**
 * Makes a `role="dialog"` behave like one: moves focus in on open, keeps Tab
 * cycling inside it, closes on Escape, and returns focus to whatever opened it.
 *
 * Without this, `aria-modal="true"` is a lie — screen-reader and keyboard users
 * land outside the dialog and can tab straight into the page behind it.
 */
export function useFocusTrap(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  onClose?: () => void,
  /** CSS selector for the control that should receive focus first. */
  initialFocus?: string,
): void {
  useEffect(() => {
    const root = ref.current;
    if (!active || !root) return;

    const restoreTo = document.activeElement as HTMLElement | null;

    // Prefer the caller's primary action, else the first control, else the
    // container itself. Focusing the primary action keeps Enter meaningful.
    const preferred = initialFocus ? root.querySelector<HTMLElement>(initialFocus) : null;
    const initial = preferred ?? focusable(root)[0] ?? root;
    if (initial === root && !root.hasAttribute('tabindex')) root.setAttribute('tabindex', '-1');
    initial.focus({ preventScroll: true });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && onClose) {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusable(root);
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items.at(-1)!;
      const activeEl = document.activeElement;
      if (e.shiftKey && (activeEl === first || activeEl === root)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && activeEl === last) {
        e.preventDefault();
        first.focus();
      }
    };

    root.addEventListener('keydown', onKeyDown);
    return () => {
      root.removeEventListener('keydown', onKeyDown);
      restoreTo?.focus?.({ preventScroll: true });
      // (focus is restored to whatever opened the dialog)
    };
  }, [ref, active, onClose]);
}
