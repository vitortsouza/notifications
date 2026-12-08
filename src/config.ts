import { log, errorFields } from "./log";
export type Threshold = {
  up: number[];
  down: number[];
};

export type Sub = { name: string; date: string };
export type Bill = { name: string; date: string; amount?: number };

export type HistoryEntry = { date: string; value: number };

export type ProductSource = "pelando" | "buscape";

export type ProductWatch = {
  id: string;
  name: string;
  query: string;
  target: number;
  sources: ProductSource[];
  enabled: boolean;
};

export type Config = {
  chatId?: number;
  paused: boolean;
  mutedUntil?: number;
  muteRatesUntil?: number;
  muteWeatherUntil?: number;
  muteRemindersUntil?: number;
  muteFreebiesUntil?: number;
  muteCouponsUntil?: number;
  muteProductsUntil?: number;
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
  dailySummaryEnabled: boolean;
  dailySummaryHour: number;
  quietEnabled: boolean;
  quietStart: number;
  quietEnd: number;
  cooldownHours: number;
  /** Antecedencia (dias) dos lembretes de assinaturas/contas. */
  remindDays: number;
  weeklySummaryEnabled: boolean;
  weeklySummaryHour: number;
  /** Alertas de itens gratuitos do Pelando (desligado por padrao). */
  freebiesEnabled: boolean;
  /** Alertas de cupons do Pelando (desligado por padrao). */
  couponsEnabled: boolean;
  /** Slugs de lojas aceitos nos cupons; vazio aceita todas. */
  couponStores: string[];
  /** Temperatura minima para cupons; 0 aceita todos. */
  couponMinTemperature: number;
  /** Monitores de preco por produto (Pelando/Buscape). */
  productWatches: ProductWatch[];
  /** Intervalo minimo em horas entre checagens do mesmo watch. */
  watchCheckHours: number;
  /** Marca a migracao que liga o silencio noturno em configs antigas. */
  quietMigrated?: boolean;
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
  quietEnabled: true,
  quietStart: 22,
  quietEnd: 7,
  cooldownHours: 6,
  remindDays: 7,
  weeklySummaryEnabled: false,
  weeklySummaryHour: 18,
  freebiesEnabled: false,
  couponsEnabled: false,
  couponStores: [],
  couponMinTemperature: 0,
  productWatches: [],
  watchCheckHours: 3,
  quietMigrated: true,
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
  if (parsed) {
    // Migracao unica: configs antigas tinham silencio noturno desligado por
    // padrao, o que gerava alertas de madrugada. Liga 22h-07h uma unica vez.
    let migrated = true;
    try {
      migrated = (JSON.parse(raw) as { quietMigrated?: boolean }).quietMigrated === true;
    } catch {
      migrated = true;
    }
    if (!migrated) {
      parsed.quietEnabled = true;
      parsed.quietStart = 22;
      parsed.quietEnd = 7;
      parsed.quietMigrated = true;
      try {
        await saveConfig(kv, parsed);
        log("info", "quiet_migration_applied", {});
      } catch (e) {
        log("error", "quiet_migration_failed", errorFields(e));
      }
    }
    return parsed;
  }

  log("error", "config_invalid", {});
  const bak = await kv.get(BACKUP_KEY);
  if (bak) {
    const fromBackup = parseConfig(bak);
    if (fromBackup) {
      log("warn", "config_restored", {});
      return fromBackup;
    }
  }

  // Preserva o conteudo corrompido para diagnostico antes de qualquer sobrescrita.
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  try {
    await kv.put(`config:corrupt:${stamp}`, raw);
  } catch (e) {
    log("error", "config_corrupt_preserve_failed", errorFields(e));
  }
  log("error", "config_backup_invalid", {});
  return defaultConfig();
}

export async function saveConfig(kv: KVNamespace, c: Config): Promise<void> {
  // Mantem a versao anterior para recuperacao. Nunca sobrescreve um backup
  // valido com conteudo corrompido (caso o load tenha restaurado do backup).
  const previous = await kv.get(CONFIG_KEY);
  if (previous && parseConfig(previous)) await kv.put(BACKUP_KEY, previous);
  await kv.put(CONFIG_KEY, JSON.stringify(c));
}

function isHour(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 23;
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const t = Date.parse(value + "T00:00:00Z");
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === value;
}

function positiveNumbers(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.filter((n): n is number => typeof n === "number" && Number.isFinite(n) && n > 0);
}

/**
 * Valida e normaliza um JSON vindo de /restore. Ignora campos desconhecidos e
 * nunca aceita `chatId` do payload (o dono e sempre o chat atual).
 */
