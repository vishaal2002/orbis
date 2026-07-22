import { useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence, useDragControls, useMotionValue, animate, type PanInfo } from 'framer-motion';
import { Sparkles, RotateCw } from 'lucide-react';
import type { PlaceState } from '../App';
import { useAsync } from '../lib/useAsync';
import { useMediaQuery } from '../lib/useMediaQuery';
import type { Mode, LatLng, BlastType, ShrinkState, City, Wonder, ISSPosition, WeatherInfo, FlightMode, CountryFact } from '../types';
import { generateSurprise } from '../lib/discover';
import {
  getLocationLabel,
  getAntipode,
  getNearestCity,
  getPopulationInRadius,
  getCitiesInRadius,
  getClimateTwins,
  koppenLabel,
  climateSimilarity,
  getBlastZones,
  subsolarPoint,
  solarElevation,
  isDaylight,
  hiroshimaEquivalent,
  mercatorAreaFactor,
  getScaleComparisons,
  EARTH_LAND_AREA,
  PASSPORT_LIST,
  PASSPORT_DATA,
  summarizeVisa,
  passportRank,
  VISA_DATA_META,
  COUNTRY_FACT_LIST,
  getCountryFact,
  getFlightInfo,
  NATURAL_WONDERS,
  CITIES,
  fetchWeather,
  estimateUtcOffset,
  fetchCountryTimeline,
  TIMELINE_INDICATORS,
  type TimelineIndicator,
  countryDensity,
  DENSITY_BINS,
  COUNTRY_FACTS,
  densityColor,
  haversine,
  reverseGeocode,
  type PlaceInfo,
} from '../data';
import {
  digProgress,
  radialDepthKm,
  layerFill,
  prefersReducedMotion,
  EARTH_LAYERS,
  EARTH_DIAMETER_KM,
  type EarthLayer,
} from '../lib/dig';

interface InfoPanelProps {
  mode: Mode;
  point: LatLng | null;
  place: PlaceState;
  onRetryPlace: () => void;
  blastType: BlastType;
  onBlastTypeChange: (b: BlastType) => void;
  blastTypes: BlastType[];
  passportCode: string;
  onPassportChange: (code: string) => void;
  flightHours: number;
  onFlightHoursChange: (h: number) => void;
  flightMode: FlightMode;
  onFlightModeChange: (m: FlightMode) => void;
  shrink: ShrinkState;
  shrinkStage: 'source' | 'target';
  onAdvanceShrink: () => void;
  onResetShrink: () => void;
  compareCodes: [string, string];
  onCompareChange: (slot: 0 | 1, code: string) => void;
  timelineCode: string;
  onTimelineChange: (code: string) => void;
  route: { from: City; to: City };
  onRouteChange: (slot: 'from' | 'to', name: string) => void;
  wonder: Wonder | null;
  onWonderSelect: (w: Wonder) => void;
  discoverCountry: CountryFact | null;
  onDiscover: () => void;
  iss: ISSPosition | null;
  issError: boolean;
}

const CRUISE_KMH = 900;

function fmt(n: number): string {
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(0) + 'K';
  return Math.round(n).toString();
}

/** Re-render every `ms` to keep clocks live. */
function useNow(ms: number): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

type Snap = 'peek' | 'half' | 'full';
const PEEK_PX = 188;
const SPRING = { type: 'spring' as const, stiffness: 420, damping: 42 };

export default function InfoPanel(props: Readonly<InfoPanelProps>) {
  const { mode, point } = props;
  // On phones the panel becomes a draggable bottom sheet with peek/half/full
  // snap points, so the globe stays the hero and tappable. Drag the handle (or
  // tap it) to pull up for detail; drag down to clear more of the globe. Its
  // height is fixed at the fully-expanded size and we translate it down to
  // collapse, so visible height = sheetH − y.
  const isPhone = useMediaQuery('(max-width: 768px)');

  const [vh, setVh] = useState(() => (typeof window !== 'undefined' ? window.innerHeight : 800));
  useEffect(() => {
    const onResize = () => setVh(window.innerHeight);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const sheetH = Math.min(vh * 0.82, vh - 140);
  const halfVisible = Math.min(sheetH, vh * 0.52);
  const offsetFor = (s: Snap) => {
    if (s === 'full') return 0;
    return Math.max(0, sheetH - (s === 'half' ? halfVisible : PEEK_PX));
  };

  const [snap, setSnap] = useState<Snap>('peek');
  const y = useMotionValue(sheetH); // start fully tucked away; settle to peek on mount
  const dragControls = useDragControls();

  // A new selection or a mode switch reveals a compact peek (globe stays hero).
  // Adjusting state during render (the React-recommended pattern) instead of in
  // an effect avoids a frame where the sheet sits at the previous snap.
  const selectionKey = `${mode}:${point?.lat ?? ''},${point?.lng ?? ''}`;
  const [lastSelection, setLastSelection] = useState(selectionKey);
  if (selectionKey !== lastSelection) {
    setLastSelection(selectionKey);
    setSnap('peek');
  }

  // Settle the sheet to the active snap whenever the snap or geometry changes.
  useEffect(() => {
    if (!isPhone) return;
    const controls = animate(y, offsetFor(snap), SPRING);
    return () => controls.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap, isPhone, sheetH, halfVisible]);

  const cycleSnap = () => setSnap(s => (s === 'peek' ? 'half' : s === 'half' ? 'full' : 'peek'));

  const handleDragEnd = (_e: unknown, info: PanInfo) => {
    const projected = y.get() + info.velocity.y * 0.18;
    let best: Snap = 'peek';
    let bestDist = Infinity;
    for (const s of ['full', 'half', 'peek'] as const) {
      const dist = Math.abs(offsetFor(s) - projected);
      if (dist < bestDist) {
        bestDist = dist;
        best = s;
      }
    }
    if (best === snap) animate(y, offsetFor(best), SPRING);
    else setSnap(best);
  };

  const className = `info-panel glass${isPhone ? ` sheet ${snap}` : ''}`;

  const entrance = isPhone
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.3 } }
    : {
        initial: { opacity: 0, x: 48, filter: 'blur(6px)' },
        animate: { opacity: 1, x: 0, filter: 'blur(0px)' },
        exit: { opacity: 0, x: 32, filter: 'blur(4px)' },
        transition: { delay: 0.2, duration: 0.55, ease: [0.16, 1, 0.3, 1] as const },
      };

  return (
    <motion.aside
      className={className}
      style={isPhone ? { y, height: sheetH } : undefined}
      drag={isPhone ? 'y' : false}
      dragListener={false}
      dragControls={dragControls}
      dragConstraints={{ top: 0, bottom: offsetFor('peek') }}
      dragElastic={0.06}
      dragMomentum={false}
      onDragEnd={isPhone ? handleDragEnd : undefined}
      {...entrance}
    >
      <button
        className="panel-handle"
        type="button"
        onPointerDown={e => isPhone && dragControls.start(e)}
        onClick={() => isPhone && cycleSnap()}
        aria-label={snap === 'full' ? 'Collapse details' : 'Expand details'}
        aria-expanded={snap !== 'peek'}
        tabIndex={isPhone ? 0 : -1}
      >
        <span className="panel-handle-bar" />
      </button>
      {point && <LocationHeader point={point} place={props.place} onRetry={props.onRetryPlace} />}
      {/* Swap-animate only when the MODE changes. Keying on the per-mode selector
          state (passport, compared countries, timeline metric, route, wonder)
          remounted the entire body on every dropdown/segment change — which stole
          focus from the control the user had just operated and reset in-body state
          (e.g. the Timeline metric tab). Those changes now re-render in place. */}
      <AnimatePresence mode="wait">
        <motion.div
          key={mode}
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
        >
          <PanelBody {...props} />
        </motion.div>
      </AnimatePresence>
    </motion.aside>
  );
}

