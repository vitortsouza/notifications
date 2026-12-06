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

const CONFIG_KEY = "config";
const BACKUP_KEY = "config:bak";

function parseConfig(raw: string): Config | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return { ...defaultConfig(), ...(parsed as Partial<Config>) };
  } catch {
    return null;
  }
}

export async function loadConfig(kv: KVNamespace): Promise<Config> {
  const raw = await kv.get(CONFIG_KEY);
  if (!raw) return defaultConfig();

  const parsed = parseConfig(raw);
  if (parsed) return parsed;

  console.error("config invalida no KV; tentando backup");
  const bak = await kv.get(BACKUP_KEY);
  if (bak) {
    const fromBackup = parseConfig(bak);
    if (fromBackup) {
      console.warn("config restaurada a partir de config:bak");
      return fromBackup;
    }
  }

  // Preserva o conteudo corrompido para diagnostico antes de qualquer sobrescrita.
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  try {
    await kv.put(`config:corrupt:${stamp}`, raw);
  } catch (e) {
    console.error("falha ao preservar config corrompida", e);
  }
  console.error("backup invalido; usando defaults (config corrompida preservada em config:corrupt:*)");
  return defaultConfig();
}

export async function saveConfig(kv: KVNamespace, c: Config): Promise<void> {
  // Mantem a versao anterior para recuperacao. Nunca sobrescreve um backup
  // valido com conteudo corrompido (caso o load tenha restaurado do backup).
  const previous = await kv.get(CONFIG_KEY);
  if (previous && parseConfig(previous)) await kv.put(BACKUP_KEY, previous);
  await kv.put(CONFIG_KEY, JSON.stringify(c));
}