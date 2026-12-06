export type Threshold = {
  up: number[];
  down: number[];
  lastValue?: number;
};

export type Sub = { name: string; date: string };
export type Bill = { name: string; date: string; amount?: number };

export type HistoryEntry = { date: string; value: number };

export type Config = {
  chatId?: number;
  paused: boolean;
  mutedUntil?: number;
  timezone: string;
  weekdaysOnly: boolean;
  region?: { lat: number; lon: number };
  rainEnabled: boolean;
  stormEnabled: boolean;
  heavyRainEnabled: boolean;
  windEnabled: boolean;
  windThreshold: number;
  thresholds: Record<string, Threshold>;
  subs: Sub[];
  bills: Bill[];
  lastWeatherNotifiedDate?: string;
  lastStormNotifiedDate?: string;
  lastWindNotifiedDate?: string;
  lastHeavyRainNotifiedDate?: string;
  dailySummaryEnabled: boolean;
  dailySummaryHour: number;
  lastDailySummaryDate?: string;
  history: Record<string, HistoryEntry[]>;
};

export const defaultConfig = (): Config => ({
  paused: false,
  timezone: "America/Sao_Paulo",
  weekdaysOnly: false,
  rainEnabled: true,
  stormEnabled: true,
  heavyRainEnabled: true,
  windEnabled: false,
  windThreshold: 60,
  thresholds: {},
  subs: [],
  bills: [],
  dailySummaryEnabled: false,
  dailySummaryHour: 9,
  history: {},
});

export async function loadConfig(kv: KVNamespace): Promise<Config> {
  const raw = await kv.get("config");
  if (!raw) return defaultConfig();
  try {
    const c = JSON.parse(raw) as Config;
    return { ...defaultConfig(), ...c };
  } catch {
    return defaultConfig();
  }
}

export async function saveConfig(kv: KVNamespace, c: Config): Promise<void> {
  await kv.put("config", JSON.stringify(c));
}