function PanelBody(props: Readonly<InfoPanelProps>) {
  switch (props.mode) {
    case 'discover':
      return <DiscoverBody country={props.discoverCountry} onDiscover={props.onDiscover} />;
    case 'dig':
      return <DigBody point={props.point} />;
    case 'blast':
      return (
        <BlastBody
          point={props.point}
          blastType={props.blastType}
          blastTypes={props.blastTypes}
          onBlastTypeChange={props.onBlastTypeChange}
        />
      );
    case 'truesize':
      return (
        <TrueSizeBody
          shrink={props.shrink}
          stage={props.shrinkStage}
          onAdvance={props.onAdvanceShrink}
          onReset={props.onResetShrink}
        />
      );
    case 'daynight':
      return <DayNightBody point={props.point} />;
    case 'visa':
      return <VisaBody passportCode={props.passportCode} onPassportChange={props.onPassportChange} />;
    case 'flight':
      return (
        <FlightBody
          flightMode={props.flightMode}
          onFlightModeChange={props.onFlightModeChange}
          point={props.point}
          flightHours={props.flightHours}
          onFlightHoursChange={props.onFlightHoursChange}
          route={props.route}
          onRouteChange={props.onRouteChange}
        />
      );
    case 'climatetwin':
      return <ClimateTwinBody point={props.point} />;
    case 'compare':
      return <CompareBody codes={props.compareCodes} onChange={props.onCompareChange} />;
    case 'timeline':
      return (
        <TimelineBody
          timelineCode={props.timelineCode}
          onTimelineChange={props.onTimelineChange}
        />
      );
    case 'population':
      return <PopulationBody />;
    case 'wonders':
      return <WondersBody wonder={props.wonder} onSelect={props.onWonderSelect} />;
    case 'space':
      return <SpaceBody iss={props.iss} issError={props.issError} />;
  }
}

