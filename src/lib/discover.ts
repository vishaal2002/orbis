// ── Discover mode: random country + "surprising" comparison generator ──
// Every surprise is computed from the real COUNTRY_FACTS numbers, so the
// punchline is always true — we just pick the framing that lands hardest.

import { COUNTRY_FACTS } from '../data';
import type { CountryFact } from '../types';

export interface SurpriseStat {
  label: string;
  value: string;
}

export interface Surprise {
  emoji: string;
  /** The punchy one-liner, with the two countries emphasised. */
  headline: string;
  /** A sentence of grounding context. */
  detail: string;
  stats: SurpriseStat[];
  /** Accent for the card — keyed to the kind of fact. */
  accent: string;
}

const density = (c: CountryFact) => c.population / c.areaKm2;
const gdpPerCapita = (c: CountryFact) => c.gdpUsd / c.population;

function fmtN(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K`;
  return Math.round(n).toLocaleString('en-US');
}
function fmtArea(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M km²`;
  return `${Math.round(n).toLocaleString('en-US')} km²`;
}
/**
 * Never round a displayed operand harder than the ratio computed from it.
 * Australia's 3.38 people/km² rendered as "3" made "154× more crowded" look
 * like an arithmetic error to anyone who divided the two numbers on screen.
 */
function fmtDensity(d: number): string {
  return d < 10 ? d.toFixed(1) : Math.round(d).toLocaleString('en-US');
}
function fmtUsd(n: number): string {
  if (n >= 1e12) return `$${(n / 1e12).toFixed(1)}T`;
  if (n >= 1e9) return `$${(n / 1e9).toFixed(0)}B`;
  return `$${fmtN(n)}`;
}
const tag = (c: CountryFact) => `${c.flag} ${c.name}`;

export function randomCountry(excludeCode?: string): CountryFact {
  const pool = excludeCode ? COUNTRY_FACTS.filter(c => c.code !== excludeCode) : COUNTRY_FACTS;
  return pool[Math.floor(Math.random() * pool.length)];
}

// Each generator returns a Surprise, or null when the numbers don't make a
// punchy pairing for this country (caller falls back to another angle).
type Generator = (c: CountryFact, others: CountryFact[]) => Surprise | null;

const ACCENTS = {
  people: '#4facfe',
  land: '#00e5a0',
  money: '#ffd54a',
  density: '#ff7a5c',
  connect: '#c084fc',
} as const;

// "X has more people than Y — in a fraction of the space."
const bigCrowd: Generator = (c, others) => {
  const larger = others
    .filter(o => o.areaKm2 > c.areaKm2 * 1.6 && o.population < c.population)
    .sort((a, b) => b.areaKm2 - a.areaKm2)[0];
  if (!larger) return null;
  const areaX = c.areaKm2 / larger.areaKm2; // < 1
  return {
    emoji: '👥',
    accent: ACCENTS.people,
    headline: `${tag(c)} has more people than ${tag(larger)}`,
    detail: `…packed into just ${(areaX * 100).toFixed(0)}% of the land. ${c.name} fits inside ${larger.name} ${(1 / areaX).toFixed(1)}× over, yet out-populates it.`,
    stats: [
      { label: c.name, value: `${fmtN(c.population)} people · ${fmtArea(c.areaKm2)}` },
      { label: larger.name, value: `${fmtN(larger.population)} people · ${fmtArea(larger.areaKm2)}` },
    ],
  };
};

// "X is Nx more crowded than Y."
const crowded: Generator = (c, others) => {
  const dc = density(c);
  const spacious = others
    .filter(o => density(o) > 0)
    .sort((a, b) => density(a) - density(b))[0];
  if (!spacious) return null;
  const ratio = dc / density(spacious);
  if (ratio < 4) return null;
  const ds = density(spacious);
  return {
    emoji: '🏙️',
    accent: ACCENTS.density,
    headline: `${tag(c)} is ${Math.round(ratio)}× more crowded than ${tag(spacious)}`,
    detail: `Every km² of ${c.name} holds ${fmtDensity(dc)} people. In ${spacious.name} it's just ${fmtDensity(ds)}.`,
    stats: [
      { label: `${c.name} density`, value: `${fmtDensity(dc)} / km²` },
      { label: `${spacious.name} density`, value: `${fmtDensity(ds)} / km²` },
    ],
  };
};