export function sanitizeConfig(input: unknown, chatId: number): Config {
  const base = defaultConfig();
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ...base, chatId };
  const c = input as Record<string, unknown>;
  const asBool = (key: string, fallback: boolean): boolean =>
    typeof c[key] === "boolean" ? (c[key] as boolean) : fallback;

  const cfg: Config = {
    chatId,
    paused: asBool("paused", base.paused),
    timezone: typeof c.timezone === "string" && c.timezone.trim() ? c.timezone.trim() : base.timezone,
    weekdaysOnly: asBool("weekdaysOnly", base.weekdaysOnly),
    rainEnabled: asBool("rainEnabled", base.rainEnabled),
    stormEnabled: asBool("stormEnabled", base.stormEnabled),
    heavyRainEnabled: asBool("heavyRainEnabled", base.heavyRainEnabled),
    windEnabled: asBool("windEnabled", base.windEnabled),
    windThreshold:
      typeof c.windThreshold === "number" && Number.isFinite(c.windThreshold) && c.windThreshold > 0
        ? c.windThreshold
        : base.windThreshold,
    thresholds: {},
    subs: [],
    bills: [],
    dailySummaryEnabled: asBool("dailySummaryEnabled", base.dailySummaryEnabled),
    dailySummaryHour: isHour(c.dailySummaryHour) ? c.dailySummaryHour : base.dailySummaryHour,
    quietEnabled: asBool("quietEnabled", base.quietEnabled),
    quietStart: isHour(c.quietStart) ? c.quietStart : base.quietStart,
    quietEnd: isHour(c.quietEnd) ? c.quietEnd : base.quietEnd,
    cooldownHours:
      typeof c.cooldownHours === "number" && Number.isInteger(c.cooldownHours) && c.cooldownHours >= 0 && c.cooldownHours <= 168
        ? c.cooldownHours
        : base.cooldownHours,
    remindDays:
      typeof c.remindDays === "number" && Number.isInteger(c.remindDays) && c.remindDays >= 0 && c.remindDays <= 30
        ? c.remindDays
        : base.remindDays,
    weeklySummaryEnabled: asBool("weeklySummaryEnabled", base.weeklySummaryEnabled),
    weeklySummaryHour: isHour(c.weeklySummaryHour) ? c.weeklySummaryHour : base.weeklySummaryHour,
    freebiesEnabled: asBool("freebiesEnabled", base.freebiesEnabled),
    couponsEnabled: asBool("couponsEnabled", base.couponsEnabled),
    couponStores: Array.isArray(c.couponStores)
      ? c.couponStores
          .filter((s): s is string => typeof s === "string")
          .map((s) => s.trim().toLowerCase())
          .filter((s) => /^[a-z0-9.-]+$/.test(s))
          .slice(0, 20)
      : base.couponStores,
    couponMinTemperature:
      typeof c.couponMinTemperature === "number" && Number.isFinite(c.couponMinTemperature) &&
      c.couponMinTemperature >= 0 && c.couponMinTemperature <= 10000
        ? c.couponMinTemperature
        : base.couponMinTemperature,
    productWatches: [],
    watchCheckHours:
      typeof c.watchCheckHours === "number" && Number.isInteger(c.watchCheckHours) &&
      c.watchCheckHours >= 1 && c.watchCheckHours <= 24
        ? c.watchCheckHours
        : base.watchCheckHours,
    quietMigrated: true,
  };

  if (typeof c.mutedUntil === "number" && Number.isFinite(c.mutedUntil)) {
    cfg.mutedUntil = c.mutedUntil;
  }
  if (c.region && typeof c.region === "object") {
    const r = c.region as Record<string, unknown>;
    const lat = r.lat, lon = r.lon;
    if (
      typeof lat === "number" && Number.isFinite(lat) && lat >= -90 && lat <= 90 &&
      typeof lon === "number" && Number.isFinite(lon) && lon >= -180 && lon <= 180
    ) {
      cfg.region = { lat, lon };
    }
  }
  if (c.thresholds && typeof c.thresholds === "object") {
    for (const [pair, raw] of Object.entries(c.thresholds as Record<string, unknown>)) {
      if (!raw || typeof raw !== "object") continue;
      const th = raw as Record<string, unknown>;
      const up = positiveNumbers(th.up);
      const down = positiveNumbers(th.down);
      if (up.length || down.length) cfg.thresholds[pair.toUpperCase()] = { up, down };
    }
  }
  if (Array.isArray(c.subs)) {
    for (const raw of c.subs) {
      if (!raw || typeof raw !== "object") continue;
      const s = raw as Record<string, unknown>;
      if (typeof s.name === "string" && s.name.trim() && isIsoDate(s.date)) {
        cfg.subs.push({ name: s.name.trim(), date: s.date });
      }
    }
  }
  if (Array.isArray(c.bills)) {
    for (const raw of c.bills) {
      if (!raw || typeof raw !== "object") continue;
      const b = raw as Record<string, unknown>;
      if (typeof b.name === "string" && b.name.trim() && isIsoDate(b.date)) {
        const bill: Bill = { name: b.name.trim(), date: b.date };
        if (typeof b.amount === "number" && Number.isFinite(b.amount) && b.amount >= 0) bill.amount = b.amount;
        cfg.bills.push(bill);
      }
    }
  }
  if (Array.isArray(c.productWatches)) {
    for (const raw of c.productWatches.slice(0, 10)) {
      if (!raw || typeof raw !== "object") continue;
      const w = raw as Record<string, unknown>;
      const id = typeof w.id === "string" ? w.id.trim().toLowerCase() : "";
      const name = typeof w.name === "string" ? w.name.trim() : "";
      const query = typeof w.query === "string" ? w.query.trim() : "";
      const target = w.target;
      if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(id) || !name || !query) continue;
      if (typeof target !== "number" || !Number.isFinite(target) || target <= 0 || target > 1e9) continue;
      const sources = Array.isArray(w.sources)
        ? [...new Set(w.sources.filter((s): s is ProductSource => s === "pelando" || s === "buscape"))]
        : [];
      cfg.productWatches.push({
        id,
        name,
        query,
        target,
        sources: sources.length ? sources : ["pelando", "buscape"],
        enabled: typeof w.enabled === "boolean" ? w.enabled : true,
      });
    }
  }
  for (const key of [
    "mutedUntil",
    "muteRatesUntil",
    "muteWeatherUntil",
    "muteRemindersUntil",
    "muteFreebiesUntil",
    "muteCouponsUntil",
    "muteProductsUntil",
  ] as const) {
    const value = c[key];
    if (typeof value === "number" && Number.isFinite(value)) cfg[key] = value;
  }
  return cfg;
}