// ── Shared bits ───────────────────────────────────────────────
function LocationHeader({
  point,
  place,
  onRetry,
}: Readonly<{ point: LatLng; place: PlaceState; onRetry: () => void }>) {
  const now = useNow(1000);
  const city = getNearestCity(point.lat, point.lng);
  const weather = useAsync<WeatherInfo | null>(
    signal => fetchWeather(point.lat, point.lng, signal),
    [point.lat, point.lng],
  );

  const coords = getLocationLabel(point.lat, point.lng);
  // Prefer the precise reverse-geocoded place; fall back to coordinates (never
  // to a far "nearest city", which is what mislabeled NE India). If the lookup
  // failed we say so rather than pretending the coordinates are the whole story.
  let placeLabel = coords;
  if (place.status === 'ok' && place.place) placeLabel = place.place.label;

  const offset = city?.utcOffset ?? estimateUtcOffset(point.lng);
  const localTime = city
    ? now.toLocaleTimeString('en-US', { timeZone: city.timezone, hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : new Date(now.getTime() + now.getTimezoneOffset() * 60000 + offset * 3600000).toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      });
  const day = isDaylight(point.lat, point.lng, now);

  return (
    <div className="location-chip">
      <div style={{ flex: 1, minWidth: 0 }}>
        {/* Announce the new location when the selection changes */}
        <p className="panel-title" style={{ fontSize: 15 }} aria-live="polite">
          {place.status === 'loading' ? <Skeleton w="70%" h={16} /> : placeLabel}
        </p>
        {/* A failed name lookup must not masquerade as certainty: keep the raw
            coordinates as a fallback label, but say the name didn't load and
            offer a retry (the retry the parent already wires up but was unused). */}
        {place.status === 'error' && (
          <button type="button" className="inline-retry" onClick={onRetry} style={{ marginTop: 4 }}>
            Couldn’t load place name · Retry
          </button>
        )}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 12px', marginTop: 6 }}>
          <span className="stat-value" style={{ fontSize: 13 }}>{localTime}</span>
          <span className="stat-label" style={{ fontSize: 13 }}>
            {day ? '☀ Day' : '🌙 Night'}
          </span>
          {weather.status === 'loading' && <Skeleton w={104} h={13} />}
          {weather.status === 'ok' && weather.data && (
            <span className="stat-label" style={{ fontSize: 13 }}>
              {weather.data.emoji} {Math.round(weather.data.tempC)}°C · {weather.data.label}
            </span>
          )}
          {weather.status === 'error' && (
            <button type="button" className="inline-retry" onClick={weather.retry}>
              Weather unavailable · retry
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Title({ children, sub }: Readonly<{ children: React.ReactNode; sub?: string }>) {
  return (
    <div style={{ marginBottom: '14px' }}>
      <p className="panel-title">{children}</p>
      {sub && <p className="panel-sub" style={{ marginTop: '2px' }}>{sub}</p>}
    </div>
  );
}

function Row({ label, value }: Readonly<{ label: string; value: React.ReactNode }>) {
  return (
    <div className="stat-row">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
    </div>
  );
}

function Placeholder({ text }: Readonly<{ text: string }>) {
  return (
    <p
      style={{
        fontSize: '13px',
        color: 'var(--muted)',
        textAlign: 'center',
        padding: '28px 8px',
        lineHeight: 1.6,
      }}
    >
      {text}
    </p>
  );
}

/** "Click" is wrong on the device most people will hold this in. */
const pickVerb = (): string =>
  globalThis.matchMedia?.('(hover: none)').matches ? 'Tap' : 'Click';

/** A block sized like the content it stands in for, so nothing jumps on arrival. */
function Skeleton({ w = '100%', h = 13, mt = 0 }: Readonly<{ w?: string | number; h?: number; mt?: number }>) {
  return <span className="skeleton" style={{ width: w, height: h, marginTop: mt }} aria-hidden="true" />;
}

/** Failure is a state, not a shrug. Say what broke and offer a way out. */
function ErrorNote({ text, onRetry }: Readonly<{ text: string; onRetry?: () => void }>) {
  return (
    <div className="err-note" role="status">
      <p>{text}</p>
      {onRetry && (
        <button type="button" className="err-retry" onClick={onRetry}>
          <RotateCw size={12} strokeWidth={2.4} aria-hidden="true" /> Try again
        </button>
      )}
    </div>
  );
}


// ── Discover ──────────────────────────────────────────────────
function DiscoverBody({ country, onDiscover }: Readonly<{ country: CountryFact | null; onDiscover: () => void }>) {
  // Recompute the surprise only when the country changes — stable across
  // the panel's other re-renders (clocks, drags, resize).
  const surprise = useMemo(() => (country ? generateSurprise(country) : null), [country]);

  return (
    <>
      <Title sub="Tap for a random country and a surprising fact">Discover</Title>

      <AnimatePresence mode="wait">
        {country && surprise ? (
          <motion.div
            key={country.code}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
              <motion.span
                initial={{ scale: 0.4, rotate: -12 }}
                animate={{ scale: 1, rotate: 0 }}
                transition={{ type: 'spring', stiffness: 380, damping: 18 }}
                style={{ fontSize: 30, lineHeight: 1 }}
              >
                {country.flag}
              </motion.span>
              <div style={{ minWidth: 0 }}>
                <p style={{ fontSize: 17, fontWeight: 650, color: 'var(--text-strong)', letterSpacing: '-0.02em' }}>
                  {country.name}
                </p>
                <p className="panel-sub" style={{ marginTop: 0 }}>{country.capital}</p>
              </div>
            </div>

            <div className="discover-card" style={{ ['--sx' as string]: surprise.accent }}>
              <div style={{ display: 'flex', gap: 10 }}>
                <span style={{ fontSize: 22, lineHeight: 1.1 }}>{surprise.emoji}</span>
                <p style={{ fontSize: 14.5, fontWeight: 600, color: 'var(--text-strong)', lineHeight: 1.4, letterSpacing: '-0.01em' }}>
                  {surprise.headline}
                </p>
              </div>
              <p style={{ fontSize: 12.5, color: 'var(--muted)', lineHeight: 1.55, marginTop: 8 }}>{surprise.detail}</p>
              <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
                {surprise.stats.map((s, i) => (
                  <motion.div
                    key={s.label}
                    className="discover-stat"
                    initial={{ opacity: 0, x: -6 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ duration: 0.3, delay: 0.15 + i * 0.07, ease: [0.16, 1, 0.3, 1] }}
                  >
                    <span className="stat-label">{s.label}</span>
                    <span className="stat-value">{s.value}</span>
                  </motion.div>
                ))}
              </div>
            </div>

            <button onClick={onDiscover} className="btn-gradient discover-btn" style={{ width: '100%', marginTop: 14 }}>
              <Sparkles size={15} strokeWidth={2.2} /> Surprise me again
            </button>
            <Source>Population, area, GDP &amp; connectivity: 2023–24 estimates (World Bank, UN)</Source>
          </motion.div>
        ) : (
          <motion.div
            key="empty"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            style={{ textAlign: 'center', padding: '10px 4px 4px' }}
          >
            <motion.div
              className="discover-orb"
              animate={{ scale: [1, 1.06, 1] }}
              transition={{ duration: 2.4, repeat: Infinity, ease: 'easeInOut' }}
              aria-hidden="true"
            >
              <Sparkles size={26} strokeWidth={1.8} />
            </motion.div>
            <p style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.6, margin: '14px 0 16px' }}>
              Not sure where to start? Let the globe pick for you — every tap flies you somewhere new with a fact you won't expect.
            </p>
            <button onClick={onDiscover} className="btn-gradient discover-btn" style={{ width: '100%' }}>
              <Sparkles size={16} strokeWidth={2.2} /> Surprise me
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

// ── Existing 5 modes ──────────────────────────────────────────
function DigBody({ point }: Readonly<{ point: LatLng | null }>) {
  if (!point) {
    return (
      <>
        <Title sub="Tunnel straight through the planet">Dig</Title>
        <Placeholder text={`${pickVerb()} anywhere on the globe, or press ⌘K to search for a place`} />
      </>
    );
  }
  // Keyed per selection so each dig replays the journey from the surface down.
  return <DigJourney key={`${point.lat},${point.lng}`} point={point} />;
}

function DigJourney({ point }: Readonly<{ point: LatLng }>) {
  const antipode = getAntipode(point.lat, point.lng);

  // Depth gauge shares DIG_MS + easing with the globe's beam animation, so
  // the counter and the drill stay in lockstep without lifting state.
  const [progress, setProgress] = useState(() => (prefersReducedMotion() ? 1 : 0));
  useEffect(() => {
    if (prefersReducedMotion()) return;
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const p = digProgress(now - t0);
      setProgress(p);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Name the exit for real (ocean → null), instead of a possibly-distant city.
  // `null` means the service answered "nothing here"; an error means we never
  // reached it — reporting the latter as "Open ocean" was a confident lie.
  const exit = useAsync<PlaceInfo | null>(
    signal => reverseGeocode(antipode.lat, antipode.lng, signal),
    [antipode.lat, antipode.lng],
  );

  const done = progress >= 1;
  const travelled = progress * EARTH_DIAMETER_KM;
  const depth = radialDepthKm(travelled);
  const layer = EARTH_LAYERS.find(l => depth < l.toKm) ?? EARTH_LAYERS[EARTH_LAYERS.length - 1];

  const nearest = getNearestCity(antipode.lat, antipode.lng, Number.POSITIVE_INFINITY);
  const nearestKm = nearest ? haversine(antipode.lat, antipode.lng, nearest.lat, nearest.lng) : null;

  return (
    <>
      <Title sub="Tunnel straight through the planet">Dig</Title>

      <div style={{ marginBottom: 14 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
          <span
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 26,
              fontWeight: 600,
              color: 'var(--text-strong)',
              fontVariantNumeric: 'tabular-nums',
              letterSpacing: '-0.02em',
            }}
          >
            {Math.round(travelled).toLocaleString('en-US')}
          </span>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>
            / {EARTH_DIAMETER_KM.toLocaleString('en-US')} km
          </span>
        </div>
        <p style={{ fontSize: 12, marginTop: 2, color: done ? 'var(--accent)' : 'var(--muted)' }}>
          {done
            ? 'Breakthrough — you surfaced on the far side'
            : `Boring through the ${layer.name.toLowerCase()} · ${Math.round(depth).toLocaleString('en-US')} km deep`}
        </p>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 14 }}>
        {EARTH_LAYERS.map(l => (
          <LayerRow key={l.name} layer={l} travelledKm={travelled} />
        ))}
      </div>

      {done && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
        >
          {exit.status === 'loading' && (
            <div className="stat-row">
              <span className="stat-label">Comes out at</span>
              <Skeleton w={120} h={13} />
            </div>
          )}
          {exit.status === 'ok' && (
            <>
              <Row label="Comes out at" value={exit.data?.label ?? 'Open ocean'} />
              {!exit.data && <Row label="Coordinates" value={getLocationLabel(antipode.lat, antipode.lng)} />}
            </>
          )}
          {exit.status === 'error' && (
            <ErrorNote
              text="Couldn’t look up what’s on the far side — you’re offline or the place service is down."
              onRetry={exit.retry}
            />
          )}
          {nearest && nearestKm !== null && (
            <Row
              label="Nearest city"
              value={`${nearest.name} · ${Math.round(nearestKm).toLocaleString('en-US')} km`}
            />
          )}
          <Row label="Free-fall time" value="≈ 38 min" />
          <p
            style={{
              fontSize: 12,
              lineHeight: 1.6,
              color: 'var(--muted)',
              marginTop: 12,
              padding: '10px 12px',
              borderRadius: 10,
              background: 'var(--surface-input)',
            }}
          >
            Jump in and gravity does the rest: you'd pass the core at ~29,000 km/h and surface on
            the far side about 38 minutes later — assuming a frictionless tunnel and a heat shield
            rated for 5,400°C, roughly the surface of the Sun.
          </p>
        </motion.div>
      )}
    </>
  );
}

function LayerRow({ layer, travelledKm }: Readonly<{ layer: EarthLayer; travelledKm: number }>) {
  const fill = layerFill(layer, travelledKm);
  const state = fill >= 1 ? 'done' : fill > 0 ? 'active' : 'pending';
  return (
    <div style={{ opacity: state === 'pending' ? 0.45 : 1, transition: 'opacity 0.3s' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span
          style={{
            width: 8,
            height: 8,
            borderRadius: 999,
            background: layer.color,
            boxShadow: state === 'active' ? `0 0 8px ${layer.color}` : 'none',
            flexShrink: 0,
          }}
        />
        <span
          style={{
            fontSize: 13,
            color: state === 'pending' ? 'var(--muted)' : 'var(--text-strong)',
            fontWeight: state === 'active' ? 600 : 400,
          }}
        >
          {layer.name}
        </span>
        <span
          style={{
            marginLeft: 'auto',
            fontFamily: 'var(--font-mono)',
            fontSize: 11,
            color: 'var(--muted)',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {layer.fromKm.toLocaleString('en-US')}–{layer.toKm.toLocaleString('en-US')} km
        </span>
      </div>
      <div
        style={{
          height: 3,
          borderRadius: 999,
          background: 'var(--surface-input)',
          overflow: 'hidden',
          margin: '5px 0 3px 16px',
        }}
      >
        <div style={{ height: '100%', width: `${fill * 100}%`, borderRadius: 999, background: layer.color }} />
      </div>
      <p style={{ fontSize: 11, color: 'var(--muted)', margin: '0 0 0 16px', lineHeight: 1.5 }}>{layer.blurb}</p>
    </div>
  );
}

function BlastBody({
  point,
  blastType,
  blastTypes,
  onBlastTypeChange,
}: Readonly<{
  point: LatLng | null;
  blastType: BlastType;
  blastTypes: BlastType[];
  onBlastTypeChange: (b: BlastType) => void;
}>) {
  const start = point ? getNearestCity(point.lat, point.lng) : null;
  const pop = point ? getPopulationInRadius(point.lat, point.lng, blastType.radius) : 0;
  const zones = getBlastZones(blastType);
  return (
    <>
      <Title sub="Pick an impactor, then strike the globe">Impact Simulator</Title>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '14px' }}>
        {blastTypes.map(bt => {
          const active = bt.id === blastType.id;
          return (
            <button
              key={bt.id}
              type="button"
              aria-pressed={active}
              onClick={() => onBlastTypeChange(bt)}
              style={{
                padding: '8px 12px',
                borderRadius: '10px',
                border: active ? `1px solid ${bt.color}` : '1px solid transparent',
                background: active ? `${bt.color}22` : 'var(--surface-input)',
                color: active ? 'var(--text-strong)' : 'var(--muted)',
                fontFamily: 'var(--font-display)',
                fontSize: '13px',
                textAlign: 'left',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              <span>{bt.emoji}</span>
              <span>{bt.label}</span>
              <span style={{ marginLeft: 'auto', fontSize: '11px', opacity: 0.7, fontFamily: 'var(--font-mono)' }}>
                {formatEnergy(bt.megatons)}
              </span>
            </button>
          );
        })}
      </div>
      {point ? (
        <>
          <Row label="Impact at" value={start?.name ?? getLocationLabel(point.lat, point.lng)} />
          <Row label="Energy" value={<span style={{ color: blastType.color }}>{formatEnergy(blastType.megatons)} TNT</span>} />
          <Row label="vs Hiroshima" value={`${fmt(hiroshimaEquivalent(blastType.megatons))}×`} />
          <Row label="Crater" value={`${blastType.crater} km wide`} />
          <Row label="Population hit" value={pop > 0 ? fmt(pop) : 'Unpopulated'} />
          <p className="t-label" style={{ marginTop: '12px', marginBottom: '4px' }}>Damage zones</p>
          {[...zones].reverse().map(z => (
            <div className="stat-row" key={z.id}>
              <span className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: z.color, flexShrink: 0 }} />
                {z.label}
              </span>
              <span className="stat-value">{Math.round(z.radiusKm).toLocaleString()} km</span>
            </div>
          ))}
        </>
      ) : (
        <Placeholder text={`${pickVerb()} the globe to choose an impact site`} />
      )}
    </>
  );
}

function formatEnergy(mt: number): string {
  if (mt < 1) return `${Math.round(mt * 1000)} kt`;
  if (mt < 1000) return `${mt} Mt`;
  if (mt < 1e6) return `${(mt / 1000).toFixed(1)} Gt`;
  return `${fmt(mt)} Mt`;
}

function CmpRow({ name, ratio, index = 0 }: Readonly<{ name: string; ratio: number; index?: number }>) {
  const bigger = ratio > 1;
  const pct = Math.min(ratio, 1) * 100;
  const txt = ratio >= 10 || ratio < 0.1 ? ratio.toFixed(1) : ratio.toFixed(2);
  return (
    <motion.div
      className="cmp-row"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, delay: index * 0.05, ease: [0.16, 1, 0.3, 1] }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '5px' }}>
        <span className="stat-label">{name}</span>
        <span className="stat-value">
          {txt}× <span style={{ color: 'var(--muted)', fontWeight: 400 }}>{bigger ? 'larger' : 'smaller'}</span>
        </span>
      </div>
      <div style={{ height: 4, borderRadius: 999, background: 'var(--surface-input)', overflow: 'hidden' }}>
        <motion.div
          initial={{ width: 0 }}
          animate={{ width: `${pct}%` }}
          transition={{ duration: 0.5, delay: 0.1 + index * 0.05, ease: [0.16, 1, 0.3, 1] }}
          style={{
            height: '100%',
            borderRadius: 999,
            background: bigger ? 'var(--accent-2)' : 'var(--accent)',
          }}
        />
      </div>
    </motion.div>
  );
}

function DayNightBody({ point }: Readonly<{ point: LatLng | null }>) {
  const now = useNow(1000);
  const sub = subsolarPoint(now);
  const subCity = getNearestCity(sub.lat, sub.lng, 18);

  const here = point ? getNearestCity(point.lat, point.lng) : null;
  const elevation = point ? solarElevation(point.lat, point.lng, now) : 0;
  const day = elevation > 0;

  return (
    <>
      <Title sub="Live terminator · NASA-style city lights">Day &amp; Night</Title>
      <Row label="UTC time" value={now.toUTCString().split(' ')[4]} />
      <Row label="Your time" value={now.toLocaleTimeString()} />
      <Row label="Sun overhead" value={subCity?.name ?? getLocationLabel(sub.lat, sub.lng)} />
      {point ? (
        <>
          <div style={{ height: '1px', background: 'var(--hairline)', margin: '10px 0' }} />
          <Row label="Here" value={here?.name ?? getLocationLabel(point.lat, point.lng)} />
          <Row
            label="Status"
            value={
              <span style={{ color: day ? '#f5b73d' : '#6c8cff' }}>{day ? '☀️ Daytime' : '🌙 Night'}</span>
            }
          />
          <Row label="Sun elevation" value={`${elevation.toFixed(0)}°`} />
        </>
      ) : (
        <p className="panel-sub" style={{ marginTop: '10px' }}>
          {pickVerb()} anywhere to see if it's day or night there.
        </p>
      )}
    </>
  );
}

// ── Mode 7: Visa-Free World ───────────────────────────────────
function VisaBody({
  passportCode,
  onPassportChange,
}: Readonly<{ passportCode: string; onPassportChange: (code: string) => void }>) {
  const passport = PASSPORT_DATA[passportCode] ?? PASSPORT_LIST[0];
  const s = summarizeVisa(passport.code);
  const rank = passportRank(passport.code);
  return (
    <>
      <Title sub="Where can your passport take you?">Visa-Free World</Title>

      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '14px' }}>
        <span style={{ fontSize: '34px', lineHeight: 1 }}>{passport.flag}</span>
        <div style={{ minWidth: 0, flex: 1 }}>
          <p className="panel-title" style={{ fontSize: '16px' }}>{passport.name}</p>
          <p className="t-label" style={{ marginTop: '2px' }}>Tier {s.tier} · Rank #{rank || '—'}</p>
        </div>
      </div>

      <select
        className="el-select"
        value={passport.code}
        onChange={e => onPassportChange(e.target.value)}
        style={{ marginBottom: '14px' }}
        aria-label="Choose passport"
      >
        {PASSPORT_LIST.map(p => (
          <option key={p.code} value={p.code}>
            {p.flag} {p.name}
          </option>
        ))}
      </select>

      <Row
        label="Easy-access destinations"
        value={<span style={{ color: 'var(--visa-free)' }}>{s.score}</span>}
      />

      <p className="t-label" style={{ marginTop: '12px', marginBottom: '4px' }}>By category</p>
      <Row label="🟢 Visa-free / arrival" value={s.visaFree} />
      <Row label="🟡 e-Visa / ETA" value={s.eVisa} />
      <Row label="🔴 Visa required" value={s.visaRequired} />
      <p className="panel-sub" style={{ marginTop: '10px', fontSize: '11px' }}>
        Per-country data from Passport Index ({VISA_DATA_META.updated}). For exploration only — not legal advice.
      </p>
    </>
  );
}

// ── Flight — reach circle + great-circle routes ───────────────
function FlightBody({
  flightMode,
  onFlightModeChange,
  point,
  flightHours,
  onFlightHoursChange,
  route,
  onRouteChange,
}: Readonly<{
  flightMode: FlightMode;
  onFlightModeChange: (m: FlightMode) => void;
  point: LatLng | null;
  flightHours: number;
  onFlightHoursChange: (h: number) => void;
  route: { from: City; to: City };
  onRouteChange: (slot: 'from' | 'to', name: string) => void;
}>) {
  return (
    <>
      <Title sub={flightMode === 'reach' ? 'How far can you fly from here?' : 'Plot a great-circle flight path'}>
        Flight
      </Title>
      <div style={{ display: 'flex', gap: 3, padding: 3, marginBottom: 14, borderRadius: 12, background: 'var(--surface-input)' }}>
        {(['reach', 'route'] as const).map(m => {
          const active = flightMode === m;
          return (
            <button
              key={m}
              type="button"
              onClick={() => onFlightModeChange(m)}
              aria-pressed={active}
              style={{
                flex: 1,
                padding: '8px 10px',
                borderRadius: 9,
                border: 'none',
                background: active ? 'var(--glass-bg-strong)' : 'transparent',
                color: active ? 'var(--accent)' : 'var(--muted)',
                fontFamily: 'var(--font-display)',
                fontSize: 12.5,
                fontWeight: 600,
                cursor: 'pointer',
                boxShadow: active ? 'var(--shadow-sm)' : 'none',
              }}
            >
              {m === 'reach' ? 'Reach' : 'Route'}
            </button>
          );
        })}
      </div>
      {flightMode === 'reach' ? (
        <FlightReachBody point={point} flightHours={flightHours} onFlightHoursChange={onFlightHoursChange} />
      ) : (
        <FlightRouteFields route={route} onChange={onRouteChange} />
      )}
    </>
  );
}

function FlightReachBody({
  point,
  flightHours,
  onFlightHoursChange,
}: Readonly<{
  point: LatLng | null;
  flightHours: number;
  onFlightHoursChange: (h: number) => void;
}>) {
  const radiusKm = flightHours * CRUISE_KMH;
  const reachable = point ? getCitiesInRadius(point.lat, point.lng, radiusKm) : [];
  return (
    <>
      <div style={{ marginBottom: '6px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
          <span className="stat-label">Flight time</span>
          <span className="stat-value" style={{ color: 'var(--accent)' }}>{flightHours}h</span>
        </div>
        <input
          className="el-range"
          type="range"
          min={1}
          max={24}
          step={1}
          value={flightHours}
          onChange={e => onFlightHoursChange(Number(e.target.value))}
          aria-label="Flight time in hours"
          aria-valuetext={`${flightHours} hours`}
        />
      </div>
      {point ? (
        <>
          <Row label="From" value={getLocationLabel(point.lat, point.lng)} />
          <Row label="Range" value={`${radiusKm.toLocaleString()} km`} />
          <Row label="Reachable cities" value={reachable.length} />
          <p className="stat-label" style={{ marginTop: '12px' }}>Nearest reachable</p>
          {reachable.length > 0 ? (
            reachable.slice(0, 5).map(r => (
              <Row key={r.city.name} label={r.city.name} value={`${Math.round(r.distanceKm)} km`} />
            ))
          ) : (
            <Placeholder text="No major cities in range" />
          )}
        </>
      ) : (
        <Placeholder text={`${pickVerb()} the globe to set your origin`} />
      )}
    </>
  );
}

// ── Mode 9: Climate Twin ──────────────────────────────────────
function ClimateTwinBody({ point }: Readonly<{ point: LatLng | null }>) {
  const city = point ? getNearestCity(point.lat, point.lng, 25) : null;
  if (!city) {
    return (
      <>
        <Title sub="Find cities that feel like home">Climate Twin</Title>
        <Placeholder text="Click near a city to find its climate twins" />
      </>
    );
  }
  const twins = getClimateTwins(city);
  return (
    <>
      <Title sub={`${city.country} · ${koppenLabel(city.climateZone)}`}>{city.name}</Title>
      <Row label="Avg temp" value={`${city.avgTemp}°C`} />
      <Row label="Rainfall" value={`${city.annualRainfall} mm/yr`} />
      <Row label="Köppen zone" value={city.climateZone} />
      <p className="stat-label" style={{ marginTop: '12px' }}>Climate twins</p>
      {twins.map(t => (
        <Row
          key={t.city.name}
          label={`${t.city.name}, ${t.city.country}`}
          value={<span style={{ color: 'var(--accent-2)' }}>{climateSimilarity(city, t.city)}%</span>}
        />
      ))}
    </>
  );
}

// ── True Size — inspect a country, then drop it on another ────
const TS_EASE = [0.16, 1, 0.3, 1] as const;

function TrueSizeBody({
  shrink,
  stage,
  onAdvance,
  onReset,
}: Readonly<{
  shrink: ShrinkState;
  stage: 'source' | 'target';
  onAdvance: () => void;
  onReset: () => void;
}>) {
  const { source, target } = shrink;
  const step = !source ? 1 : !target ? 2 : 3;

  if (!source) {
    return (
      <>
        <Title sub="Real size vs the Mercator lie">True Size</Title>
        <StageSteps step={step} />
        <Placeholder text={`${pickVerb()} a country to reveal its true size`} />
      </>
    );
  }

  const areaInflate = source.lat != null ? mercatorAreaFactor(source.lat) : null;
  const landPct = (source.areaKm2 / EARTH_LAND_AREA) * 100;
  const landPctText = landPct < 0.1 ? landPct.toFixed(2) : landPct.toFixed(1);
  // never suggest the selected country itself as its own comparison
  const comparisons = getScaleComparisons(source.areaKm2, 4, source.name);
  const ratio = target && target.areaKm2 > 0 ? source.areaKm2 / target.areaKm2 : null;
  const ratioText = ratio == null ? null : ratio >= 10 || ratio < 0.1 ? ratio.toFixed(1) : ratio.toFixed(2);

  return (
    <>
      <Title sub="Real size vs the Mercator lie">True Size</Title>
      <StageSteps step={step} />

      <motion.div
        key={source.name}
        className="ts-card"
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: TS_EASE }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
          <span style={{ fontSize: 15, fontWeight: 650, color: 'var(--text-strong)', letterSpacing: '-0.02em' }}>
            {source.name}
          </span>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, color: 'var(--accent)' }}>
            {fmtArea(source.areaKm2)}
          </span>
        </div>
        <div style={{ marginTop: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
            <span className="t-label">Share of Earth's land</span>
            <span className="stat-value">{landPctText}%</span>
          </div>
          <div style={{ height: 3, borderRadius: 999, background: 'var(--surface-input)', overflow: 'hidden' }}>
            <motion.div
              initial={{ width: 0 }}
              animate={{ width: `${Math.max(Math.min(landPct, 100), 1.5)}%` }}
              transition={{ duration: 0.6, ease: TS_EASE }}
              style={{ height: '100%', borderRadius: 999, background: 'linear-gradient(90deg, var(--accent), var(--accent-2))' }}
            />
          </div>
        </div>
        {areaInflate != null && areaInflate >= 1.15 && (
          <p
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              marginTop: 10,
              padding: '5px 10px',
              borderRadius: 999,
              background: 'var(--accent-soft)',
              color: 'var(--accent)',
              fontSize: 11.5,
              fontWeight: 600,
            }}
          >
            Mercator shows it {areaInflate.toFixed(1)}× too big
          </p>
        )}
      </motion.div>

      {!target && (
        <div style={{ marginTop: 14 }}>
          <p className="t-label" style={{ marginBottom: 4 }}>Compared to</p>
          {comparisons.map((c, i) => (
            <CmpRow key={c.name} name={c.name} ratio={c.ratio} index={i} />
          ))}
        </div>
      )}

      {!target &&
        (stage === 'target' ? (
          <p className="panel-sub" style={{ marginTop: 14, color: 'var(--accent)' }}>
            Now choose where you want to drop {source.name}.
          </p>
        ) : (
          <button onClick={onAdvance} className="btn-ghost" style={{ width: '100%', marginTop: 14 }}>
            Drop it on another country →
          </button>
        ))}

      {target && (
        <motion.div
          key={target.name}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: TS_EASE }}
        >
          <div className="ts-card" style={{ marginTop: 14 }}>
            <p className="t-label" style={{ marginBottom: 8 }}>Head to head</p>
            <VsBar name={source.name} area={source.areaKm2} max={Math.max(source.areaKm2, target.areaKm2)} color="var(--accent)" />
            <VsBar name={target.name} area={target.areaKm2} max={Math.max(source.areaKm2, target.areaKm2)} color="var(--accent-2)" />
            {ratioText ? (
              <p style={{ marginTop: 10, fontSize: 13.5, color: 'var(--text)', lineHeight: 1.55 }}>
                <b style={{ color: 'var(--text-strong)' }}>{source.name}</b> is{' '}
                <b style={{ color: 'var(--accent-2)', fontSize: 15 }}>{ratioText}×</b> the size of{' '}
                <b style={{ color: 'var(--text-strong)' }}>{target.name}</b>.
              </p>
            ) : (
              <p className="panel-sub" style={{ marginTop: 10 }}>
                Dropped in open water — the outline shows its true size, free of map distortion.
              </p>
            )}
          </div>
          <p className="panel-sub" style={{ marginTop: 10, fontSize: 12 }}>
            {pickVerb()} anywhere else on the globe to move {source.name} again.
          </p>
          <button onClick={onReset} className="btn-gradient" style={{ width: '100%', marginTop: 12, padding: '11px' }}>
            Start over
          </button>
        </motion.div>
      )}
    </>
  );
}