// "X's economy is bigger than the smallest N combined."
const economyStack: Generator = (c, others) => {
  const smaller = others
    .filter(o => o.gdpUsd < c.gdpUsd)
    .sort((a, b) => a.gdpUsd - b.gdpUsd);
  if (smaller.length < 3) return null;
  const stack: CountryFact[] = [];
  let sum = 0;
  for (const o of smaller) {
    if (sum + o.gdpUsd > c.gdpUsd) break;
    stack.push(o);
    sum += o.gdpUsd;
  }
  if (stack.length < 4) return null;
  return {
    emoji: '💰',
    accent: ACCENTS.money,
    headline: `${tag(c)} out-earns its ${stack.length} smallest-economy neighbours combined`,
    detail: `${c.name}'s ${fmtUsd(c.gdpUsd)} output tops ${stack.map(s => s.name).slice(0, 3).join(', ')} and ${stack.length - 3} more, added together.`,
    stats: [
      { label: c.name, value: fmtUsd(c.gdpUsd) },
      { label: `${stack.length} economies combined`, value: fmtUsd(sum) },
    ],
  };
};

// "X is richer per person than Y, despite Z."
const richPerPerson: Generator = (c, others) => {
  const gc = gdpPerCapita(c);
  const bigger = others
    .filter(o => o.gdpUsd > c.gdpUsd * 1.5 && gdpPerCapita(o) < gc)
    .sort((a, b) => b.gdpUsd - a.gdpUsd)[0];
  if (!bigger) return null;
  return {
    emoji: '📈',
    accent: ACCENTS.money,
    headline: `${tag(c)} is richer per person than ${tag(bigger)}`,
    detail: `${bigger.name}'s economy is far larger overall, but split across its people ${c.name} comes out ahead — ${fmtUsd(gc)} vs ${fmtUsd(gdpPerCapita(bigger))} each.`,
    stats: [
      { label: `${c.name} per person`, value: fmtUsd(gc) },
      { label: `${bigger.name} per person`, value: fmtUsd(gdpPerCapita(bigger)) },
    ],
  };
};

// "X sprawls across Y× the land of Z."
const vast: Generator = (c, others) => {
  const small = others
    .filter(o => o.areaKm2 * 8 < c.areaKm2)
    .sort((a, b) => a.areaKm2 - b.areaKm2)[0];
  if (!small) return null;
  const ratio = c.areaKm2 / small.areaKm2;
  return {
    emoji: '🗺️',
    accent: ACCENTS.land,
    headline: `${tag(small)} would fit inside ${tag(c)} ${Math.round(ratio)} times`,
    detail: `${c.name} covers ${fmtArea(c.areaKm2)} — you could tile ${Math.round(ratio)} copies of ${small.name} across it.`,
    stats: [
      { label: c.name, value: fmtArea(c.areaKm2) },
      { label: small.name, value: fmtArea(small.areaKm2) },
    ],
  };
};

// "X is almost entirely online; Y is still catching up."
const connected: Generator = (c, others) => {
  if (c.internetPct < 90) return null;
  const offline = others
    .filter(o => o.internetPct > 0)
    .sort((a, b) => a.internetPct - b.internetPct)[0];
  if (!offline || c.internetPct - offline.internetPct < 30) return null;
  return {
    emoji: '📶',
    accent: ACCENTS.connect,
    headline: `${tag(c)} is ${c.internetPct}% online — ${tag(offline)} sits at ${offline.internetPct}%`,
    detail: `Nearly everyone in ${c.name} is on the internet, while ${offline.name} is still building toward it.`,
    stats: [
      { label: `${c.name} online`, value: `${c.internetPct}%` },
      { label: `${offline.name} online`, value: `${offline.internetPct}%` },
    ],
  };
};

const GENERATORS: Generator[] = [bigCrowd, crowded, economyStack, richPerPerson, vast, connected];

/** Build a surprising, true comparison for `country`. Never returns null —
 *  falls back through the generators and finally to a plain area stat. */
export function generateSurprise(country: CountryFact): Surprise {
  const others = COUNTRY_FACTS.filter(o => o.code !== country.code);
  // Fisher–Yates: an unbiased shuffle. `sort(() => Math.random() - 0.5)` is a
  // biased, comparator-inconsistent shuffle that favours some orderings.
  const shuffled = [...GENERATORS];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  for (const gen of shuffled) {
    const s = gen(country, others);
    if (s) return s;
  }
  // Guaranteed fallback: rank by area among all countries we know.
  const rank = COUNTRY_FACTS.filter(o => o.areaKm2 > country.areaKm2).length + 1;
  return {
    emoji: '🌍',
    accent: ACCENTS.land,
    headline: `${tag(country)} spans ${fmtArea(country.areaKm2)}`,
    detail: `Home to ${fmtN(country.population)} people, with ${country.capital} as its capital.`,
    stats: [
      { label: 'Population', value: fmtN(country.population) },
      { label: 'Density', value: `${fmtDensity(density(country))} / km²` },
      { label: 'Size rank (known set)', value: `#${rank}` },
    ],
  };
}
