import { useEffect, useState } from 'react';

/** Does this browser actually give us a WebGL context? */
export function hasWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return Boolean(
      globalThis.WebGLRenderingContext &&
        (canvas.getContext('webgl') ?? canvas.getContext('experimental-webgl')),
    );
  } catch {
    return false;
  }
}

/** Reactive `navigator.onLine`. Coarse (it can't see a captive portal), but it
 *  reliably catches the "wifi dropped" case that used to fail silently. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(() => globalThis.navigator?.onLine ?? true);
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    globalThis.addEventListener('online', up);
    globalThis.addEventListener('offline', down);
    return () => {
      globalThis.removeEventListener('online', up);
      globalThis.removeEventListener('offline', down);
    };
  }, []);
  return online;
}