function StageSteps({ step }: Readonly<{ step: 1 | 2 | 3 }>) {
  const labels = ['Select', 'Drop', 'Compare'];
  return (
    <div style={{ display: 'flex', gap: 6, marginBottom: 16 }} aria-label={`Step ${step} of 3`}>
      {labels.map((l, i) => {
        const active = step === i + 1;
        const done = step > i + 1;
        let color = 'var(--muted)';
        if (active) color = 'var(--accent)';
        else if (done) color = 'var(--text)';
        let rail = 'var(--dotline)';
        if (active) rail = 'var(--accent)';
        else if (done) rail = 'var(--accent-2)';
        return (
          <div
            key={l}
            style={{
              flex: 1,
              textAlign: 'center',
              paddingTop: 6,
              fontSize: 10.5,
              fontWeight: 600,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              color,
              opacity: active || done ? 1 : 0.55,
              borderTop: `2px solid ${rail}`,
              transition: 'color 0.3s, border-color 0.3s, opacity 0.3s',
            }}
          >
            {l}
          </div>
        );
      })}
    </div>
  );
}

function VsBar({ name, area, max, color }: Readonly<{ name: string; area: number; max: number; color: string }>) {
  return (
    <div style={{ marginBottom: 6 }}>
      <p style={{ fontSize: 12, color: 'var(--text)', marginBottom: 2 }}>{name}</p>
      <MetricBar value={area} max={max} color={color} text={fmtArea(area)} />
    </div>
  );
}

