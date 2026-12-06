import type { HistoryEntry } from "./config";

export const STATE_KEY = "state";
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
};

export const defaultState = (): RuntimeState => ({
  lastValue: {},
  history: {},
  above: {},
  cooldown: {},
  lastNotified: {},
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
    console.error("state invalido no KV; reiniciando estado");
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
  await kv.put(STATE_KEY, JSON.stringify(state));
}
