import type { LiveContext } from '../shared/schema.js';

interface Place {
  label: string;
  latitude: number;
  longitude: number;
}

interface OSMElement {
  tags?: Record<string, string>;
}

interface RouteResult {
  code?: string;
  routes?: Array<{ distance?: number; duration?: number }>;
}

const SOURCE_OPEN_METEO = 'Open-Meteo';
const SOURCE_OSM = 'OpenStreetMap Overpass';
const SOURCE_OSRM = 'OSRM demo routing';
const LIVE_CACHE_TTL_MS = 60_000;
const GEOCODE_CACHE_TTL_MS = 5 * 60_000;
const LIVE_LOOKUP_TIMEOUT_MS = 3_000;
const liveCache = new Map<string, { expiresAt: number; context: LiveContext }>();
const liveInFlight = new Map<string, Promise<LiveContext>>();
const geocodeCache = new Map<string, { expiresAt: number; place: Place | null }>();

async function getJson<T>(url: URL, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Clear/1.0 bounded-live-verification',
        ...(init?.headers ?? {}),
      },
    });
    if (!response.ok) throw new Error(`Provider returned ${response.status}.`);
    return (await response.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function geocode(query: string): Promise<Place | null> {
  const cacheKey = query.trim().toLowerCase();
  const cached = geocodeCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.place;
  geocodeCache.delete(cacheKey);
  const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
  url.search = new URLSearchParams({ name: query, count: '1', language: 'en', format: 'json' }).toString();
  const result = await getJson<{ results?: Array<{ name?: string; country?: string; latitude?: number; longitude?: number }> }>(url);
  const found = result.results?.[0];
  if (!found || typeof found.latitude !== 'number' || typeof found.longitude !== 'number') {
    geocodeCache.set(cacheKey, { expiresAt: Date.now() + GEOCODE_CACHE_TTL_MS, place: null });
    return null;
  }
  const place = {
    label: [found.name, found.country].filter(Boolean).join(', ') || query,
    latitude: found.latitude,
    longitude: found.longitude,
  };
  geocodeCache.set(cacheKey, { expiresAt: Date.now() + GEOCODE_CACHE_TTL_MS, place });
  return place;
}

async function weather(place: Place): Promise<string> {
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.search = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    current: 'temperature_2m,precipitation,wind_speed_10m,weather_code',
    timezone: 'auto',
  }).toString();
  const result = await getJson<{ current?: { time?: string; temperature_2m?: number; precipitation?: number; wind_speed_10m?: number; weather_code?: number } }>(url);
  const current = result.current;
  if (!current?.time) throw new Error('Weather response was incomplete.');
  return `${place.label}: ${current.temperature_2m ?? 'unknown'}°C, precipitation ${current.precipitation ?? 'unknown'} mm, wind ${current.wind_speed_10m ?? 'unknown'} km/h, weather code ${current.weather_code ?? 'unknown'}; provider time ${current.time}.`;
}

async function osmRoadAndTransit(place: Place): Promise<{ road: string; transit: string }> {
  const query = `[out:json][timeout:12];(way(around:5000,${place.latitude},${place.longitude})[highway][access~"^(no|private)$"];way(around:5000,${place.latitude},${place.longitude})[highway][highway="construction"];node(around:5000,${place.latitude},${place.longitude})[public_transport];node(around:5000,${place.latitude},${place.longitude})[highway="bus_stop"];);out tags;`;
  const result = await getJson<{ elements?: OSMElement[] }>(new URL('https://overpass-api.de/api/interpreter'), {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: query,
  });
  const elements = result.elements ?? [];
  const roads = elements.filter((element) => element.tags?.highway && (element.tags.access === 'no' || element.tags.access === 'private' || element.tags.highway === 'construction'));
  const transit = elements.filter((element) => element.tags?.public_transport || element.tags?.highway === 'bus_stop');
  return {
    road: roads.length > 0
      ? `${roads.length} mapped road restriction/construction feature(s) found within 5 km. This is mapped data, not proof of a current closure.`
      : 'No mapped access restriction or highway construction feature was found within 5 km; this does not prove roads are open.',
    transit: transit.length > 0
      ? `${transit.length} mapped public-transport stop/platform feature(s) found within 5 km; live arrival or disruption status is unavailable.`
      : 'No mapped public-transport stop/platform feature was found within 5 km; live transit status is unavailable.',
  };
}

async function route(origin: Place, destination: Place): Promise<string> {
  const url = new URL(`https://router.project-osrm.org/route/v1/driving/${origin.longitude},${origin.latitude};${destination.longitude},${destination.latitude}`);
  url.search = new URLSearchParams({ overview: 'false' }).toString();
  const result = await getJson<RouteResult>(url);
  const candidate = result.routes?.[0];
  if (result.code !== 'Ok' || !candidate) throw new Error('No route was returned.');
  const km = typeof candidate.distance === 'number' ? (candidate.distance / 1000).toFixed(1) : 'unknown';
  const mins = typeof candidate.duration === 'number' ? Math.round(candidate.duration / 60) : 'unknown';
  return `A mapped driving route is available: approximately ${km} km and ${mins} minutes. OSRM does not provide live traffic or a safety assessment.`;
}

