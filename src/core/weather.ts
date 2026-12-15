// Weather from Open-Meteo: free, no account or key. Only the chosen place's coordinates are sent.
import { kvGet, kvSet, type Db } from "./db.ts";
import { fetchText, netProblem } from "./net.ts";

export interface WeatherEndpoints {
  geocode: string;
  forecast: string;
}
export const OPEN_METEO: WeatherEndpoints = { geocode: "https://geocoding-api.open-meteo.com/v1/search", forecast: "https://api.open-meteo.com/v1/forecast" };

export interface Place {
  name: string;
  /** Region and country, to tell same-named places apart. */
  region: string;
  latitude: number;
  longitude: number;
}

export interface Weather {
  place: Place;
  units: "F" | "C";
  fetchedAt: string;
  now: { temp: number; feels: number; text: string; icon: string; wind: number };
  days: { date: string; high: number; low: number; text: string; icon: string; rain: number | null }[];
}

/** What the weather service's condition numbers (WMO codes) mean. */
export function describeCode(code: number, night = false): { text: string; icon: string } {
  if (code === 0) return { text: "Clear", icon: night ? "🌙" : "☀️" };
  if (code === 1) return { text: "Mostly clear", icon: night ? "🌙" : "🌤️" };
  if (code === 2) return { text: "Partly cloudy", icon: "⛅" };
  if (code === 3) return { text: "Cloudy", icon: "☁️" };
  if (code === 45 || code === 48) return { text: "Fog", icon: "🌫️" };
  if (code >= 51 && code <= 57) return { text: code >= 56 ? "Freezing drizzle" : "Drizzle", icon: "🌦️" };
  if (code >= 61 && code <= 67) return { text: code >= 66 ? "Freezing rain" : code === 65 ? "Heavy rain" : code === 61 ? "Light rain" : "Rain", icon: "🌧️" };
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return { text: code === 75 || code === 86 ? "Heavy snow" : "Snow", icon: "🌨️" };
  if (code >= 80 && code <= 82) return { text: code === 82 ? "Heavy showers" : "Showers", icon: "🌦️" };
  if (code >= 95 && code <= 99) return { text: code > 95 ? "Thunderstorm with hail" : "Thunderstorm", icon: "⛈️" };
  return { text: "Unknown", icon: "·" };
}

const CACHE_MINUTES = 30;

export class WeatherService {
  constructor(private db: Db, private endpoints: WeatherEndpoints = OPEN_METEO, private defaultUnits: "F" | "C" = "F") {}

  place(): Place | null {
    try {
      const p = JSON.parse(kvGet(this.db, "weatherPlace") ?? "null");
      return p && Number.isFinite(p.latitude) && Number.isFinite(p.longitude) ? p : null;
    } catch {
      return null;
    }
  }

  units(): "F" | "C" {
    const u = kvGet(this.db, "weatherUnits");
    return u === "F" || u === "C" ? u : this.defaultUnits;
  }

  setUnits(units: unknown): void {
    if (units !== "F" && units !== "C") throw new Error("Units must be F or C.");
    kvSet(this.db, "weatherUnits", units);
    kvSet(this.db, "weatherCache", "");
  }

  setPlace(p: Place | null): void {
    if (p && !(typeof p.name === "string" && Math.abs(Number(p.latitude)) <= 90 && Math.abs(Number(p.longitude)) <= 180)) throw new Error("That place could not be used.");
    kvSet(this.db, "weatherPlace", JSON.stringify(p ? { name: p.name.slice(0, 80), region: String(p.region ?? "").slice(0, 120), latitude: Number(p.latitude), longitude: Number(p.longitude) } : null));
    kvSet(this.db, "weatherCache", "");
  }

  /** Places matching a typed name, for the user to pick from. */
  async search(name: string): Promise<Place[]> {
    const q = name.trim();
    if (q.length < 2) return [];
    try {
      const data = JSON.parse(await fetchText(`${this.endpoints.geocode}?name=${encodeURIComponent(q)}&count=6&language=en&format=json`));
      return (data.results ?? []).map((r: any) => ({ name: r.name, region: [r.admin1, r.country].filter(Boolean).join(", "), latitude: r.latitude, longitude: r.longitude }));
    } catch (e) {
      throw new Error(netProblem(e, "the weather service"));
    }
  }

  /** The weather for the chosen place; null when no place is chosen. Reuses a recent answer. */
  async get(now = new Date(), force = false): Promise<Weather | null> {
    const place = this.place();
    if (!place) return null;
    const units = this.units();
    if (!force) {
      try {
        const cached = JSON.parse(kvGet(this.db, "weatherCache") || "null") as Weather | null;
        if (cached && now.getTime() - new Date(cached.fetchedAt).getTime() < CACHE_MINUTES * 60_000) return cached;
      } catch {}
    }
    const url =
      `${this.endpoints.forecast}?latitude=${place.latitude}&longitude=${place.longitude}` +
      "&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,is_day&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max" +
      `&temperature_unit=${units === "F" ? "fahrenheit" : "celsius"}&wind_speed_unit=${units === "F" ? "mph" : "kmh"}&timezone=auto&forecast_days=5`;
    let data: any;
    try {
      data = JSON.parse(await fetchText(url));
    } catch (e) {
      throw new Error(netProblem(e, "the weather service"));
    }
    if (!data?.current || !data?.daily?.time) throw new Error("The weather service sent something unexpected.");
    const c = data.current;
    const weather: Weather = {
      place,
      units,
      fetchedAt: now.toISOString(),
      now: { temp: Math.round(c.temperature_2m), feels: Math.round(c.apparent_temperature), wind: Math.round(c.wind_speed_10m), ...describeCode(c.weather_code, c.is_day === 0) },
      days: data.daily.time.map((date: string, i: number) => ({
        date,
        high: Math.round(data.daily.temperature_2m_max[i]),
        low: Math.round(data.daily.temperature_2m_min[i]),
        rain: data.daily.precipitation_probability_max?.[i] ?? null,
        ...describeCode(data.daily.weather_code[i]),
      })),
    };
    kvSet(this.db, "weatherCache", JSON.stringify(weather));
    return weather;
  }
}