// ── Number formatters ─────────────────────────────────────────
function fmtPop(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  return n.toLocaleString();
}
function fmtUsd(n: number): string {
  if (n >= 1e12) return `$${(n / 1e12).toFixed(1)}T`;
  if (n >= 1e9) return `$${(n / 1e9).toFixed(0)}B`;
  return `$${n.toLocaleString()}`;
}
function fmtArea(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M km²`;
  return `${Math.round(n).toLocaleString()} km²`;
}

function MetricBar({ value, max, color, text }: Readonly<{ value: number; max: number; color: string; text: string }>) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 5 }}>
      <div style={{ flex: 1, height: 6, borderRadius: 999, background: 'var(--surface-input)', overflow: 'hidden' }}>
        <motion.div
          initial={{ width: 0 }}
          animate={{ width: `${(value / max) * 100}%` }}
          transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
          style={{ height: '100%', background: color, borderRadius: 999 }}
        />
      </div>
      <span className="stat-value" style={{ minWidth: 66, textAlign: 'right' }}>{text}</span>
    </div>
  );
}

function Metric({ label, a, b, fmt }: Readonly<{ label: string; a: number; b: number; fmt: (n: number) => string }>) {
  const max = Math.max(a, b, 1);
  return (
    <div style={{ padding: '8px 0', borderBottom: '1px dotted var(--dotline)' }}>
      <p className="t-label" style={{ marginBottom: 2 }}>{label}</p>
      <MetricBar value={a} max={max} color="var(--accent)" text={fmt(a)} />
      <MetricBar value={b} max={max} color="var(--accent-2)" text={fmt(b)} />
    </div>
  );
}

// ── Compare Countries ─────────────────────────────────────────
function Source({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <p className="panel-sub" style={{ marginTop: 12, fontSize: 11, opacity: 0.7 }}>
      {children}
    </p>
  );
}

function CompareBody({
  codes,
  onChange,
}: Readonly<{ codes: [string, string]; onChange: (slot: 0 | 1, code: string) => void }>) {
  const a = getCountryFact(codes[0]);
  const b = getCountryFact(codes[1]);
  return (
    <>
      <Title sub="Two countries, side by side">Compare</Title>
      <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
        {([0, 1] as const).map(slot => (
          <select
            key={slot}
            className="el-select"
            value={codes[slot]}
            onChange={e => onChange(slot, e.target.value)}
            aria-label={slot === 0 ? 'First country' : 'Second country'}
            style={{ borderColor: slot === 0 ? 'var(--accent)' : 'var(--accent-2)' }}
          >
            {COUNTRY_FACT_LIST.map(c => (
              <option key={c.code} value={c.code}>
                {c.flag} {c.name}
              </option>
            ))}
          </select>
        ))}
      </div>

      {a && b && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
            <span style={{ color: 'var(--accent)', fontWeight: 600, fontSize: 13 }}>{a.flag} {a.name}</span>
            <span style={{ color: 'var(--accent-2)', fontWeight: 600, fontSize: 13 }}>{b.flag} {b.name}</span>
          </div>
          <Metric label="Population" a={a.population} b={b.population} fmt={fmtPop} />
          <Metric label="Area" a={a.areaKm2} b={b.areaKm2} fmt={fmtArea} />
          <Metric label="GDP (nominal)" a={a.gdpUsd} b={b.gdpUsd} fmt={fmtUsd} />
          <Metric label="Internet users" a={a.internetPct} b={b.internetPct} fmt={n => `${n}%`} />
          <div className="stat-row"><span className="stat-label">Capital</span><span className="stat-value">{a.capital} · {b.capital}</span></div>
          <div className="stat-row"><span className="stat-label">Language</span><span className="stat-value">{a.language} · {b.language}</span></div>
          <Source>Figures: 2023–24 estimates</Source>
        </>
      )}
    </>
  );
}

// ── Flight route fields (rendered inside FlightBody) ──────────
function FlightRouteFields({
  route,
  onChange,
}: Readonly<{ route: { from: City; to: City }; onChange: (slot: 'from' | 'to', name: string) => void }>) {
  const info = getFlightInfo(route.from, route.to);
  const cities = [...CITIES].sort((x, y) => x.name.localeCompare(y.name));
  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 14 }}>
        {(['from', 'to'] as const).map(slot => (
          <div key={slot} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="t-label" style={{ width: 34 }}>{slot === 'from' ? 'From' : 'To'}</span>
            <select
              className="el-select"
              value={route[slot].name}
              onChange={e => onChange(slot, e.target.value)}
              aria-label={slot}
            >
              {cities.map(c => (
                <option key={c.name} value={c.name}>{c.name}, {c.country}</option>
              ))}
            </select>
          </div>
        ))}
      </div>
      <Row label="Distance" value={`${Math.round(info.distanceKm).toLocaleString()} km`} />
      <Row label="Flight time" value={<span style={{ color: 'var(--accent)' }}>{info.duration}</span>} />
      <Row label="Typical aircraft" value={info.aircraft} />
      <Row label="Great-circle" value={`${(info.distanceKm / 40075 * 100).toFixed(1)}% of Earth`} />
    </>
  );
}

// ── Country Timeline ──────────────────────────────────────────
function fmtTimelineValue(indicator: TimelineIndicator, value: number): string {
  if (indicator === 'gdp') {
    if (value >= 1e12) return `$${(value / 1e12).toFixed(2)}T`;
    if (value >= 1e9) return `$${(value / 1e9).toFixed(1)}B`;
    return `$${Math.round(value).toLocaleString()}`;
  }
  if (indicator === 'internet') return `${value.toFixed(1)}%`;
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
  return Math.round(value).toLocaleString();
}

function TimelineBody({
  timelineCode,
  onTimelineChange,
}: Readonly<{ timelineCode: string; onTimelineChange: (code: string) => void }>) {
  const [indicator, setIndicator] = useState<TimelineIndicator>('population');
  const country = getCountryFact(timelineCode);

  const series = useAsync(
    signal => fetchCountryTimeline(timelineCode, TIMELINE_INDICATORS[indicator].id, signal),
    [timelineCode, indicator],
  );
  const points = series.data ?? [];

  const minVal = points.length ? Math.min(...points.map(p => p.value)) : 0;
  const maxVal = points.length ? Math.max(...points.map(p => p.value)) : 1;
  const range = maxVal - minVal || 1;
  const w = 260;
  const h = 72;
  const pad = 4;
  const pathD =
    points.length > 1
      ? points
          .map((p, i) => {
            const x = pad + (i / (points.length - 1)) * (w - pad * 2);
            const y = h - pad - ((p.value - minVal) / range) * (h - pad * 2);
            return `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
          })
          .join(' ')
      : '';
  const latest = points.at(-1);
  const first = points[0];
  const growth =
    first && latest && first.value !== 0
      ? (((latest.value - first.value) / first.value) * 100).toFixed(1)
      : null;

  return (
    <>
      <Title sub="World Bank indicators, 1990–2023">Country Timeline</Title>
      <select
        className="el-select"
        value={timelineCode}
        onChange={e => onTimelineChange(e.target.value)}
        style={{ marginBottom: 12 }}
        aria-label="Choose country"
      >
        {COUNTRY_FACT_LIST.map(c => (
          <option key={c.code} value={c.code}>
            {c.flag} {c.name}
          </option>
        ))}
      </select>
      <div style={{ display: 'flex', gap: 6, marginBottom: 14, flexWrap: 'wrap' }}>
        {(Object.keys(TIMELINE_INDICATORS) as TimelineIndicator[]).map(key => {
          const active = indicator === key;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={active}
              onClick={() => setIndicator(key)}
              style={{
                flex: 1,
                minWidth: 80,
                padding: '7px 8px',
                borderRadius: 10,
                border: active ? '1px solid var(--accent)' : '1px solid var(--glass-border)',
                background: active ? 'var(--accent-soft)' : 'var(--surface-input)',
                color: active ? 'var(--accent)' : 'var(--muted)',
                fontFamily: 'var(--font-display)',
                fontSize: 11.5,
                fontWeight: 550,
                cursor: 'pointer',
              }}
            >
              {TIMELINE_INDICATORS[key].label}
            </button>
          );
        })}
      </div>
      {series.status === 'loading' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <Skeleton w="100%" h={h} />
          <Skeleton w="60%" h={13} />
          <Skeleton w="45%" h={13} />
        </div>
      )}
      {series.status === 'error' && (
        <ErrorNote
          text={`Couldn’t reach the World Bank for ${country?.name ?? 'this country'}. Check your connection and try again.`}
          onRetry={series.retry}
        />
      )}
      {series.status === 'ok' && points.length === 0 && (
        <Placeholder text={`The World Bank publishes no ${TIMELINE_INDICATORS[indicator].label.toLowerCase()} data for ${country?.name ?? 'this country'}.`} />
      )}
      {series.status === 'ok' && points.length > 0 && (
        <>
          {/* The chart is decorative; the numbers below carry the same information
              in text, and the table is the accessible equivalent of the line. */}
          <svg
            className="timeline-chart"
            viewBox={`0 0 ${w} ${h}`}
            width="100%"
            height={h}
            role="img"
            aria-label={`${TIMELINE_INDICATORS[indicator].label} of ${country?.name ?? timelineCode} from ${first?.year} to ${latest?.year}, ${growth && +growth >= 0 ? 'rising' : 'falling'} from ${first ? fmtTimelineValue(indicator, first.value) : ''} to ${latest ? fmtTimelineValue(indicator, latest.value) : ''}.`}
          >
            <motion.path
              d={pathD}
              fill="none"
              stroke="var(--accent)"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: 1.2, ease: [0.16, 1, 0.3, 1] }}
            />
          </svg>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
            <span className="t-label">{points[0]?.year}</span>
            <span className="t-label">{latest?.year}</span>
          </div>
          {latest && (
            <Row
              label={`Latest (${latest.year})`}
              value={
                <span style={{ color: 'var(--accent)' }}>
                  {fmtTimelineValue(indicator, latest.value)}
                </span>
              }
            />
          )}
          {growth != null && first && latest && (
            <Row
              label={`${first.year} → ${latest.year}`}
              value={
                <span style={{ color: Number(growth) >= 0 ? 'var(--visa-free)' : 'var(--visa-required)' }}>
                  {Number(growth) >= 0 ? '+' : ''}{growth}%
                </span>
              }
            />
          )}
          {country && <p className="panel-sub" style={{ marginTop: 8 }}>{country.flag} {country.name}</p>}
          <Source>Source: World Bank · 1990–latest</Source>
        </>
      )}
    </>
  );
}

