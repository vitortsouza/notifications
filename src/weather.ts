export type WeatherInfo = {
  rain: boolean;
  amount: number;
  storm: boolean;
  heavyRain: boolean;
  wind: number;
  weatherCode: number;
};

export async function fetchWeather(
  lat: number,
  lon: number,
): Promise<WeatherInfo | null> {
  try {
    const res = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=precipitation_sum,weathercode,windspeed_10m_max&timezone=auto&forecast_days=1`,
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      daily?: {
        precipitation_sum?: number[];
        weathercode?: number[];
        windspeed_10m_max?: number[];
      };
    };
    const amt = data.daily?.precipitation_sum?.[0] ?? 0;
    const code = data.daily?.weathercode?.[0] ?? 0;
    const wind = data.daily?.windspeed_10m_max?.[0] ?? 0;
    // storm: thunderstorm codes 95,96,99 (and >=95)
    const storm = code >= 95;
    const heavyRain = amt >= 30;
    return {
      rain: amt > 0.1,
      amount: amt,
      storm,
      heavyRain,
      wind,
      weatherCode: code,
    };
  } catch {
    return null;
  }
}

// backward compat
export async function fetchRainToday(lat: number, lon: number) {
  const w = await fetchWeather(lat, lon);
  if (!w) return null;
  return { rain: w.rain, amount: w.amount };
}