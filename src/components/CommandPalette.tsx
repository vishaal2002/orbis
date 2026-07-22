import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Search, MapPin, CornerDownLeft } from 'lucide-react';
import type { City, Mode } from '../types';
import { MODE_LIST, MODE_META } from '../modes';
import { CITIES } from '../data';
import { useFocusTrap } from '../lib/useFocusTrap';

interface Props {
  onSelectMode: (m: Mode) => void;
  onSelectPlace: (city: City) => void;
  onClose: () => void;
}

type Item =
  | { kind: 'mode'; id: string; label: string; hint: string; mode: Mode }
  | { kind: 'place'; id: string; label: string; hint: string; city: City };

const ALL: Item[] = [
  ...MODE_LIST.map(m => ({
    kind: 'mode' as const,
    id: `mode:${m.id}`,
    label: m.label,
    hint: m.blurb,
    mode: m.id,
  })),
  ...CITIES.map(c => ({
    kind: 'place' as const,
    id: `place:${c.name}`,
    label: c.name,
    hint: c.country,
    city: c,
  })),
];

function score(item: Item, q: string): number {
  const label = item.label.toLowerCase();
  if (label === q) return 0;
  if (label.startsWith(q)) return 1;
  if (label.includes(q)) return 2;
  if (item.hint.toLowerCase().includes(q)) return 3;
  return -1;
}

/**
 * The globe is a canvas, so every "click a point" mode was unreachable without a
 * mouse. This gives all of them a keyboard path — and doubles as search across
 * thirteen modes that previously had none.
 */
export default function CommandPalette({ onSelectMode, onSelectPlace, onClose }: Readonly<Props>) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  useFocusTrap(rootRef, true, onClose, 'input');

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return ALL.filter(i => i.kind === 'mode');
    return ALL.map(i => ({ i, s: score(i, q) }))
      .filter(r => r.s >= 0)
      .sort((a, b) => a.s - b.s || a.i.label.length - b.i.label.length)
      .slice(0, 8)
      .map(r => r.i);
  }, [query]);

  useEffect(() => setActive(0), [query]);

  // keep the highlighted row in view when arrowing past the fold
  useEffect(() => {
    listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const commit = (item: Item) => {
    if (item.kind === 'mode') onSelectMode(item.mode);
    else onSelectPlace(item.city);
    onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive(a => (a + 1) % Math.max(results.length, 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(a => (a - 1 + results.length) % Math.max(results.length, 1));
    } else if (e.key === 'Enter' && results[active]) {
      e.preventDefault();
      commit(results[active]);
    }
  };

  return (
    <motion.div
      className="cmdk-scrim"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      onClick={onClose}
    >
      <motion.div
        ref={rootRef}
        className="cmdk"
        role="dialog"
        aria-modal="true"
        aria-label="Search modes and places"
        initial={{ opacity: 0, y: -8, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: -6, scale: 0.99 }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        onClick={e => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="cmdk-field">
          <Search size={16} strokeWidth={2} aria-hidden="true" />
          <input
            className="cmdk-input"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search modes and places…"
            aria-label="Search modes and places"
            aria-controls="cmdk-results"
            aria-activedescendant={results[active]?.id}
            autoComplete="off"
            spellCheck={false}
          />
          <kbd className="cmdk-kbd">Esc</kbd>
        </div>

        <ul className="cmdk-list" id="cmdk-results" ref={listRef} role="listbox" aria-label="Results">
          {results.length === 0 && (
            <li className="cmdk-empty">
              Nothing matches “{query}”. Try a mode like <b>Dig</b>, or a city like <b>Tokyo</b>.
            </li>
          )}
          {results.map((item, i) => {
            const Icon = item.kind === 'mode' ? MODE_META[item.mode].icon : MapPin;
            return (
              <li key={item.id} id={item.id} role="option" aria-selected={i === active}>
                <button
                  type="button"
                  className={`cmdk-row${i === active ? ' active' : ''}`}
                  onMouseMove={() => setActive(i)}
                  onClick={() => commit(item)}
                  tabIndex={-1}
                >
                  <Icon size={15} strokeWidth={2} aria-hidden="true" />
                  <span className="cmdk-label">{item.label}</span>
                  <span className="cmdk-hint">{item.hint}</span>
                  {i === active && <CornerDownLeft size={13} strokeWidth={2} aria-hidden="true" />}
                </button>
              </li>
            );
          })}
        </ul>
      </motion.div>
    </motion.div>
  );
}
