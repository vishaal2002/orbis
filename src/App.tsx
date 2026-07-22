import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Analytics } from '@vercel/analytics/react';
import Globe, { type GlobeHandle } from './components/Globe';
import Landing from './components/Landing';
import ModeGallery from './components/ModeGallery';
import ModeSwitcher from './components/ModeSwitcher';
import InfoPanel from './components/InfoPanel';
import Header from './components/Header';
import StarField from './components/StarField';
import ZoomControls from './components/ZoomControls';
import Toast from './components/Toast';
import CommandPalette from './components/CommandPalette';
import ConnectionBanner from './components/ConnectionBanner';
import type { Mode, LatLng, BlastType, ShrinkState, City, Wonder, ISSPosition, FlightMode, CountryFact } from './types';
import { randomCountry } from './lib/discover';
import { readUrl, replaceUrl, pushOverlay, currentOverlay } from './lib/url';
import { useOnline, hasWebGL } from './lib/capabilities';

// MapLibre is heavy — only load it when the user actually zooms into the map
const MapView = lazy(() => import('./components/MapView'));
import { BLAST_TYPES, PASSPORT_DATA, detectPassportCountry, CITIES, fetchISS, reverseGeocode } from './data';
import type { PlaceInfo } from './data';
import { useTheme } from './theme';

const cityByName = (name: string): City => CITIES.find(c => c.name === name) ?? CITIES[0];

// Modes that only come alive after the user picks a spot on the globe.
const CLICK_MODES = new Set<Mode>(['dig', 'blast', 'truesize', 'climatetwin', 'flight']);

/** Reverse-geocode result: a place, genuinely nowhere (ocean), or unreachable. */
export type PlaceState =
  | { status: 'loading' }
  | { status: 'ok'; place: PlaceInfo | null }
  | { status: 'error' };