// ── Population Density ────────────────────────────────────────
function PopulationBody() {
  const top5 = [...COUNTRY_FACTS]
    .map(f => ({ fact: f, density: countryDensity(f) }))
    .sort((a, b) => b.density - a.density)
    .slice(0, 5);

  return (
    <>
      <Title sub="People per km² by country">Population Density</Title>
      <p className="panel-sub" style={{ marginBottom: 12 }}>
        Countries are coloured on the globe by population divided by land area. Hover a country for its density.
      </p>
      <p className="t-label" style={{ marginBottom: 6 }}>Legend</p>
      {DENSITY_BINS.map(bin => (
        <div key={bin.label} className="stat-row" style={{ padding: '5px 0' }}>
          <span className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ width: 10, height: 10, borderRadius: 2, background: bin.color, flexShrink: 0 }} />
            {bin.label}
          </span>
        </div>
      ))}
      <p className="t-label" style={{ marginTop: 12, marginBottom: 4 }}>Top 5 densest</p>
      {top5.map(({ fact, density }) => (
        <Row
          key={fact.code}
          label={`${fact.flag} ${fact.name}`}
          value={<span style={{ color: densityColor(density) }}>{Math.round(density).toLocaleString()} / km²</span>}
        />
      ))}
      <Source>Population &amp; area: 2023–24 estimates</Source>
    </>
  );
}

