// ── Shared dig-mode timeline ───────────────────────────────────
// The globe beam animation and the InfoPanel depth gauge both key off the
// same click, so sharing duration + easing here keeps them in lockstep
// without lifting per-frame progress through React state.

export const DIG_MS = 2600; // drill: click → breakthrough
export const DIG_BURST_MS = 900; // breakthrough ring burst at the exit

export const EARTH_RADIUS_KM = 6371;
export const EARTH_DIAMETER_KM = 12_742;

export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

export const prefersReducedMotion = (): boolean =>
  globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** Eased fraction of the tunnel completed at `elapsed` ms after the click. */
export function digProgress(elapsedMs: number): number {
  return easeInOutCubic(Math.min(1, Math.max(0, elapsedMs / DIG_MS)));
}

export interface EarthLayer {
  name: string;
  /** Radial depth range from the surface, km. */
  fromKm: number;
  toKm: number;
  blurb: string;
  color: string;
}

export const EARTH_LAYERS: EarthLayer[] = [
  { name: 'Crust', fromKm: 0, toKm: 35, blurb: 'Solid rock — everything we have ever drilled', color: '#9fb3c8' },
  { name: 'Mantle', fromKm: 35, toKm: 2890, blurb: 'Slow-flowing silicate rock, up to ~3,700°C', color: '#ff9d5c' },
  { name: 'Outer core', fromKm: 2890, toKm: 5150, blurb: 'Churning liquid iron — source of the magnetic field', color: '#ff6b4a' },
  { name: 'Inner core', fromKm: 5150, toKm: EARTH_RADIUS_KM, blurb: 'Solid iron-nickel ball, ~5,400°C', color: '#ffd54a' },
];

/** Radial depth below the surface for a distance travelled along the tunnel. */
export function radialDepthKm(travelledKm: number): number {
  return EARTH_RADIUS_KM - Math.abs(EARTH_RADIUS_KM - travelledKm);
}

/**
 * Fraction of a layer's total path length (both crossings — going in and
 * coming out) already tunnelled through. Monotonic in `travelledKm`.
 */
export function layerFill(layer: EarthLayer, travelledKm: number): number {
  // Descending pass [fromKm, toKm], ascending pass mirrored about the centre.
  const spans: [number, number][] = [
    [layer.fromKm, layer.toKm],
    [EARTH_DIAMETER_KM - layer.toKm, EARTH_DIAMETER_KM - layer.fromKm],
  ];
  let total = 0;
  let done = 0;
  for (const [a, b] of spans) {
    const len = Math.min(b, EARTH_DIAMETER_KM) - a;
    if (len <= 0) continue;
    total += len;
    done += Math.min(Math.max(travelledKm - a, 0), len);
  }
  return total > 0 ? done / total : 0;
}