export default function App() {
  const { theme } = useTheme();
  const globeApi = useRef<GlobeHandle | null>(null);
  const online = useOnline();
  const [webglOk] = useState(hasWebGL);

  const initial = useRef(readUrl()).current;

  const [showLanding, setShowLanding] = useState(true);
  const [showGallery, setShowGallery] = useState(false);
  const [showPalette, setShowPalette] = useState(false);
  const [assetError, setAssetError] = useState(false);
  const [ready, setReady] = useState(false);
  const handleReady = useCallback(() => setReady(true), []);
  // Fallback so the hero never waits forever (e.g. offline geojson fetch)
  useEffect(() => {
    const id = globalThis.setTimeout(() => setReady(true), 1800);
    return () => globalThis.clearTimeout(id);
  }, []);

  const [mode, setMode] = useState<Mode>(initial.mode ?? 'dig');
  const [selectedPoint, setSelectedPoint] = useState<LatLng | null>(initial.point);
  const [place, setPlace] = useState<PlaceState>({ status: 'ok', place: null });
  const [placeNonce, setPlaceNonce] = useState(0);
  const retryPlace = useCallback(() => setPlaceNonce(n => n + 1), []);

  // Resolve the clicked coordinates to a real place. A failed lookup must stay
  // distinguishable from "there is nothing here" — otherwise a dead network
  // renders as a confident claim of open ocean.
  useEffect(() => {
    if (!selectedPoint) {
      setPlace({ status: 'ok', place: null });
      return;
    }
    const controller = new AbortController();
    let active = true;
    setPlace({ status: 'loading' });
    reverseGeocode(selectedPoint.lat, selectedPoint.lng, controller.signal).then(
      p => { if (active) setPlace({ status: 'ok', place: p }); },
      () => { if (active && !controller.signal.aborted) setPlace({ status: 'error' }); },
    );
    return () => {
      active = false;
      controller.abort();
    };
  }, [selectedPoint, placeNonce]);

  const [blastType, setBlastType] = useState<BlastType>(BLAST_TYPES[0]);
  const [passportCode, setPassportCode] = useState('US');
  const [flightHours, setFlightHours] = useState(6);
  const [flightMode, setFlightMode] = useState<FlightMode>('reach');
  const [shrink, setShrink] = useState<ShrinkState>({ source: null, target: null });
  const [shrinkStage, setShrinkStage] = useState<'source' | 'target'>('source');

  const [mapTarget, setMapTarget] = useState<LatLng | null>(null);
  const mapOpen = mapTarget !== null;

  const [compareCodes, setCompareCodes] = useState<[string, string]>(['IN', 'CN']);
  const [timelineCode, setTimelineCode] = useState('IN');
  const [route, setRoute] = useState<{ from: City; to: City }>({
    from: cityByName('Mumbai'),
    to: cityByName('Tokyo'),
  });
  const [wonder, setWonder] = useState<Wonder | null>(null);
  const [discoverCountry, setDiscoverCountry] = useState<CountryFact | null>(null);
  const [iss, setIss] = useState<ISSPosition | null>(null);
  const [issError, setIssError] = useState(false);

  const handleDiscover = useCallback(() => {
    setDiscoverCountry(prev => randomCountry(prev?.code));
  }, []);

  const handleCompareChange = useCallback((slot: 0 | 1, code: string) => {
    setCompareCodes(prev => (slot === 0 ? [code, prev[1]] : [prev[0], code]));
  }, []);
  const handleRouteChange = useCallback((slot: 'from' | 'to', name: string) => {
    setRoute(prev => ({ ...prev, [slot]: cityByName(name) }));
  }, []);

  // ── URL state ─────────────────────────────────────────────────
  // Mode + point live in the query string, so a view can be shared, bookmarked
  // and survives a refresh. Replaced (not pushed) to keep Back meaningful.
  useEffect(() => {
    if (showLanding) return;
    replaceUrl({ mode, point: selectedPoint });
  }, [mode, selectedPoint, showLanding]);

  // Overlays get a real history entry so Back (incl. Android's) closes them
  // instead of leaving the site.
  useEffect(() => {
    const onPop = () => {
      const overlay = currentOverlay();
      if (overlay !== 'map') setMapTarget(null);
      if (overlay !== 'gallery') setShowGallery(false);
    };
    globalThis.addEventListener('popstate', onPop);
    return () => globalThis.removeEventListener('popstate', onPop);
  }, []);

  const closeOverlay = useCallback(() => {
    if (currentOverlay()) globalThis.history.back();
    else {
      setMapTarget(null);
      setShowGallery(false);
    }
  }, []);

  // Live ISS position while in Space mode
  useEffect(() => {
    if (mode !== 'space') return;
    const controller = new AbortController();
    let active = true;
    const load = () =>
      fetchISS(controller.signal).then(
        p => { if (active) { setIss(p); setIssError(false); } },
        () => { if (active && !controller.signal.aborted) setIssError(true); },
      );
    load();
    const id = globalThis.setInterval(load, 5000);
    return () => {
      active = false;
      controller.abort();
      globalThis.clearInterval(id);
    };
  }, [mode]);

  const [locating, setLocating] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    globalThis.setTimeout(() => setToast(t => (t === msg ? null : t)), 2600);
  }, []);

  const handleAssetError = useCallback(() => setAssetError(true), []);

  // Auto-detect the user's passport once (manual override always available)
  useEffect(() => {
    let cancelled = false;
    detectPassportCountry().then(code => {
      if (!cancelled && code && PASSPORT_DATA[code]) setPassportCode(code);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handlePointClick = useCallback((lat: number, lng: number) => {
    setSelectedPoint({ lat, lng });
  }, []);

  const handleLocate = useCallback(() => {
    if (!navigator.geolocation) {
      showToast('Geolocation isn’t available in this browser');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      pos => {
        const { latitude, longitude } = pos.coords;
        globeApi.current?.flyTo(latitude, longitude);
        setSelectedPoint({ lat: latitude, lng: longitude });
        setLocating(false);
        showToast('📍 Flying to your location');
      },
      () => {
        setLocating(false);
        showToast('Location permission denied — you can still search for a place');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  }, [showToast]);

  const handleEnterMap = useCallback((lat: number, lng: number) => {
    pushOverlay('map');
    setMapTarget({ lat, lng });
  }, []);

  const handleModeChange = useCallback((m: Mode) => {
    setMode(m);
    setSelectedPoint(null);
    setShrink({ source: null, target: null });
    setShrinkStage('source');
    setDiscoverCountry(null);
  }, []);

  // Dismiss the landing; first-time visitors get the mode gallery once — unless
  // they arrived on a shared link, which already says what they came to see.
  const enterApp = useCallback(() => {
    setShowLanding(false);
    const arrivedWithIntent = initial.mode !== null || initial.point !== null;
    if (!arrivedWithIntent && !localStorage.getItem('orbis-gallery-seen')) {
      localStorage.setItem('orbis-gallery-seen', '1');
      globalThis.setTimeout(() => {
        pushOverlay('gallery');
        setShowGallery(true);
      }, 750);
    }
  }, [initial.mode, initial.point]);

  const openGallery = useCallback(() => {
    pushOverlay('gallery');
    setShowGallery(true);
  }, []);

  const handleGallerySelect = (m: Mode) => {
    handleModeChange(m);
    closeOverlay();
  };

  const resetShrink = () => {
    setShrink({ source: null, target: null });
    setShrinkStage('source');
  };

  // ⌘K / Ctrl+K opens search — the keyboard path into every click-driven mode.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (!showLanding) setShowPalette(p => !p);
      }
    };
    globalThis.addEventListener('keydown', onKey);
    return () => globalThis.removeEventListener('keydown', onKey);
  }, [showLanding]);

  const handlePaletteMode = useCallback((m: Mode) => handleModeChange(m), [handleModeChange]);
  const handlePalettePlace = useCallback((city: City) => {
    globeApi.current?.flyTo(city.lat, city.lng);
    setSelectedPoint({ lat: city.lat, lng: city.lng });
  }, []);

  if (!webglOk) {
    return (
      <div className="fatal" role="alert">
        <div className="fatal-inner">
          <p className="fatal-mark" aria-hidden="true">◍</p>
          <h1 className="fatal-title">Your browser can’t render the globe</h1>
          <p className="fatal-body">
            Orbis draws Earth with WebGL, which this browser has disabled or doesn’t support.
            Enabling hardware acceleration, or switching to a recent version of Chrome, Safari,
            Firefox or Edge, will bring the planet back.
          </p>
        </div>
      </div>
    );
  }

  const chromeVisible = !showLanding && !mapOpen;
  // The gallery and command palette are true modal dialogs rendered as siblings
  // of the scene. When one is open the scene behind it is made `inert` (below) so
  // keyboard/AT focus can't escape into the globe or chrome. The landing is a
  // separate full-screen overlay and stays interactive (clicking the globe
  // dismisses it), so it is deliberately excluded here.
  const overlayOpen = showGallery || showPalette;
  let needsClick = CLICK_MODES.has(mode);
  if (needsClick) {
    if (mode === 'truesize') needsClick = !shrink.source;
    else if (mode === 'flight') needsClick = flightMode === 'reach' && !selectedPoint;
    else needsClick = !selectedPoint;
  }
  const showClickHint = chromeVisible && needsClick;

  return (
    <div style={{ width: '100vw', height: '100vh', overflow: 'hidden', background: 'var(--bg-grad)' }}>
      {/* When a modal overlay is open, the scene behind it is inert — out of the
          tab order and the accessibility tree — so focus stays trapped in the dialog. */}
      <div className="scene-layer" inert={overlayOpen || undefined}>
        {theme === 'dark' ? <StarField /> : <div className="sky" />}
        <div className="aurora" aria-hidden="true" />

        <Globe
          ref={globeApi}
          mode={mode}
          onPointClick={handlePointClick}
          selectedPoint={selectedPoint}
          blastType={blastType}
          isLanding={showLanding}
          passportCode={passportCode}
          flightHours={flightHours}
          shrink={shrink}
          shrinkStage={shrinkStage}
          onShrinkUpdate={setShrink}
          onEnterMap={handleEnterMap}
          mapOpen={mapOpen}
          flightMode={flightMode}
          compareCodes={compareCodes}
          timelineCode={timelineCode}
          route={route}
          wonder={wonder}
          discoverCountry={discoverCountry}
          iss={iss}
          onInteract={enterApp}
          onDoubleClick={handleLocate}
          onReady={handleReady}
          onToast={showToast}
          onAssetError={handleAssetError}
        />

        <div className="vignette" />

        <AnimatePresence>
          {chromeVisible && (
            <motion.div
              className="chrome-layer"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
            >
              <Header />
              <InfoPanel
                mode={mode}
                point={selectedPoint}
                place={place}
                onRetryPlace={retryPlace}
                blastType={blastType}
                onBlastTypeChange={setBlastType}
                blastTypes={BLAST_TYPES}
                passportCode={passportCode}
                onPassportChange={setPassportCode}
                flightHours={flightHours}
                onFlightHoursChange={setFlightHours}
                flightMode={flightMode}
                onFlightModeChange={setFlightMode}
                shrink={shrink}
                shrinkStage={shrinkStage}
                onAdvanceShrink={() => setShrinkStage('target')}
                onResetShrink={resetShrink}
                compareCodes={compareCodes}
                onCompareChange={handleCompareChange}
                timelineCode={timelineCode}
                onTimelineChange={setTimelineCode}
                route={route}
                onRouteChange={handleRouteChange}
                wonder={wonder}
                onWonderSelect={setWonder}
                discoverCountry={discoverCountry}
                onDiscover={handleDiscover}
                iss={iss}
                issError={issError}
              />
              <ZoomControls globe={globeApi} onLocate={handleLocate} locating={locating} />
              <ModeSwitcher
                mode={mode}
                onChange={handleModeChange}
                onOpenGallery={openGallery}
                onOpenSearch={() => setShowPalette(true)}
              />
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {showClickHint && (
            <motion.div
              key="clickhint"
              className="click-hint"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.4 }}
              role="status"
              aria-live="polite"
              aria-label="Choose anywhere on the globe to begin"
            >
              <span className="click-hint-dot" />
              <span className="click-hint-ring" />
              <span className="click-hint-ring" />
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <AnimatePresence>
        {showLanding && <Landing ready={ready} onStart={enterApp} />}
      </AnimatePresence>

      <AnimatePresence>
        {mapOpen && mapTarget && (
          <Suspense fallback={<div className="map-view" style={{ background: 'var(--bg)' }} />}>
            <MapView center={mapTarget} theme={theme} onExit={closeOverlay} />
          </Suspense>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showGallery && !mapOpen && (
          <ModeGallery mode={mode} onSelect={handleGallerySelect} onClose={closeOverlay} />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showPalette && (
          <CommandPalette
            onSelectMode={handlePaletteMode}
            onSelectPlace={handlePalettePlace}
            onClose={() => setShowPalette(false)}
          />
        )}
      </AnimatePresence>

      <ConnectionBanner online={online} assetError={assetError} />
      <Toast message={toast} />
      <Analytics />
    </div>
  );
}