// ── Natural Wonders ───────────────────────────────────────────
function WondersBody({ wonder, onSelect }: Readonly<{ wonder: Wonder | null; onSelect: (w: Wonder) => void }>) {
  return (
    <>
      <Title sub="Tap a wonder to fly there">Natural Wonders</Title>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: wonder ? 14 : 0 }}>
        {NATURAL_WONDERS.map(w => {
          const active = wonder?.id === w.id;
          return (
            <button
              key={w.id}
              type="button"
              aria-label={`${w.name}, ${w.country}`}
              aria-pressed={active}
              onClick={() => onSelect(w)}
              style={{
                padding: '7px 11px',
                borderRadius: 999,
                cursor: 'pointer',
                border: active ? '1px solid var(--accent)' : '1px solid var(--glass-border)',
                background: active ? 'var(--accent-soft)' : 'var(--surface-input)',
                color: active ? 'var(--accent)' : 'var(--text)',
                fontFamily: 'var(--font-display)',
                fontSize: 12.5,
                fontWeight: 550,
              }}
            >
              {w.emoji} {w.name}
            </button>
          );
        })}
      </div>
      {wonder && (
        <>
          <div className="wonder-card" style={{ background: wonder.gradient }}>
            <span className="wonder-card-emoji">{wonder.emoji}</span>
            <div className="wonder-card-title">
              <p className="panel-title" style={{ fontSize: 17, color: '#fff', textShadow: '0 1px 8px rgba(0,0,0,0.45)' }}>
                {wonder.name}
              </p>
              <p className="t-label" style={{ color: 'rgba(255,255,255,0.9)', textShadow: '0 1px 6px rgba(0,0,0,0.4)' }}>
                {wonder.country}
              </p>
            </div>
          </div>
          <p className="panel-sub" style={{ margin: '10px 0' }}>{wonder.blurb}</p>
          <Row label={wonder.statLabel} value={<span style={{ color: 'var(--accent)' }}>{wonder.stat}</span>} />
        </>
      )}
    </>
  );
}

