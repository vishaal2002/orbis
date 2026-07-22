import type { LatLng, Mode } from '../types';
import { MODE_META } from '../modes';

/**
 * Orbis keeps its primary state in the URL: which lens you're looking through,
 * and where you're looking. Without this there is no sharing, no bookmarking,
 * no refresh persistence — and the browser Back button leaves the site instead
 * of closing whatever is on top.
 */
export interface UrlState {
  mode: Mode | null;
  point: LatLng | null;
}

const isMode = (v: string): v is Mode => Object.hasOwn(MODE_META, v);

function parseCoord(v: string | null, limit: number): number | null {
  if (v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
}

export function readUrl(search: string = globalThis.location?.search ?? ''): UrlState {
  const q = new URLSearchParams(search);
  const rawMode = q.get('mode');
  const lat = parseCoord(q.get('lat'), 90);
  const lng = parseCoord(q.get('lng'), 180);
  return {
    mode: rawMode && isMode(rawMode) ? rawMode : null,
    point: lat !== null && lng !== null ? { lat, lng } : null,
  };
}

/** Build the query string for a given state. Coordinates are trimmed to ~10 m. */
export function buildSearch({ mode, point }: UrlState): string {
  const q = new URLSearchParams();
  if (mode) q.set('mode', mode);
  if (point) {
    q.set('lat', point.lat.toFixed(4));
    q.set('lng', point.lng.toFixed(4));
  }
  const s = q.toString();
  return s ? `?${s}` : globalThis.location.pathname;
}

/** Reflect state in the address bar without adding a history entry. */
export function replaceUrl(state: UrlState): void {
  const next = buildSearch(state);
  if (next !== globalThis.location.search + globalThis.location.hash) {
    globalThis.history.replaceState(globalThis.history.state, '', next);
  }
}

/** Overlays (fullscreen map, mode gallery) get a real history entry so that
 *  Back — including Android's system Back — dismisses them. */
export type Overlay = 'map' | 'gallery';

export function pushOverlay(overlay: Overlay): void {
  globalThis.history.pushState({ overlay }, '');
}

export function currentOverlay(): Overlay | null {
  const s = globalThis.history.state as { overlay?: Overlay } | null;
  return s?.overlay ?? null;
}
