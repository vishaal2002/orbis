import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as THREE from 'three';
import GlobeGL, { type GlobeInstance } from 'globe.gl';
// Import the four functions we use directly; `import * as turf from '@turf/turf'`
// pulls the entire library (~hundreds of kB) into the globe chunk.
import { area as turfArea } from '@turf/area';
import { bbox as turfBbox } from '@turf/bbox';
import { booleanPointInPolygon as turfPointInPolygon } from '@turf/boolean-point-in-polygon';
import { centroid as turfCentroid } from '@turf/centroid';
import { point as turfPoint } from '@turf/helpers';
import type { Feature, FeatureCollection, Geometry, Polygon, MultiPolygon } from 'geojson';
import type { Mode, LatLng, BlastType, ShrinkState, City, Wonder, ISSPosition, FlightMode, CountryFact } from '../types';
import { useTheme } from '../theme';
import {
  getAntipode,
  getClimateTwins,
  getNearestCity,
  getCitiesInRadius,
  destinationPoint,
  generateCirclePolygon,
  getBlastZones,
  subsolarPoint,
  isDaylight,
  getCountryFact,
  NATURAL_WONDERS,
  CITIES,
  buildVisaMap,
  VISA_COLORS,
  COUNTRY_FACTS,
  countryDensity,
  densityColor,
} from '../data';
import { createNightLightsTexture, NIGHT_LIGHTS_BASE_URL } from '../lib/nightLightsTexture';
import { createDayNightMaterial, updateDayNightUniforms } from '../lib/dayNightMaterial';
import { DIG_MS, DIG_BURST_MS, digProgress } from '../lib/dig';

const ACCENT = '#4FACFE';
const CYAN = '#00F2FE';
const CRUISE_KMH = 900;
// Self-hosted, same-origin assets. These were previously hotlinked from
// raw.githubusercontent.com — which GitHub's terms forbid using as a CDN, is
// rate-limited and has no SLA. Downscaled to 2K and re-encoded, the four
// textures went from ~7.9 MB to ~1.2 MB with no perceptible quality loss.
const GEO_URL = '/data/countries.geojson';
const TEX = '/textures';
const COLOR_URL = `${TEX}/earth-color.jpg`;
const BUMP_URL = `${TEX}/earth-bump.jpg`;
const WATER_URL = `${TEX}/earth-water.jpg`;
// Clouds ship as a greyscale alpha mask (luminance = opacity) rather than a
// 4.9 MB RGBA PNG; the material below reads it through `alphaMap`.
const CLOUDS_URL = `${TEX}/earth-clouds.jpg`;
const CLOUDS_ALT = 0.006;
const CLOUDS_ROTATION = 0.004; // deg / frame

const ATMO = {
  dark: { color: '#4facfe', alt: 0.22 },
  light: { color: '#bcd8ff', alt: 0.26 },
} as const;

// ── Globe zoom boundary (single source of truth) ───────────────
// HANDOFF_ALT is the globe's deepest zoom: at this altitude the 2D satellite
// map takes over — the same way for scroll, pinch, AND the zoom-in button.
// Above REARM_ALT the globe re-arms. minDistance sits just inside the handoff
// so the boundary is always crossable and the globe never silently overshoots it.
const GLOBE_UNITS = 100; // three-globe globe radius, in scene units
const HANDOFF_ALT = 0.2;
const REARM_ALT = 0.7;
const GLOBE_MIN_DISTANCE = GLOBE_UNITS * (1 + HANDOFF_ALT) - 4; // = 116

// Run non-critical work when the main thread is idle (keeps the first paint
// and the cinematic fly-in smooth on weaker devices). Falls back to a timer.
function idleCall(cb: () => void): void {
  const w = globalThis as unknown as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (w.requestIdleCallback) w.requestIdleCallback(cb, { timeout: 2500 });
  else globalThis.setTimeout(cb, 1200);
}

export interface GlobeHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  reset: () => void;
  flyTo: (lat: number, lng: number) => void;
}

// ── module-level GeoJSON cache (fetch once, reuse) ─────────────
let countriesCache: FeatureCollection | null = null;
let countriesPromise: Promise<FeatureCollection> | null = null;
function loadCountries(): Promise<FeatureCollection> {
  if (countriesCache) return Promise.resolve(countriesCache);
  if (!countriesPromise) {
    countriesPromise = fetch(GEO_URL)
      .then(r => {
        if (!r.ok) throw new Error(`countries: ${r.status}`);
        return r.json() as Promise<FeatureCollection>;
      })
      .then(fc => {
        countriesCache = fc;
        return fc;
      })
      .catch(err => {
        // Don't cache the rejection, or every later retry resolves to it.
        countriesPromise = null;
        throw err;
      });
  }
  return countriesPromise;
}

// ── feature helpers ───────────────────────────────────────────
type Props = Record<string, unknown>;
const iso2 = (f: Feature): string =>
  String(
    (f.properties as Props)?.['ISO_A2'] ??
      (f.properties as Props)?.['ISO_A2_EH'] ??
      (f.properties as Props)?.['ISO3166-1-Alpha-2'] ??
      '',
  ).toUpperCase();
const cName = (f: Feature): string =>
  String(
    (f.properties as Props)?.['ADMIN'] ??
      (f.properties as Props)?.['NAME'] ??
      (f.properties as Props)?.['name'] ??
      'Unknown',
  );

function shiftGeometry(geom: Geometry, dLng: number, dLat: number): Geometry {
  if (geom.type === 'Polygon') {
    const g = geom as Polygon;
    return {
      type: 'Polygon',
      coordinates: g.coordinates.map(ring => ring.map(([x, y]) => [x + dLng, y + dLat])),
    };
  }
  if (geom.type === 'MultiPolygon') {
    const g = geom as MultiPolygon;
    return {
      type: 'MultiPolygon',
      coordinates: g.coordinates.map(poly => poly.map(ring => ring.map(([x, y]) => [x + dLng, y + dLat]))),
    };
  }
  return geom;
}

// ── globe.gl datum shapes ─────────────────────────────────────
interface PointDatum { lat: number; lng: number; color: string; size: number; label?: string; }
interface ArcDatum { startLat: number; startLng: number; endLat: number; endLng: number; color: string | string[]; }
interface RingDatum { lat: number; lng: number; maxR: number; speed: number; period: number; color: string; }
interface LabelDatum { lat: number; lng: number; text: string; color: string; size: number; }
interface PolyDatum { feat: Feature; cap: string; side: string; stroke: string; alt: number; label?: string; }
interface HtmlDatum { lat: number; lng: number; color: string; kind: 'reticle' | 'impact'; label?: string; }

const tipInner = (title: string, sub?: string) => {
  const subHtml = sub ? `<small>${sub}</small>` : '';
  return `<div class="el-tooltip"><b>${title}</b>${subHtml}</div>`;
};
const tip = (title: string, sub?: string) => tipInner(title, sub);

