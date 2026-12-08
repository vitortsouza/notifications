import type { HistoryEntry } from "./config";
import { log, errorFields } from "./log";

export const STATE_KEY = "state";
export const STATE_BACKUP_KEY = "state:bak";
export const HEARTBEAT_KEY = "heartbeat";

/**
 * Estado de execução separado da configuração do usuário.
 * Só o cron (e comandos de leitura/export) escrevem aqui, reduzindo o risco de
 * lost updates do modelo read-modify-write de uma chave única no KV.
 */
export type RuntimeState = {
  /** Último preço observado por par (base do dedup por transição). */
  lastValue: Record<string, number>;
  /** Histórico diário por par (até 30 dias). */
  history: Record<string, HistoryEntry[]>;
  /** Limiares "up" já cruzados e ainda não normalizados, por par. */
  above: Record<string, number[]>;
  /** Timestamp do último alerta de cotação por par (cooldown). */
  cooldown: Record<string, number>;
  /** Dedup diário de clima/resumo: chave lógica -> data local (YYYY-MM-DD). */
  lastNotified: Record<string, string>;
  /** Alertas de cotação retidos durante o silêncio noturno, por par. */
  pendingAlerts: Record<string, string[]>;
  /** Dedupe de ofertas: "fonte:id" -> timestamp em que foi vista. */
  seenDeals: Record<string, number>;
  /** Primeira varredura grava os itens atuais sem enviar (evita flood). */
  dealsBaselineDone: boolean;
  /** Ultima execucao bem-sucedida da checagem de ofertas. */
  lastDealCheck: number;
  /** Ultimo erro observado na checagem de ofertas (vazio = sem erro). */
  lastDealError: string;
  /** Estado por monitor de produto, indexado por watch.id. */
  watchState: Record<string, {
    bestPrice?: number;
    bestSource?: string;
    bestTitle?: string;
    bestUrl?: string;
    lastCheck?: number;
    lastAlertAt?: number;
    lastAlertPrice?: number;
    lastError?: string;
  }>;
};

export const defaultState = (): RuntimeState => ({
  lastValue: {},
  history: {},
  above: {},
  cooldown: {},
  lastNotified: {},
  pendingAlerts: {},
  seenDeals: {},
  dealsBaselineDone: false,
  lastDealCheck: 0,
  lastDealError: "",
  watchState: {},
});

function parseState(raw: string): RuntimeState | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const p = parsed as Partial<RuntimeState>;
    return {
      ...defaultState(),
      ...p,
      lastValue: p.lastValue ?? {},
      history: p.history ?? {},
      above: p.above ?? {},
      cooldown: p.cooldown ?? {},
      lastNotified: p.lastNotified ?? {},
      pendingAlerts: p.pendingAlerts ?? {},
      seenDeals: p.seenDeals ?? {},
      dealsBaselineDone: p.dealsBaselineDone ?? false,
      lastDealCheck: typeof p.lastDealCheck === "number" ? p.lastDealCheck : 0,
      lastDealError: typeof p.lastDealError === "string" ? p.lastDealError : "",
      watchState: p.watchState ?? {},
    };
  } catch {
    return null;
  }
}

/**
 * Carrega o estado. Na primeira execução após a migração, semeia a partir dos
 * campos legados que viviam dentro de `config` (history, lastValue, last*Date).
 */
export async function loadState(kv: KVNamespace, legacy?: unknown): Promise<RuntimeState> {
  const raw = await kv.get(STATE_KEY);
  if (raw) {
    const parsed = parseState(raw);
    if (parsed) return parsed;
    log("error", "state_invalid", {});
    const backup = await kv.get(STATE_BACKUP_KEY);
    if (backup) {
      const fromBackup = parseState(backup);
      if (fromBackup) {
        log("warn", "state_restored", {});
        return fromBackup;
      }
    }
  }

  const state = defaultState();
  const c = (legacy ?? {}) as {
    history?: Record<string, HistoryEntry[]>;
    thresholds?: Record<string, { lastValue?: number }>;
    lastWeatherNotifiedDate?: string;
    lastStormNotifiedDate?: string;
    lastHeavyRainNotifiedDate?: string;
    lastWindNotifiedDate?: string;
    lastDailySummaryDate?: string;
  };
  if (c.history) state.history = c.history;
  if (c.thresholds) {
    for (const [pair, th] of Object.entries(c.thresholds)) {
      if (th?.lastValue !== undefined) state.lastValue[pair] = th.lastValue;
    }
  }
  const legacyNotified: Record<string, string | undefined> = {
    "weather:rain": c.lastWeatherNotifiedDate,
    "weather:storm": c.lastStormNotifiedDate,
    "weather:heavy": c.lastHeavyRainNotifiedDate,
    "weather:wind": c.lastWindNotifiedDate,
    daily: c.lastDailySummaryDate,
  };
  for (const [key, date] of Object.entries(legacyNotified)) {
    if (date) state.lastNotified[key] = date;
  }
  return state;
}

export async function saveState(kv: KVNamespace, state: RuntimeState): Promise<void> {
  const previous = await kv.get(STATE_KEY);
  if (previous && parseState(previous)) await kv.put(STATE_BACKUP_KEY, previous);
  await kv.put(STATE_KEY, JSON.stringify(state));
}