export function extractLocationHints(text: string): { origin?: string; destination?: string; place?: string } {
  const clean = text.replace(/\s+/g, ' ').trim();
  const routeMatch = clean.match(/\bfrom\s+([^.!?;]{2,100}?)\s+to\s+([^.!?;]{2,100}?)(?=[.!?;]|$)/i);
  if (routeMatch) return { origin: routeMatch[1].trim(), destination: routeMatch[2].trim() };
  const placeMatch = clean.match(/\b(?:near|at|in)\s+([^.!?;]{2,100}?)(?=[.!?;]|$)/i);
  const place = placeMatch?.[1]?.trim();
  if (!place || /^\d+(?:\s*(?:am|pm|o'clock))?$/i.test(place) || /^(?:a|the|my|our)\s+(?:meeting|call|work|homework|office work)\b/i.test(place)) return {};
  return { place };
}

async function verifyLiveInputUncached(hints: { origin?: string; destination?: string; place?: string }, cacheKey: string): Promise<LiveContext> {
  const observedAt = new Date().toISOString();
  const checks: LiveContext['checks'] = [];
  const origin = await geocode(hints.origin ?? hints.place!).catch(() => null);
  if (!origin) {
    checks.push({ label: 'Location', status: 'not-found', detail: 'The location phrase could not be geocoded.', source: SOURCE_OPEN_METEO });
    const context = { provider: `${SOURCE_OPEN_METEO} + ${SOURCE_OSM}`, location: hints.origin ?? hints.place!, observedAt, summary: 'Live verification could not resolve the location from the input.', checks };
    liveCache.set(cacheKey, { expiresAt: Date.now() + LIVE_CACHE_TTL_MS, context });
    return context;
  }

  const [weatherResultRaw, mapResultRaw, destinationRaw] = await Promise.allSettled([
    weather(origin),
    osmRoadAndTransit(origin),
    hints.destination ? geocode(hints.destination) : Promise.resolve(null),
  ]);
  const weatherResult = weatherResultRaw.status === 'fulfilled'
    ? { status: 'observed' as const, detail: weatherResultRaw.value }
    : { status: 'unavailable' as const, detail: 'Current weather was unavailable.' };
  checks.push({ label: 'Current weather', ...weatherResult, source: SOURCE_OPEN_METEO });

  const mapResult = mapResultRaw.status === 'fulfilled' ? mapResultRaw.value : null;
  if (mapResult) {
    checks.push({ label: 'Mapped road restrictions', status: 'observed', detail: mapResult.road, source: SOURCE_OSM });
    checks.push({ label: 'Transit map coverage', status: 'observed', detail: mapResult.transit, source: SOURCE_OSM });
  } else {
    checks.push({ label: 'Mapped roads and transit', status: 'unavailable', detail: 'OpenStreetMap map lookup was unavailable.', source: SOURCE_OSM });
  }

  let location = origin.label;
  if (hints.destination) {
    const destination = destinationRaw.status === 'fulfilled' ? destinationRaw.value : null;
    if (!destination) {
      checks.push({ label: 'Route', status: 'not-found', detail: 'The destination could not be geocoded.', source: SOURCE_OPEN_METEO });
      location = `${origin.label} → ${hints.destination}`;
    } else {
      const routeResult = await route(origin, destination).then((detail) => ({ status: 'observed' as const, detail })).catch(() => ({ status: 'unavailable' as const, detail: 'No route was returned by the public routing service.' }));
      checks.push({ label: 'Mapped route', ...routeResult, source: SOURCE_OSRM });
      checks.push({ label: 'Route safety', status: 'not-verified', detail: 'No free source here can establish that the route is safe or currently free of hazards.', source: `${SOURCE_OSRM} + ${SOURCE_OSM}` });
      location = `${origin.label} → ${destination.label}`;
    }
  } else {
    checks.push({ label: 'Route safety', status: 'not-verified', detail: 'No origin and destination pair was found in the input.', source: SOURCE_OSRM });
  }

  const context = {
    provider: `${SOURCE_OPEN_METEO} + ${SOURCE_OSM}${hints.destination ? ` + ${SOURCE_OSRM}` : ''}`,
    location,
    observedAt,
    summary: 'Live context was looked up from the location phrase in the input. Mapped observations are evidence, not guarantees of current conditions.',
    checks,
  };
  liveCache.set(cacheKey, { expiresAt: Date.now() + LIVE_CACHE_TTL_MS, context });
  return context;
}

export async function verifyLiveInput(text: string): Promise<LiveContext | null> {
  const hints = extractLocationHints(text);
  if (!hints.origin && !hints.place) return null;

  const cacheKey = JSON.stringify(hints);
  const cached = liveCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.context;
  liveCache.delete(cacheKey);

  const inFlight = liveInFlight.get(cacheKey);
  if (inFlight) return inFlight;

  const request = Promise.race([
    verifyLiveInputUncached(hints, cacheKey),
    new Promise<LiveContext>((resolve) => setTimeout(() => resolve({
      provider: `${SOURCE_OPEN_METEO} + ${SOURCE_OSM}${hints.destination ? ` + ${SOURCE_OSRM}` : ''}`,
      location: [hints.origin ?? hints.place, hints.destination].filter(Boolean).join(' → '),
      observedAt: new Date().toISOString(),
      summary: 'Live verification timed out before all providers responded. Treat live checks as unavailable.',
      checks: [{ label: 'Live verification', status: 'unavailable' as const, detail: 'The bounded live lookup exceeded 3 seconds.', source: 'Clear timeout' }],
    }), LIVE_LOOKUP_TIMEOUT_MS)),
  ]).finally(() => {
    liveInFlight.delete(cacheKey);
  });
  liveInFlight.set(cacheKey, request);
  return request;
}