/** "#rrggbb" + alpha → "rgba(r,g,b,a)". */
function hexA(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const r = Number.parseInt(h.slice(0, 2), 16);
  const gC = Number.parseInt(h.slice(2, 4), 16);
  const b = Number.parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${gC}, ${b}, ${alpha})`;
}

const prefersReduced = (): boolean =>
  globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

function makeMarker(d: HtmlDatum): HTMLElement {
  const el = document.createElement('div');
  el.className = `gx-marker gx-${d.kind}`;
  el.style.setProperty('--c', d.color);
  const chip = d.label ? `<span class="gx-chip">${d.label}</span>` : '';
  el.innerHTML = `<span class="gx-core"></span><span class="gx-ring"></span>${chip}`;
  return el;
}

interface GlobeProps {
  mode: Mode;
  onPointClick: (lat: number, lng: number) => void;
  selectedPoint: LatLng | null;
  blastType: BlastType;
  isLanding: boolean;
  passportCode: string;
  flightHours: number;
  shrink: ShrinkState;
  shrinkStage: 'source' | 'target';
  onShrinkUpdate: (s: ShrinkState) => void;
  onEnterMap: (lat: number, lng: number) => void;
  mapOpen: boolean;
  flightMode: FlightMode;
  compareCodes: [string, string];
  timelineCode: string;
  route: { from: City | null; to: City | null };
  wonder: Wonder | null;
  discoverCountry: CountryFact | null;
  iss: ISSPosition | null;
  onInteract: () => void;
  onDoubleClick: () => void;
  onReady: () => void;
  onToast: (msg: string) => void;
  /** A required asset (texture / country outlines) failed to load. */
  onAssetError: () => void;
}

const Globe = forwardRef<GlobeHandle, GlobeProps>(function Globe(props, ref) {
  const {
    mode,
    onPointClick,
    selectedPoint,
    blastType,
    isLanding,
    passportCode,
    flightHours,
    shrink,
    shrinkStage,
    onShrinkUpdate,
    onEnterMap,
    mapOpen,
    flightMode,
    compareCodes,
    timelineCode,
    route,
    wonder,
    discoverCountry,
    iss,
    onInteract,
    onDoubleClick,
    onReady,
    onToast,
    onAssetError,
  } = props;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;
  const onAssetErrorRef = useRef(onAssetError);
  onAssetErrorRef.current = onAssetError;

  const { theme } = useTheme();
  const containerRef = useRef<HTMLDivElement>(null);
  const globeRef = useRef<GlobeInstance | null>(null);
  const resumeTimer = useRef<number | null>(null);
  const shrinkSource = useRef<{ feature: Feature; centroid: [number, number] } | null>(null);
  const cloudsRef = useRef<THREE.Mesh | null>(null);
  const cloudsRaf = useRef<number | null>(null);
  const dayTexRef = useRef<THREE.Texture | null>(null);
  const nightTexRef = useRef<THREE.Texture | null>(null);
  const dayNightMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const savedGlobeMatRef = useRef<THREE.Material | null>(null);
  const spaceGroupRef = useRef<THREE.Group | null>(null);
  const digGroupRef = useRef<THREE.Group | null>(null);
  const digRaf = useRef<number | null>(null);
  const mapOpenRef = useRef(mapOpen);
  const armedRef = useRef(true);
  const prevMapOpen = useRef(mapOpen);
  const onEnterMapRef = useRef(onEnterMap);
  onEnterMapRef.current = onEnterMap;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const flightModeRef = useRef(flightMode);
  flightModeRef.current = flightMode;
  const isLandingRef = useRef(isLanding);
  isLandingRef.current = isLanding;
  const onInteractRef = useRef(onInteract);
  onInteractRef.current = onInteract;
  const onDoubleClickRef = useRef(onDoubleClick);
  onDoubleClickRef.current = onDoubleClick;
  const dustRef = useRef<THREE.Points | null>(null);
  const lifeRaf = useRef<number | null>(null);
  const pointerTarget = useRef({ x: 0, y: 0 });
  // [west, south, east, north] per country — cheap reject before point-in-polygon
  const bboxRef = useRef<[number, number, number, number][]>([]);
  // throttle rapid re-fires that thrash overlapping camera tweens (stutter)
  const lastClickAt = useRef(0);

  const [countries, setCountries] = useState<Feature[]>([]);
  const [shrinkPolys, setShrinkPolys] = useState<PolyDatum[]>([]);

  const applyDayNightGlobe = useCallback(() => {
    const g = globeRef.current;
    if (!g || !nightTexRef.current) return false;
    const dayTex =
      dayTexRef.current ?? (savedGlobeMatRef.current as THREE.MeshPhongMaterial | null)?.map ?? null;
    if (!dayTex) return false;
    if (!savedGlobeMatRef.current) savedGlobeMatRef.current = g.globeMaterial();
    if (!dayNightMatRef.current) {
      dayNightMatRef.current = createDayNightMaterial(dayTex, nightTexRef.current);
    } else {
      dayNightMatRef.current.uniforms.dayTexture!.value = dayTex;
      dayNightMatRef.current.uniforms.nightTexture!.value = nightTexRef.current;
    }
    g.globeMaterial(dayNightMatRef.current);
    return true;
  }, []);

  const dim = theme === 'dark' ? '#2c3a4f' : '#aebccd';

  // ── init once ───────────────────────────────────────────────
  useEffect(() => {
    if (!containerRef.current) return;
    const reduceMotion = prefersReduced();
    // Detect weaker devices so we can lighten first load (deferred/skip textures,
    // a shorter fly-in). Defaults assume a capable device when the API is absent.
    const nav = navigator as Navigator & { deviceMemory?: number };
    const lowEnd = (nav.deviceMemory ?? 8) <= 4 || (nav.hardwareConcurrency ?? 8) <= 4;
    let disposed = false;
    const whenIdle = (cb: () => void) => idleCall(() => { if (!disposed) cb(); });

    // Only the colour map loads on the critical path; relief/oceans/clouds are
    // deferred so the first paint + fly-in aren't fighting extra decodes.
    const globe = new GlobeGL(containerRef.current)
      .backgroundColor('rgba(0,0,0,0)')
      .width(globalThis.innerWidth)
      .height(globalThis.innerHeight)
      .showAtmosphere(true);

    // Paint the sphere a deep ocean blue up front. Previously the colour map was
    // the globe's only appearance, so if it failed to load the planet rendered as
    // nothing at all — markers and beams floating in empty space.
    const baseMat = globe.globeMaterial() as THREE.MeshPhongMaterial;
    baseMat.color = new THREE.Color('#12395c');
    baseMat.needsUpdate = true;

    new THREE.TextureLoader().load(
      COLOR_URL,
      tex => {
        if (disposed) { tex.dispose(); return; }
        tex.colorSpace = THREE.SRGBColorSpace;
        const mat = globe.globeMaterial() as THREE.MeshPhongMaterial;
        mat.map = tex;
        mat.color = new THREE.Color('#ffffff'); // let the texture supply the colour
        mat.needsUpdate = true;
        dayTexRef.current = tex;
      },
      undefined,
      () => {
        if (!disposed) onAssetErrorRef.current();
      },
    );

    const controls = globe.controls();
    controls.autoRotate = true;
    controls.autoRotateSpeed = 0.25;
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.rotateSpeed = 0.6;
    controls.enableZoom = true;
    controls.zoomSpeed = 0.9;
    controls.minDistance = GLOBE_MIN_DISTANCE; // floor sits just inside the map handoff
    controls.maxDistance = 600;
    globeRef.current = globe;

    // relief (bump) + glossy oceans (specular map) — deferred to idle so they
    // don't compete with the first paint and the cinematic fly-in
    whenIdle(() => {
      globe.bumpImageUrl(BUMP_URL);
      new THREE.TextureLoader().load(
        WATER_URL,
        tex => {
          if (disposed) { tex.dispose(); return; }
          const mat = globe.globeMaterial() as THREE.MeshPhongMaterial;
          mat.specularMap = tex;
          mat.specular = new THREE.Color('#1b2a38');
          mat.shininess = 14;
          mat.needsUpdate = true;
        },
        undefined,
        () => undefined,
      );
    });

    // hand off to the 2D satellite map once the user zooms in deep
    globe.onZoom((pov: { lat: number; lng: number; altitude: number }) => {
      if (mapOpenRef.current) return;
      if (pov.altitude <= HANDOFF_ALT && armedRef.current) {
        armedRef.current = false;
        onEnterMapRef.current(pov.lat, pov.lng);
      } else if (pov.altitude > REARM_ALT) {
        armedRef.current = true;
      }
    });

    // cinematic intro — emerge from deep space and approach Earth
    // (reduced-motion: settle straight to the resting view, no long fly-in)
    let flyIn1: ReturnType<typeof setTimeout> | undefined;
    let flyIn2: ReturnType<typeof setTimeout> | undefined;
    if (reduceMotion) {
      globe.pointOfView({ lat: 22, lng: 14, altitude: 2.3 }, 0);
    } else if (lowEnd) {
      // weaker device: one short approach instead of the long multi-stage fly-in
      globe.pointOfView({ lat: 10, lng: -20, altitude: 4.2 }, 0);
      flyIn1 = setTimeout(() => globe.pointOfView({ lat: 22, lng: 14, altitude: 2.3 }, 1600), 200);
    } else {
      globe.pointOfView({ lat: 4, lng: -34, altitude: 5.4 }, 0);
      flyIn1 = setTimeout(() => globe.pointOfView({ lat: 15, lng: -8, altitude: 3.4 }, 2600), 250);
      flyIn2 = setTimeout(() => globe.pointOfView({ lat: 22, lng: 14, altitude: 2.3 }, 3200), 2500);
    }

    // soft volumetric cloud shell — deferred to idle, and skipped on low-end
    // devices (silently skipped if the texture is unavailable)
    if (!lowEnd) {
      whenIdle(() => {
        new THREE.TextureLoader().load(
          CLOUDS_URL,
          tex => {
            if (disposed) { tex.dispose(); return; }
            const radius = globe.getGlobeRadius() * (1 + CLOUDS_ALT);
            const clouds = new THREE.Mesh(
              new THREE.SphereGeometry(radius, 96, 96),
              // white shell, opacity driven by the greyscale mask
              new THREE.MeshPhongMaterial({
                color: 0xffffff,
                alphaMap: tex,
                transparent: true,
                opacity: 0.8,
                depthWrite: false,
              }),
            );
            globe.scene().add(clouds);
            cloudsRef.current = clouds;
            const spin = () => {
              clouds.rotation.y += (CLOUDS_ROTATION * Math.PI) / 180;
              cloudsRaf.current = requestAnimationFrame(spin);
            };
            if (!reduceMotion) spin();
          },
          undefined,
          () => undefined,
        );
      });
    }

    // space view: Moon + orbit ring (hidden until Space mode)
    {
      const gr = globe.getGlobeRadius();
      const moonDist = gr * 4.2;
      const group = new THREE.Group();
      const torus = new THREE.Mesh(
        new THREE.TorusGeometry(moonDist, 0.4, 8, 180),
        new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.3 }),
      );
      torus.rotation.x = Math.PI / 2;
      const moon = new THREE.Mesh(
        new THREE.SphereGeometry(gr * 0.27, 48, 48),
        new THREE.MeshPhongMaterial({ color: '#c2c7d0', shininess: 2 }),
      );
      moon.position.set(moonDist, 0, 0);
      group.add(torus, moon);
      group.rotation.z = 0.32;
      group.visible = false;
      globe.scene().add(group);
      spaceGroupRef.current = group;
    }

    // faint, distant stardust — atmospheric, never attention-grabbing
    {
      const gr = globe.getGlobeRadius();
      const N = 520;
      const pos = new Float32Array(N * 3);
      for (let i = 0; i < N; i++) {
        const r = gr * (1.7 + Math.random() * 2.0);
        const th = Math.random() * Math.PI * 2;
        const ph = Math.acos(2 * Math.random() - 1);
        pos[i * 3] = r * Math.sin(ph) * Math.cos(th);
        pos[i * 3 + 1] = r * Math.cos(ph);
        pos[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
      }
      const dustGeo = new THREE.BufferGeometry();
      dustGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const dust = new THREE.Points(
        dustGeo,
        new THREE.PointsMaterial({
          color: 0x8fb0d8,
          size: 1.6,
          sizeAttenuation: false, // fixed tiny pixels — no near-camera bokeh
          transparent: true,
          opacity: 0.35,
          depthWrite: false,
        }),
      );
      dust.raycast = () => undefined; // never intercept clicks
      globe.scene().add(dust);
      dustRef.current = dust;
    }

    // mouse-reactive sun: the globe's shading follows the pointer
    let dirLight: THREE.DirectionalLight | undefined;
    let lightBase: THREE.Vector3 | null = null;
    try {
      const lights = (globe as unknown as { lights: () => THREE.Light[] }).lights?.() ?? [];
      dirLight = lights.find(l => l.type === 'DirectionalLight') as THREE.DirectionalLight | undefined;
      if (dirLight) lightBase = dirLight.position.clone();
    } catch {
      /* lights() unavailable — skip reactive lighting */
    }

    const tmpVec = new THREE.Vector3();
    const axisY = new THREE.Vector3(0, 1, 0);
    const axisX = new THREE.Vector3(1, 0, 0);
    const life = () => {
      if (dustRef.current) {
        dustRef.current.rotation.y += 0.00045;
        dustRef.current.rotation.x += 0.00018;
      }
      if (dirLight && lightBase) {
        tmpVec.copy(lightBase);
        tmpVec.applyAxisAngle(axisY, pointerTarget.current.x * 0.22);
        tmpVec.applyAxisAngle(axisX, -pointerTarget.current.y * 0.16);
        dirLight.position.lerp(tmpVec, 0.025);
      }
      lifeRaf.current = requestAnimationFrame(life);
    };

    const onPointerMove = (e: PointerEvent) => {
      pointerTarget.current.x = (e.clientX / globalThis.innerWidth) * 2 - 1;
      pointerTarget.current.y = (e.clientY / globalThis.innerHeight) * 2 - 1;
    };
    // ambient drift + mouse-reactive light — skipped entirely for reduced motion
    if (!reduceMotion) {
      life();
      globalThis.addEventListener('pointermove', onPointerMove);
    }

    // globe-as-CTA: any interaction during landing dives into the experience
    const onInteractStart = () => {
      if (isLandingRef.current) onInteractRef.current();
    };
    controls.addEventListener('start', onInteractStart);
    containerRef.current.addEventListener('pointerdown', onInteractStart);

    // easter egg: double-click the Earth → fly to your location
    const onDbl = () => {
      if (!isLandingRef.current) onDoubleClickRef.current();
    };
    containerRef.current.addEventListener('dblclick', onDbl);

    const onResize = () => globe.width(globalThis.innerWidth).height(globalThis.innerHeight);
    globalThis.addEventListener('resize', onResize);

    loadCountries()
      .then(fc => {
        setCountries(fc.features);
        onReadyRef.current();
      })
      .catch(() => {
        // Without outlines, True Size / Visa / Population have nothing to draw.
        onAssetErrorRef.current();
        onReadyRef.current();
      });

    return () => {
      disposed = true;
      if (flyIn1) clearTimeout(flyIn1);
      if (flyIn2) clearTimeout(flyIn2);
      globalThis.removeEventListener('resize', onResize);
      globalThis.removeEventListener('pointermove', onPointerMove);
      controls.removeEventListener('start', onInteractStart);
      containerRef.current?.removeEventListener('pointerdown', onInteractStart);
      containerRef.current?.removeEventListener('dblclick', onDbl);
      if (lifeRaf.current) cancelAnimationFrame(lifeRaf.current);
      if (dustRef.current) {
        globe.scene().remove(dustRef.current);
        dustRef.current.geometry.dispose();
        (dustRef.current.material as THREE.Material).dispose();
        dustRef.current = null;
      }
      if (cloudsRaf.current) cancelAnimationFrame(cloudsRaf.current);
      if (cloudsRef.current) {
        globe.scene().remove(cloudsRef.current);
        cloudsRef.current.geometry.dispose();
        (cloudsRef.current.material as THREE.Material).dispose();
        cloudsRef.current = null;
      }
      if (nightTexRef.current) {
        nightTexRef.current.dispose();
        nightTexRef.current = null;
      }
      if (dayNightMatRef.current) {
        dayNightMatRef.current.dispose();
        dayNightMatRef.current = null;
      }
      dayTexRef.current?.dispose();
      dayTexRef.current = null;
      savedGlobeMatRef.current = null;
      if (spaceGroupRef.current) {
        globe.scene().remove(spaceGroupRef.current);
        spaceGroupRef.current = null;
      }
      // Tear down globe.gl itself. Its internal render loop (rAF), the
      // WebGLRenderer, the <canvas> and the base material's maps (bump + water
      // specular were never disposed anywhere else) otherwise leak. Browsers
      // hard-cap live WebGL contexts (~16), so a remount — HMR in dev, or any
      // future route change — would eventually exhaust them and lose the context.
      const baseMat = globe.globeMaterial() as THREE.MeshPhongMaterial;
      baseMat.map?.dispose();
      baseMat.bumpMap?.dispose();
      baseMat.specularMap?.dispose();
      (globe as unknown as { _destructor?: () => void })._destructor?.();
      globeRef.current = null;
    };
  }, []);

  // ── preload day + night textures for the day/night shader ───
  useEffect(() => {
    const loader = new THREE.TextureLoader();
    const nightUrl = NIGHT_LIGHTS_BASE_URL.startsWith('//')
      ? `https:${NIGHT_LIGHTS_BASE_URL}`
      : NIGHT_LIGHTS_BASE_URL;
    loader.load(COLOR_URL, tex => {
      tex.colorSpace = THREE.SRGBColorSpace;
      dayTexRef.current = tex;
      if (modeRef.current === 'daynight') applyDayNightGlobe();
    });
    loader.load(nightUrl, tex => {
      tex.colorSpace = THREE.SRGBColorSpace;
      if (!nightTexRef.current) nightTexRef.current = tex;
      if (modeRef.current === 'daynight') applyDayNightGlobe();
    });
  }, [applyDayNightGlobe]);

  // ── cache each country's bounding box for fast click hit-testing ──
  useEffect(() => {
    bboxRef.current = countries.map(f => {
      try {
        return turfBbox(f) as [number, number, number, number];
      } catch {
        return [180, 90, -180, -90]; // degenerate box → never contains a point
      }
    });
  }, [countries]);

  // ── build NASA-style night lights texture from countries + city data ──
  // Deferred to idle: it's a heavy canvas build only needed for Day/Night,
  // so it must not compete with the intro on weaker devices.
  useEffect(() => {
    if (countries.length === 0 || nightTexRef.current) return;
    let cancelled = false;
    idleCall(() => {
      if (cancelled || nightTexRef.current) return;
      createNightLightsTexture(countries).then(tex => {
        if (cancelled) {
          tex.dispose();
          return;
        }
        nightTexRef.current = tex;
        if (modeRef.current === 'daynight') applyDayNightGlobe();
      }).catch(() => undefined);
    });
    return () => {
      cancelled = true;
    };
  }, [countries, applyDayNightGlobe]);

  // ── theme-aware atmosphere / clouds ─────────────────────────
  useEffect(() => {
    const g = globeRef.current;
    if (!g) return;
    const a = ATMO[theme];
    g.atmosphereColor(a.color).atmosphereAltitude(a.alt);
    if (cloudsRef.current) {
      (cloudsRef.current.material as THREE.MeshPhongMaterial).opacity = theme === 'dark' ? 0.78 : 0.5;
    }
  }, [theme]);

  // ── zoom controls (imperative) ──────────────────────────────
  useImperativeHandle(ref, () => ({
    zoomIn() {
      const g = globeRef.current;
      if (!g) return;
      const pov = g.pointOfView();
      const next = (pov.altitude ?? 2) * 0.6;
      // at the boundary, the button hands off to the 2D map — same as scroll/pinch
      if (next <= HANDOFF_ALT && armedRef.current && !mapOpenRef.current) {
        armedRef.current = false;
        onEnterMapRef.current(pov.lat ?? 0, pov.lng ?? 0);
        return;
      }
      g.pointOfView({ altitude: Math.max(next, HANDOFF_ALT) }, 450);
    },
    zoomOut() {
      const g = globeRef.current;
      if (!g) return;
      const pov = g.pointOfView();
      g.pointOfView({ altitude: Math.min((pov.altitude ?? 2) * 1.6, 4) }, 450);
    },
    reset() {
      globeRef.current?.pointOfView({ lat: 20, lng: 0, altitude: 2.3 }, 800);
    },
    flyTo(lat: number, lng: number) {
      armedRef.current = false; // a fly-to shouldn't trigger the map handoff
      globeRef.current?.pointOfView({ lat, lng, altitude: 0.9 }, 1400);
    },
    // Every method reads refs only, so the handle is stable for the component's
    // life — build it once instead of recreating four closures each render.
  }), []);

  // ── return from the 2D map → pull the camera back out ───────
  useEffect(() => {
    mapOpenRef.current = mapOpen;
    if (prevMapOpen.current && !mapOpen) {
      armedRef.current = true;
      globeRef.current?.pointOfView({ altitude: 1.6 }, 900);
    }
    prevMapOpen.current = mapOpen;
  }, [mapOpen]);

  // ── keep a gentle, living rotation (faster during landing) ──
  useEffect(() => {
    const g = globeRef.current;
    if (!g) return;
    g.controls().autoRotate = !prefersReduced();
    g.controls().autoRotateSpeed = isLanding ? 0.4 : 0.22;
  }, [isLanding]);

  // ── reset shrink layers when the comparison is cleared ──────
  useEffect(() => {
    if (!shrink.source) {
      shrinkSource.current = null;
      setShrinkPolys([]);
    }
  }, [shrink.source]);

  const pauseRotateThenResume = () => {
    const g = globeRef.current;
    if (!g) return;
    g.controls().autoRotate = false;
    if (resumeTimer.current) window.clearTimeout(resumeTimer.current);
    resumeTimer.current = window.setTimeout(() => {
      if (globeRef.current) globeRef.current.controls().autoRotate = !prefersReduced();
    }, 4000);
  };

  // ── click handling (mode-aware) ─────────────────────────────
  useEffect(() => {
    const g = globeRef.current;
    if (!g || isLanding) return;

    // Radius/blast fill polygons sit above the globe and block re-clicks inside the area.
    // True Size does the same: the highlighted source polygon would otherwise swallow
    // clicks on its own country, so a self-drop could never reach the guard below.
    g.pointerEventsFilter(obj => {
      const t = (obj as { __globeObjType?: string }).__globeObjType;
      if ((mode === 'flight' || mode === 'blast' || mode === 'truesize') && t === 'polygon') return false;
      return true;
    });

    const selectPoint = (lat: number, lng: number) => {
      pauseRotateThenResume();

      if (mode === 'truesize') {
        handleShrinkClick(lat, lng);
        return;
      }

      if (mode === 'dig') {
        // view ~70° off the clicked point so the through-planet beam reads side-on
        const [camLng, camLat] = destinationPoint(lat, lng, 7792, 90);
        g.pointOfView({ lat: camLat, lng: camLng, altitude: 2.1 }, 1200);
      } else {
        g.pointOfView({ lat, lng, altitude: 1.8 }, 1000);
      }
      onPointClick(lat, lng);
    };

    g.onGlobeClick(({ lat, lng }: { lat: number; lng: number }) => {
      // ignore rapid re-fires that stack competing camera tweens (stutter)
      const now = performance.now();
      if (now - lastClickAt.current < 200) return;
      lastClickAt.current = now;
      selectPoint(lat, lng);
    });

    g.onPointClick((pt: object, _ev, coords) => {
      if (mode !== 'flight' || flightModeRef.current !== 'reach') return;
      const p = pt as PointDatum;
      selectPoint(p.lat ?? coords.lat, p.lng ?? coords.lng);
    });

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, shrinkStage, countries, isLanding, onPointClick]);

  function findCountryAt(lat: number, lng: number): Feature | null {
    const pt = turfPoint([lng, lat]);
    const boxes = bboxRef.current;
    const useBox = boxes.length === countries.length;
    for (let i = 0; i < countries.length; i++) {
      // cheap bounding-box reject before the expensive point-in-polygon test
      if (useBox) {
        const b = boxes[i];
        if (lng < b[0] || lng > b[2] || lat < b[1] || lat > b[3]) continue;
      }
      try {
        if (turfPointInPolygon(pt, countries[i] as Feature<Polygon | MultiPolygon>)) {
          return countries[i];
        }
      } catch {
        /* skip non-polygon features */
      }
    }
    return null;
  }

  function areaKm2(f: Feature): number {
    return turfArea(f) / 1e6;
  }

  function handleShrinkClick(lat: number, lng: number) {
    const g = globeRef.current;
    if (!g) return;

    if (shrinkStage === 'source') {
      const f = findCountryAt(lat, lng);
      if (!f) return;
      const c = turfCentroid(f).geometry.coordinates as [number, number];
      shrinkSource.current = { feature: f, centroid: c };
      setShrinkPolys([{ feat: f, cap: 'rgba(79,172,254,0.35)', side: 'rgba(79,172,254,0.15)', stroke: ACCENT, alt: 0.012 }]);
      onShrinkUpdate({ source: { name: cName(f), areaKm2: areaKm2(f), lat: c[1] }, target: null });
      g.pointOfView({ lat: c[1], lng: c[0], altitude: 1.9 }, 1000);
    } else {
      dropSourceAt(lat, lng, findCountryAt(lat, lng));
    }
  }

  /** True Size target stage: move the source's ghost to (lat, lng). One ghost
   *  only — every drop replaces the last, and self-drops are rejected. */
  function dropSourceAt(lat: number, lng: number, targetFeat: Feature | null) {
    const g = globeRef.current;
    const src = shrinkSource.current;
    if (!g || !src) return;

    if (targetFeat && cName(targetFeat) === cName(src.feature)) {
      onToastRef.current(`${cName(src.feature)} can't be compared with itself — pick another spot`);
      return;
    }

    const dLng = lng - src.centroid[0];
    const dLat = lat - src.centroid[1];
    const ghostGeom = shiftGeometry(src.feature.geometry, dLng, dLat);
    const ghost: Feature = { type: 'Feature', properties: {}, geometry: ghostGeom };

    const targetName = targetFeat ? cName(targetFeat) : 'open water';
    const targetArea = targetFeat ? areaKm2(targetFeat) : 0;

    setShrinkPolys([
      { feat: src.feature, cap: 'rgba(79,172,254,0.18)', side: 'rgba(79,172,254,0.08)', stroke: ACCENT, alt: 0.012 },
      { feat: ghost, cap: 'rgba(0,242,254,0.25)', side: 'rgba(0,242,254,0.12)', stroke: CYAN, alt: 0.02 },
    ]);
    onShrinkUpdate({
      source: { name: cName(src.feature), areaKm2: areaKm2(src.feature), lat: src.centroid[1] },
      target: { name: targetName, areaKm2: targetArea },
    });
    g.pointOfView({ lat, lng, altitude: 1.9 }, 1000);
  }

  // ── render layers per mode ──────────────────────────────────
  useEffect(() => {
    const g = globeRef.current;
    if (!g) return;

    // wipe everything
    g.pointsData([]).ringsData([]).arcsData([]).labelsData([]).polygonsData([]).htmlElementsData([]);

    // Day/Night and Space manage their own layers in dedicated effects
    if (mode === 'daynight' || mode === 'space') return;

    const setHtml = (markers: HtmlDatum[]) =>
      g
        .htmlElementsData(markers)
        .htmlElement((d: object) => makeMarker(d as HtmlDatum))
        .htmlAltitude(0.012);
    const setPoints = (pts: PointDatum[]) =>
      g
        .pointsData(pts)
        .pointColor((d: object) => (d as PointDatum).color)
        .pointAltitude((d: object) => 0.01 + (d as PointDatum).size * 0.01)
        .pointRadius((d: object) => (d as PointDatum).size)
        .pointsMerge(false)
        .pointLabel((d: object) => {
          const p = d as PointDatum;
          return p.label ? tip(p.label) : '';
        });
    const setArcs = (arcs: ArcDatum[]) =>
      g
        .arcsData(arcs)
        .arcColor((d: object) => (d as ArcDatum).color)
        .arcStroke(1.5)
        .arcDashLength(0.4)
        .arcDashGap(0.2)
        .arcDashAnimateTime(2000);
    const setRings = (rings: RingDatum[]) =>
      g
        .ringsData(rings)
        .ringColor((d: object) => (d as RingDatum).color)
        .ringMaxRadius((d: object) => (d as RingDatum).maxR)
        .ringPropagationSpeed((d: object) => (d as RingDatum).speed)
        .ringRepeatPeriod((d: object) => (d as RingDatum).period)
        .ringAltitude(0.006);
    const setLabels = (labels: LabelDatum[]) =>
      g
        .labelsData(labels)
        .labelText((d: object) => (d as LabelDatum).text)
        .labelColor((d: object) => (d as LabelDatum).color)
        .labelSize((d: object) => (d as LabelDatum).size)
        .labelDotRadius(0.25)
        .labelAltitude(0.02);
    const setPolys = (polys: PolyDatum[]) =>
      g
        .polygonsData(polys)
        .polygonGeoJsonGeometry(
          (d: object) => (d as PolyDatum).feat.geometry as unknown as { type: string; coordinates: number[] },
        )
        .polygonCapColor((d: object) => (d as PolyDatum).cap)
        .polygonSideColor((d: object) => (d as PolyDatum).side)
        .polygonStrokeColor((d: object) => (d as PolyDatum).stroke)
        .polygonAltitude((d: object) => (d as PolyDatum).alt)
        .polygonLabel((d: object) => (d as PolyDatum).label ?? '')
        .onPolygonHover((h: object | null) =>
          g.polygonAltitude((d: object) =>
            d === h ? (d as PolyDatum).alt + 0.04 : (d as PolyDatum).alt,
          ),
        );

    // ── VISA: colour every country, no click needed ──────────
    if (mode === 'visa') {
      const visaMap = buildVisaMap(passportCode);
      const catText: Record<string, string> = {
        'visa-free': 'Visa-free / on arrival',
        'e-visa': 'e-Visa / ETA',
        'visa-required': 'Visa required',
        home: 'Home country',
      };
      const stroke = theme === 'dark' ? 'rgba(255,255,255,0.18)' : 'rgba(20,40,70,0.22)';
      const polys: PolyDatum[] = countries.map(f => {
        const cat = visaMap.get(iso2(f));
        const color = cat ? VISA_COLORS[cat] : 'rgba(130,140,155,0.22)';
        return {
          feat: f,
          cap: color,
          side: 'rgba(0,0,0,0.12)',
          stroke,
          alt: 0.008,
          label: tip(cName(f), cat ? catText[cat] : 'No data'),
        };
      });
      setPolys(polys).polygonsTransitionDuration(400);
      return;
    }

    // ── POPULATION: choropleth by density ───────────────────
    if (mode === 'population') {
      const factByIso = new Map(COUNTRY_FACTS.map(f => [f.code, f]));
      const stroke = theme === 'dark' ? 'rgba(255,255,255,0.18)' : 'rgba(20,40,70,0.22)';
      const neutral = theme === 'dark' ? 'rgba(130,140,155,0.22)' : 'rgba(160,170,185,0.35)';
      const polys: PolyDatum[] = countries.map(f => {
        const code = iso2(f);
        const fact = factByIso.get(code);
        const d = fact ? countryDensity(fact) : null;
        const color = d != null ? densityColor(d) : neutral;
        const label = d != null
          ? tip(cName(f), `${Math.round(d).toLocaleString()} / km²`)
          : tip(cName(f), 'No data');
        return { feat: f, cap: color, side: 'rgba(0,0,0,0.12)', stroke, alt: 0.008, label };
      });
      setPolys(polys).polygonsTransitionDuration(400);
      return;
    }

    // ── TIMELINE: highlight selected country ─────────────────
    if (mode === 'timeline') {
      const fact = getCountryFact(timelineCode);
      const f = countries.find(c => iso2(c) === timelineCode);
      const polys: PolyDatum[] = [];
      if (f) {
        polys.push({
          feat: f,
          cap: hexA(ACCENT, 0.34),
          side: hexA(ACCENT, 0.14),
          stroke: ACCENT,
          alt: 0.012,
          label: tip(fact?.name ?? cName(f)),
        });
      }
      setPolys(polys).polygonsTransitionDuration(500);
      const markers: HtmlDatum[] = [];
      if (fact) markers.push({ lat: fact.lat, lng: fact.lng, color: ACCENT, kind: 'reticle', label: `${fact.flag} ${fact.name}` });
      if (selectedPoint) markers.push({ lat: selectedPoint.lat, lng: selectedPoint.lng, color: CYAN, kind: 'reticle' });
      setHtml(markers);
      return;
    }

    // ── DISCOVER: spotlight the surprise country + glowing marker ──
    if (mode === 'discover') {
      if (!discoverCountry) return;
      const f = countries.find(c => iso2(c) === discoverCountry.code);
      if (f) {
        setPolys([
          {
            feat: f,
            cap: hexA(ACCENT, 0.34),
            side: hexA(ACCENT, 0.14),
            stroke: ACCENT,
            alt: 0.014,
            label: tip(`${discoverCountry.flag} ${discoverCountry.name}`, discoverCountry.capital),
          },
        ]).polygonsTransitionDuration(600);
      }
      setHtml([{ lat: discoverCountry.lat, lng: discoverCountry.lng, color: CYAN, kind: 'impact', label: `${discoverCountry.flag} ${discoverCountry.name}` }]);
      setRings([{ lat: discoverCountry.lat, lng: discoverCountry.lng, maxR: 6, speed: 2.4, period: 1400, color: ACCENT }]);
      return;
    }

    // ── TRUE SIZE: driven by click handler state (pick up → drop) ──
    if (mode === 'truesize') {
      setPolys(shrinkPolys).polygonsTransitionDuration(700);
      return;
    }

    // ── CLIMATE TWIN ─────────────────────────────────────────
    if (mode === 'climatetwin') {
      const city = selectedPoint ? getNearestCity(selectedPoint.lat, selectedPoint.lng, 25) : null;
      if (!city) {
        setPoints(
          CITIES.map(c => ({ lat: c.lat, lng: c.lng, color: dim, size: 0.16, label: tip(c.name, c.country) })),
        );
        return;
      }
      const twins = getClimateTwins(city);
      const twinNames = new Set(twins.map(t => t.city.name));
      setPoints([
        ...CITIES.filter(c => c.name !== city.name && !twinNames.has(c.name)).map(c => ({
          lat: c.lat, lng: c.lng, color: dim, size: 0.14, label: tip(c.name, c.country),
        })),
        ...twins.map(t => ({ lat: t.city.lat, lng: t.city.lng, color: CYAN, size: 0.34, label: tip(t.city.name, t.city.country) })),
      ]);
      setArcs(
        twins.map(t => ({
          startLat: city.lat, startLng: city.lng, endLat: t.city.lat, endLng: t.city.lng, color: CYAN,
        })),
      );
      setLabels(twins.map(t => ({ lat: t.city.lat, lng: t.city.lng, text: t.city.name, color: CYAN, size: 0.7 })));
      setHtml([{ lat: city.lat, lng: city.lng, color: ACCENT, kind: 'reticle', label: city.name }]);
      return;
    }

    // ── FLIGHT · REACH ───────────────────────────────────────
    if (mode === 'flight' && flightMode === 'reach') {
      if (!selectedPoint) return;
      const radiusKm = flightHours * CRUISE_KMH;
      const ring = generateCirclePolygon(selectedPoint.lat, selectedPoint.lng, radiusKm);
      const circleFeat: Feature = {
        type: 'Feature',
        properties: {},
        geometry: { type: 'Polygon', coordinates: [ring] },
      };
      setPolys([{ feat: circleFeat, cap: 'rgba(79,172,254,0.15)', side: 'rgba(79,172,254,0.08)', stroke: ACCENT, alt: 0.01 }]).polygonsTransitionDuration(400);

      const inRange = new Set(getCitiesInRadius(selectedPoint.lat, selectedPoint.lng, radiusKm).map(r => r.city.name));
      setHtml([{ lat: selectedPoint.lat, lng: selectedPoint.lng, color: ACCENT, kind: 'reticle', label: 'Origin' }]);
      setPoints([
        ...CITIES.map(c => ({
          lat: c.lat,
          lng: c.lng,
          color: inRange.has(c.name) ? ACCENT : dim,
          size: inRange.has(c.name) ? 0.34 : 0.13,
          label: tip(c.name, c.country),
        })),
      ]);
      return;
    }

    // ── COMPARE COUNTRIES: highlight both, reticles + labels ─
    if (mode === 'compare') {
      const a = getCountryFact(compareCodes[0]);
      const b = getCountryFact(compareCodes[1]);
      const fa = countries.find(f => iso2(f) === compareCodes[0]);
      const fb = countries.find(f => iso2(f) === compareCodes[1]);
      const polys: PolyDatum[] = [];
      if (fa) polys.push({ feat: fa, cap: hexA(ACCENT, 0.34), side: hexA(ACCENT, 0.14), stroke: ACCENT, alt: 0.012, label: tip(a?.name ?? cName(fa)) });
      if (fb) polys.push({ feat: fb, cap: hexA(CYAN, 0.3), side: hexA(CYAN, 0.12), stroke: CYAN, alt: 0.014, label: tip(b?.name ?? cName(fb)) });
      setPolys(polys).polygonsTransitionDuration(500);
      const markers: HtmlDatum[] = [];
      if (a) markers.push({ lat: a.lat, lng: a.lng, color: ACCENT, kind: 'reticle', label: `${a.flag} ${a.name}` });
      if (b) markers.push({ lat: b.lat, lng: b.lng, color: CYAN, kind: 'reticle', label: `${b.flag} ${b.name}` });
      setHtml(markers);
      return;
    }

    // ── FLIGHT · ROUTE: animated great-circle arc ────────────
    if (mode === 'flight' && flightMode === 'route') {
      const { from, to } = route;
      if (from && to) {
        setArcs([{ startLat: from.lat, startLng: from.lng, endLat: to.lat, endLng: to.lng, color: [ACCENT, CYAN] }]);
        setHtml([
          { lat: from.lat, lng: from.lng, color: ACCENT, kind: 'reticle', label: from.name },
          { lat: to.lat, lng: to.lng, color: CYAN, kind: 'impact', label: to.name },
        ]);
      }
      return;
    }

    // ── NATURAL WONDERS: dots + selected highlight ───────────
    if (mode === 'wonders') {
      setPoints(
        NATURAL_WONDERS.map(w => ({
          lat: w.lat,
          lng: w.lng,
          color: wonder?.id === w.id ? ACCENT : dim,
          size: wonder?.id === w.id ? 0.5 : 0.22,
          label: tip(`${w.emoji} ${w.name}`, w.country),
        })),
      );
      if (wonder) setHtml([{ lat: wonder.lat, lng: wonder.lng, color: ACCENT, kind: 'impact', label: `${wonder.emoji} ${wonder.name}` }]);
      return;
    }

    if (!selectedPoint) return;
    const { lat, lng } = selectedPoint;

    // ── DIG ─ through-planet beam is drawn in a dedicated 3D effect ─
    if (mode === 'dig') {
      const anti = getAntipode(lat, lng);
      const entry: HtmlDatum = { lat, lng, color: ACCENT, kind: 'reticle', label: 'Entry' };
      const exit: HtmlDatum = { lat: anti.lat, lng: anti.lng, color: CYAN, kind: 'impact', label: 'Antipode' };
      if (prefersReduced()) {
        setHtml([entry, exit]);
        return;
      }
      // hold the antipode marker back until the drill breaks through
      setHtml([entry]);
      const reveal = globalThis.setTimeout(() => setHtml([entry, exit]), DIG_MS);
      return () => globalThis.clearTimeout(reveal);
    }

    // ── BLAST ─ layered damage zones + impact reticle ────────
    if (mode === 'blast') {
      const zones = getBlastZones(blastType); // outer → inner
      const polys: PolyDatum[] = zones.map((z, i) => {
        const ring = generateCirclePolygon(lat, lng, z.radiusKm);
        const feat: Feature = {
          type: 'Feature',
          properties: {},
          geometry: { type: 'Polygon', coordinates: [ring] },
        };
        return {
          feat,
          cap: hexA(z.color, 0.22),
          side: hexA(z.color, 0.1),
          stroke: hexA(z.color, 0.85),
          alt: 0.006 + i * 0.0012, // inner zones float slightly higher
          label: tip(z.label, `${Math.round(z.radiusKm).toLocaleString()} km · ${z.desc}`),
        };
      });
      setPolys(polys).polygonsTransitionDuration(500);
      setRings([{ lat, lng, maxR: zones[0].radiusKm / 111, speed: 2, period: 1500, color: blastType.color }]);
      setHtml([{ lat, lng, color: blastType.color, kind: 'impact' }]);
      return;
    }

  }, [mode, flightMode, selectedPoint, blastType, passportCode, flightHours, countries, shrinkPolys, theme, dim, compareCodes, timelineCode, route, wonder, discoverCountry]);

  // ── DAY / NIGHT: swap globe to day/night shader with live terminator ─
  useEffect(() => {
    const g = globeRef.current;
    const clouds = cloudsRef.current;
    if (!g) return;

    let rafId = 0;
    const controls = g.controls();
    const prevAutoRotate = controls.autoRotate;

    const restore = () => {
      if (savedGlobeMatRef.current) g.globeMaterial(savedGlobeMatRef.current);
    };

    if (mode !== 'daynight') {
      restore();
      if (clouds) clouds.visible = true;
      return;
    }

    applyDayNightGlobe();
    if (clouds) clouds.visible = false;
    controls.autoRotate = false;

    // The subsolar point drifts ~0.004°/sec — imperceptible frame to frame — so
    // recompute it once a second rather than allocating a Date and recomputing
    // the sun's position ~60×/s. Only the globe's rotation needs per-frame updates.
    let subsolar = subsolarPoint(new Date());
    const sunTimer = globalThis.setInterval(() => { subsolar = subsolarPoint(new Date()); }, 1000);
    const frame = () => {
      const mat = dayNightMatRef.current;
      if (mat) updateDayNightUniforms(mat, subsolar, g.pointOfView());
      rafId = requestAnimationFrame(frame);
    };
    rafId = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(rafId);
      globalThis.clearInterval(sunTimer);
      controls.autoRotate = prevAutoRotate;
      restore();
      if (clouds) clouds.visible = true;
    };
  }, [mode, applyDayNightGlobe]);

  // ── DAY / NIGHT markers (sun + selected point) ───────────────
  useEffect(() => {
    const g = globeRef.current;
    if (!g || mode !== 'daynight') return;

    const tick = () => {
      const now = new Date();
      const sub = subsolarPoint(now);
      const markers: HtmlDatum[] = [
        { lat: sub.lat, lng: sub.lng, color: '#ffd54a', kind: 'impact', label: '☀ Sun overhead' },
      ];
      if (selectedPoint) {
        const day = isDaylight(selectedPoint.lat, selectedPoint.lng, now);
        markers.push({
          lat: selectedPoint.lat,
          lng: selectedPoint.lng,
          color: day ? '#ffd54a' : '#6c8cff',
          kind: 'reticle',
          label: day ? 'Daytime' : 'Night',
        });
      }
      g.htmlElementsData(markers).htmlElement((d: object) => makeMarker(d as HtmlDatum)).htmlAltitude(0.02);
    };

    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [mode, selectedPoint]);

  // ── WONDERS: fly the camera to the selected wonder ──────────
  useEffect(() => {
    if (mode !== 'wonders' || !wonder) return;
    globeRef.current?.pointOfView({ lat: wonder.lat, lng: wonder.lng, altitude: 1.4 }, 1400);
  }, [mode, wonder]);

  // ── DISCOVER: cinematic swoop to the surprise country ───────
  useEffect(() => {
    const g = globeRef.current;
    if (mode !== 'discover' || !discoverCountry || !g) return;
    // pause auto-rotate so the swoop lands cleanly, then let it resume
    pauseRotateThenResume();
    g.pointOfView({ lat: discoverCountry.lat, lng: discoverCountry.lng, altitude: 1.6 }, 1600);
  }, [mode, discoverCountry]);

  // ── DIG: drill through the planet — bore, break through, then idle ─
  useEffect(() => {
    const g = globeRef.current;
    if (!g) return;

    const clear = () => {
      if (digRaf.current) {
        cancelAnimationFrame(digRaf.current);
        digRaf.current = null;
      }
      if (digGroupRef.current) {
        g.scene().remove(digGroupRef.current);
        digGroupRef.current.traverse(o => {
          const mesh = o as THREE.Mesh;
          mesh.geometry?.dispose?.();
          (mesh.material as THREE.Material | undefined)?.dispose?.();
        });
        digGroupRef.current = null;
      }
    };

    if (mode !== 'dig' || !selectedPoint) {
      clear();
      return;
    }
    clear();

    const R = g.getGlobeRadius();
    const c = g.getCoords(selectedPoint.lat, selectedPoint.lng, 0) as { x: number; y: number; z: number };
    const start = new THREE.Vector3(c.x, c.y, c.z);
    const end = start.clone().multiplyScalar(-1); // antipode surface = opposite point
    const len = end.clone().sub(start).length(); // = planet diameter
    const axis = end.clone().sub(start).normalize();
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);

    const group = new THREE.Group();
    // x-ray materials: depthTest off so everything reads straight through the globe
    const mkMat = (color: string, opacity: number) =>
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
      });
    // beam tubes pivot at the entry point: unit-height geometry shifted so
    // scale.y stretches them toward the antipode as the drill advances
    const mkTube = (radius: number, color: string, opacity: number, order: number) => {
      const geo = new THREE.CylinderGeometry(radius, radius, 1, 20, 1, true);
      geo.translate(0, 0.5, 0);
      const mesh = new THREE.Mesh(geo, mkMat(color, opacity));
      mesh.position.copy(start);
      mesh.quaternion.copy(quat);
      mesh.scale.y = 0.001;
      mesh.renderOrder = order;
      return mesh;
    };
    const glowTube = mkTube(R * 0.05, CYAN, 0.14, 12);
    const coreTube = mkTube(R * 0.018, ACCENT, 0.85, 13);
    group.add(glowTube, coreTube);

    // white-hot drill head + soft halo lead the tip of the bore
    const head = new THREE.Mesh(new THREE.SphereGeometry(R * 0.035, 16, 16), mkMat('#ffffff', 0.95));
    const halo = new THREE.Mesh(new THREE.SphereGeometry(R * 0.06, 16, 16), mkMat(CYAN, 0.22));
    head.renderOrder = 14;
    halo.renderOrder = 14;
    head.position.copy(start);
    halo.position.copy(start);
    group.add(head, halo);

    // breakthrough burst: two rings expanding tangent to the surface at the exit
    const burstRings = [0, 1].map(i => {
      const mat = mkMat(i === 0 ? '#ffffff' : CYAN, 0);
      mat.side = THREE.DoubleSide;
      const mesh = new THREE.Mesh(new THREE.RingGeometry(0.78, 1, 48), mat);
      mesh.renderOrder = 15;
      mesh.position.copy(end);
      mesh.lookAt(end.clone().multiplyScalar(2));
      mesh.visible = false;
      return mesh;
    });
    group.add(...burstRings);

    g.scene().add(group);
    digGroupRef.current = group;

    const setBeam = (p: number) => {
      const y = Math.max(len * p, 0.001);
      glowTube.scale.y = y;
      coreTube.scale.y = y;
    };

    if (prefersReduced()) {
      setBeam(1);
      head.visible = false;
      halo.visible = false;
      return clear;
    }

    // swing the camera so the bore reads edge-on through the planet's disc —
    // looking straight down the tunnel you'd never see it cross the planet
    const pov = g.pointOfView();
    const pc = g.getCoords(pov.lat, pov.lng, 0) as { x: number; y: number; z: number };
    const camDir = new THREE.Vector3(pc.x, pc.y, pc.z).normalize();
    const along = camDir.dot(axis);
    if (Math.acos(THREE.MathUtils.clamp(Math.abs(along), 0, 1)) < THREE.MathUtils.degToRad(55)) {
      let side = camDir.clone().addScaledVector(axis, -along);
      if (side.lengthSq() < 1e-6) side = new THREE.Vector3().crossVectors(axis, new THREE.Vector3(0, 1, 0));
      if (side.lengthSq() < 1e-6) side = new THREE.Vector3().crossVectors(axis, new THREE.Vector3(1, 0, 0));
      side.normalize();
      const swing = THREE.MathUtils.degToRad(68);
      const target = axis
        .clone()
        .multiplyScalar(Math.sign(along || 1) * Math.cos(swing))
        .addScaledVector(side, Math.sin(swing));
      const geo = g.toGeoCoords({ x: target.x * R, y: target.y * R, z: target.z * R });
      g.pointOfView({ lat: geo.lat, lng: geo.lng, altitude: pov.altitude }, 1300);
    }

    const tmp = new THREE.Vector3();
    const t0 = performance.now();
    const tick = (now: number) => {
      const elapsed = now - t0;
      if (elapsed < DIG_MS) {
        // bore phase: beam grows toward the antipode, head flickers at the tip
        const p = digProgress(elapsed);
        setBeam(p);
        tmp.lerpVectors(start, end, p);
        head.position.copy(tmp);
        halo.position.copy(tmp);
        (head.material as THREE.MeshBasicMaterial).opacity = 0.8 + 0.2 * Math.sin(elapsed * 0.045);
      } else {
        setBeam(1);
        const b = (elapsed - DIG_MS) / DIG_BURST_MS;
        for (const [i, ring] of burstRings.entries()) {
          const rb = (b - i * 0.18) / (1 - i * 0.18);
          if (rb >= 0 && rb <= 1) {
            ring.visible = true;
            const ease = 1 - (1 - rb) ** 3;
            ring.scale.setScalar(R * (0.04 + 0.5 * ease));
            (ring.material as THREE.MeshBasicMaterial).opacity = 0.85 * (1 - rb);
          } else {
            ring.visible = false;
          }
        }
        // idle phase: a quiet pulse retraces the finished tunnel
        const t = ((elapsed - DIG_MS) % 2600) / 2600;
        tmp.lerpVectors(start, end, t);
        head.position.copy(tmp);
        halo.position.copy(tmp);
        (head.material as THREE.MeshBasicMaterial).opacity = 0.3 + 0.4 * Math.sin(t * Math.PI);
        (halo.material as THREE.MeshBasicMaterial).opacity = 0.08 + 0.14 * Math.sin(t * Math.PI);
      }
      digRaf.current = requestAnimationFrame(tick);
    };
    digRaf.current = requestAnimationFrame(tick);

    return clear;
  }, [mode, selectedPoint]);

  // ── SPACE: pull the camera back and reveal the Moon on ENTRY ──
  // Kept separate from the ISS-marker effect below so the 1.8s fly-in and the
  // control changes run once when Space is opened — not on every 5s ISS poll,
  // which used to yank the camera back to the default view and fight the user's
  // manual orbit every few seconds.
  useEffect(() => {
    const g = globeRef.current;
    const group = spaceGroupRef.current;
    if (!g) return;

    if (mode !== 'space') {
      if (group) group.visible = false;
      g.controls().maxDistance = 600;
      return;
    }

    if (group) group.visible = true;
    g.controls().maxDistance = 2000;
    g.controls().autoRotate = false;
    g.pointOfView({ lat: 12, lng: 0, altitude: 6.2 }, 1800);
    // clear any layer carried over from the previous mode
    g.pointsData([]).ringsData([]).arcsData([]).labelsData([]).polygonsData([]);

    return () => {
      g.controls().maxDistance = 600;
      g.controls().autoRotate = true;
    };
  }, [mode]);

  // ── SPACE: live ISS marker — updates on each poll WITHOUT moving the camera ──
  useEffect(() => {
    const g = globeRef.current;
    if (!g || mode !== 'space') return;
    const markers: HtmlDatum[] = [];
    if (iss) markers.push({ lat: iss.lat, lng: iss.lng, color: '#00f2fe', kind: 'impact', label: '🛰 ISS' });
    g.htmlElementsData(markers).htmlElement((d: object) => makeMarker(d as HtmlDatum)).htmlAltitude(0.06);
  }, [mode, iss]);

  // Keyboard operation of the globe. A <canvas> is inert to the keyboard, so the
  // click-driven modes (dig, blast, true size, climate, flight) had no non-mouse
  // path at all. Arrows orbit the camera; Enter selects whatever is centred.
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const g = globeRef.current;
    if (!g || isLanding) return;
    const pov = g.pointOfView();
    const step = e.shiftKey ? 15 : 5;

    const orbit = (dLat: number, dLng: number) => {
      e.preventDefault();
      pauseRotateThenResume();
      g.pointOfView(
        {
          lat: Math.max(-85, Math.min(85, (pov.lat ?? 0) + dLat)),
          lng: (((pov.lng ?? 0) + dLng + 540) % 360) - 180,
          altitude: pov.altitude,
        },
        260,
      );
    };

    switch (e.key) {
      case 'ArrowUp': return orbit(step, 0);
      case 'ArrowDown': return orbit(-step, 0);
      case 'ArrowLeft': return orbit(0, -step);
      case 'ArrowRight': return orbit(0, step);
      case 'Enter':
      case ' ': {
        e.preventDefault();
        // the point under the camera is the one at the centre of the disc
        const { lat, lng } = pov;
        if (typeof lat === 'number' && typeof lng === 'number') {
          if (mode === 'truesize') handleShrinkClick(lat, lng);
          else onPointClick(lat, lng);
        }
        return;
      }
      case '+':
      case '=': e.preventDefault(); return void g.pointOfView({ altitude: Math.max((pov.altitude ?? 2) * 0.75, HANDOFF_ALT) }, 260);
      case '-': e.preventDefault(); return void g.pointOfView({ altitude: Math.min((pov.altitude ?? 2) * 1.33, 4) }, 260);
      default:
    }
  };

  return (
    <div
      ref={containerRef}
      style={{ position: 'fixed', inset: 0, zIndex: 1 }}
      tabIndex={isLanding ? -1 : 0}
      role="application"
      aria-label="Interactive globe. Arrow keys to rotate, plus and minus to zoom, Enter to select the centred location."
      onKeyDown={onKeyDown}
    />
  );
});

export default Globe;
