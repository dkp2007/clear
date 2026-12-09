import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractLocationHints } from '../src/server/liveVerification.js';
import { verifyLiveInput } from '../src/server/liveVerification.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('location hints for bounded live verification', () => {
  it('extracts an origin and destination from route wording', () => {
    expect(extractLocationHints('From Maple Street to Central Station; check the route.')).toEqual({
      origin: 'Maple Street',
      destination: 'Central Station',
    });
  });

  it('extracts a single place from near/in/at wording', () => {
    expect(extractLocationHints('Reports came from near Riverside Park.')).toEqual({
      place: 'Riverside Park',
    });
  });

  it('does not call live providers when no location phrase is present', () => {
    expect(extractLocationHints('My phone battery is low and I need help.')).toEqual({});
  });

  it('deduplicates concurrent verification for the same location hints', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('geocoding-api.open-meteo.com')) {
        const name = new URL(url).searchParams.get('name');
        return new Response(JSON.stringify({ results: [{ name, country: 'Testland', latitude: 1, longitude: 2 }] }), { status: 200 });
      }
      if (url.includes('api.open-meteo.com')) {
        return new Response(JSON.stringify({ current: { time: '2026-12-10T00:00', temperature_2m: 20, precipitation: 0, wind_speed_10m: 4, weather_code: 1 } }), { status: 200 });
      }
      if (url.includes('overpass-api.de')) {
        return new Response(JSON.stringify({ elements: [] }), { status: 200 });
      }
      if (url.includes('router.project-osrm.org')) {
        return new Response(JSON.stringify({ code: 'Ok', routes: [{ distance: 1000, duration: 600 }] }), { status: 200 });
      }
      throw new Error(`Unexpected provider URL: ${url}`);
    });

    const input = 'From Concurrent Origin to Concurrent Destination; check conditions.';
    const [first, second] = await Promise.all([verifyLiveInput(input), verifyLiveInput(input)]);

    expect(first).toEqual(second);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});
