export interface LiveWeatherContext {
  provider: 'Open-Meteo';
  location: string;
  observedAt: string;
  summary: string;
}

interface GeocodeResult {
  name?: string;
  country?: string;
  latitude?: number;
  longitude?: number;
}

interface WeatherResponse {
  current?: {
    time?: string;
    temperature_2m?: number;
    relative_humidity_2m?: number;
    precipitation?: number;
    wind_speed_10m?: number;
    weather_code?: number;
  };
}

const WEATHER_LABELS: Record<number, string> = {
  0: 'clear sky',
  1: 'mainly clear',
  2: 'partly cloudy',
  3: 'overcast',
  45: 'foggy',
  48: 'rime fog',
  51: 'light drizzle',
  53: 'drizzle',
  55: 'heavy drizzle',
  61: 'light rain',
  63: 'rain',
  65: 'heavy rain',
  71: 'light snow',
  73: 'snow',
  75: 'heavy snow',
  80: 'light rain showers',
  81: 'rain showers',
  82: 'heavy rain showers',
  95: 'thunderstorm',
  96: 'thunderstorm with hail',
  99: 'severe thunderstorm with hail',
};

async function getJson<T>(url: URL): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json', 'User-Agent': 'Clear/1.0 live-weather-context' },
    });
    if (!response.ok) throw new Error(`Live weather provider returned ${response.status}.`);
    return (await response.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchLiveWeather(location: string): Promise<LiveWeatherContext> {
  const geocodeUrl = new URL('https://geocoding-api.open-meteo.com/v1/search');
  geocodeUrl.search = new URLSearchParams({ name: location, count: '1', language: 'en', format: 'json' }).toString();
  const geocode = await getJson<{ results?: GeocodeResult[] }>(geocodeUrl);
  const place = geocode.results?.[0];
  if (!place || typeof place.latitude !== 'number' || typeof place.longitude !== 'number') {
    throw new Error('Location could not be found.');
  }

  const weatherUrl = new URL('https://api.open-meteo.com/v1/forecast');
  weatherUrl.search = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    current: 'temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m,weather_code',
    timezone: 'auto',
  }).toString();
  const weather = await getJson<WeatherResponse>(weatherUrl);
  const current = weather.current;
  if (!current || typeof current.time !== 'string') throw new Error('Live weather data was incomplete.');

  const placeName = [place.name, place.country].filter(Boolean).join(', ') || location;
  const label = WEATHER_LABELS[current.weather_code ?? -1] ?? 'current conditions';
  const parts = [
    `${label}; ${current.temperature_2m ?? 'unknown'}°C`,
    `humidity ${current.relative_humidity_2m ?? 'unknown'}%`,
    `precipitation ${current.precipitation ?? 'unknown'} mm`,
    `wind ${current.wind_speed_10m ?? 'unknown'} km/h`,
  ];

  return {
    provider: 'Open-Meteo',
    location: placeName,
    observedAt: new Date().toISOString(),
    summary: `Live weather for ${placeName}: ${parts.join('; ')}. Provider observation time: ${current.time}.`,
  };
}