// ── Space View ────────────────────────────────────────────────
function SpaceBody({ iss, issError }: Readonly<{ iss: ISSPosition | null; issError: boolean }>) {
  // A stale position shown as "live" is worse than admitting the tracker is down.
  const stale = issError && iss !== null;
  return (
    <>
      <Title sub="Earth from orbit — Moon & ISS">Space View</Title>
      <p className="panel-sub" style={{ marginBottom: 12 }}>
        The camera pulls back past the atmosphere to reveal the Moon's orbit and the
        live position of the International Space Station.
      </p>
      {issError && !iss && (
        <ErrorNote text="Can’t reach the ISS tracker right now. The Moon and orbit are still there." />
      )}
      {!issError && !iss && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Skeleton w="45%" h={12} />
          <Skeleton w="100%" h={13} />
          <Skeleton w="100%" h={13} />
          <Skeleton w="100%" h={13} />
        </div>
      )}
      {iss && (
        <>
          <p className="t-label" style={{ marginBottom: 4 }}>
            🛰 ISS — {stale ? 'last known position' : 'live'}
          </p>
          <Row label="Latitude" value={`${iss.lat.toFixed(2)}°`} />
          <Row label="Longitude" value={`${iss.lng.toFixed(2)}°`} />
          <Row label="Altitude" value={`${Math.round(iss.altitudeKm)} km`} />
          <Row label="Speed" value={`${Math.round(iss.velocityKmh).toLocaleString()} km/h`} />
          {stale && <Source>Connection lost — this position is no longer updating.</Source>}
        </>
      )}
      <Source>Live position: wheretheiss.at</Source>
    </>
  );
}
