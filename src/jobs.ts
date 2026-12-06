import { loadConfig } from "./config";
import { getPrice } from "./rates";
import { fetchWeather } from "./weather";
import { daysUntil, isWeekend, localHour, localDate } from "./subs";
import { tgSend } from "./telegram";
import { loadState, saveState } from "./state";
import type { Config } from "./config";
import type { Env } from "./types";
import { log, errorFields } from "./log";

const MAX_HISTORY = 30;

/** Registra o preco do dia no historico (usado pelo cron e por /quote). */
export function recordHistory(
  state: { history: Record<string, { date: string; value: number }[]> },
  pair: string,
  value: number,
  tz: string,
): void {
  const today = localDate(tz);
  const hist = state.history[pair] ?? [];
  if (!hist.length || hist[hist.length - 1].date !== today) {
    hist.push({ date: today, value });
  } else {
    hist[hist.length - 1].value = value;
  }
  if (hist.length > MAX_HISTORY) hist.splice(0, hist.length - MAX_HISTORY);
  state.history[pair] = hist;
}

function isMuted(cfg: { mutedUntil?: number }): boolean {
  return !!cfg.mutedUntil && Date.now() < cfg.mutedUntil;
}

function isMutedUntil(ts?: number): boolean {
  return !!ts && Date.now() < ts;
}

export function isQuietHours(cfg: Config): boolean {
  if (!cfg.quietEnabled) return false;
  if (cfg.quietStart === cfg.quietEnd) return false;
  const hour = localHour(cfg.timezone);
  if (cfg.quietStart < cfg.quietEnd) return hour >= cfg.quietStart && hour < cfg.quietEnd;
  return hour >= cfg.quietStart || hour < cfg.quietEnd;
}

export function formatPrice(value: number): string {
  const digits = value >= 1000 ? 2 : value >= 1 ? 4 : 8;
  return new Intl.NumberFormat("pt-BR", { maximumFractionDigits: digits }).format(value);
}

/** Variacao percentual na janela recente do historico (ex.: "+1.2% 7d"). */
export function historyVariation(
  history: { date: string; value: number }[] | undefined,
  days = 7,
): string | null {
  if (!history || history.length < 2) return null;
  const window = history.slice(-(days + 1));
  const first = window[0];
  const last = window[window.length - 1];
  if (!first.value) return null;
  const pct = ((last.value - first.value) / first.value) * 100;
  const span = window.length - 1;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}% ${span}d`;
}

function staleNote(ts: number, timezone: string): string {
  const when = new Intl.DateTimeFormat("pt-BR", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(ts));
  return `\n⚠️ fonte indisponível; último valor de ${when}.`;
}

export async function runHourly(env: Env): Promise<void> {
  const cfg = await loadConfig(env.CONFIG);
  if (cfg.paused || !cfg.chatId) return;
  const state = await loadState(env.CONFIG, cfg);
  if (isMuted(cfg)) return;
  if (cfg.weekdaysOnly && isWeekend(cfg.timezone)) return;

  const token = env.TELEGRAM_BOT_TOKEN;
  const today = localDate(cfg.timezone);
  const quiet = isQuietHours(cfg);
  const ratesMuted = isMutedUntil(cfg.muteRatesUntil);
  const weatherMuted = isMutedUntil(cfg.muteWeatherUntil);

  // Coleta cotações em paralelo (evita 1 await sequencial por par).
  const entries = Object.entries(cfg.thresholds);
  const prices = await Promise.all(entries.map(([pair]) => getPrice(env.CONFIG, pair)));

  for (let i = 0; i < entries.length; i++) {
    const [pair, th] = entries[i];
    const price = prices[i];
    if (!price) {
      log("error", "price_unavailable", { pair });
      continue;
    }
    const val = price.value;

    recordHistory(state, pair, val, cfg.timezone);

    const prev = state.lastValue[pair];
    const above = state.above[pair] ?? [];
    const msgs: string[] = [];
    if (prev !== undefined) {
      for (const v of th.up) {
        if (prev <= v && val > v && !above.includes(v)) {
          msgs.push(`📈 ${pair} subiu acima de ${formatPrice(v)}: ${formatPrice(val)}`);
          above.push(v);
        }
      }
      for (const v of th.down) {
        if (prev >= v && val < v) {
          msgs.push(`📉 ${pair} caiu abaixo de ${formatPrice(v)}: ${formatPrice(val)}`);
        }
      }
      // Retorno ao normal: só avisa para limiares "up" que já haviam sido alertados.
      for (const v of [...above]) {
        if (val < v) {
          msgs.push(`ℹ️ ${pair} voltou para abaixo de ${formatPrice(v)}: ${formatPrice(val)}`);
          above.splice(above.indexOf(v), 1);
        }
      }
    }
    state.above[pair] = above;
    state.lastValue[pair] = val;

    if (!msgs.length) continue;
    if (quiet || ratesMuted) continue;

    const now = Date.now();
    const previousCooldown = state.cooldown[pair] ?? 0;
    const cooldownMs = Math.max(0, cfg.cooldownHours) * 60 * 60 * 1000;
    if (cooldownMs > 0 && now - previousCooldown < cooldownMs) {
      log("info", "alert_cooldown", { pair });
      continue;
    }
    state.cooldown[pair] = now;

    const text = msgs.join("\n") + (price.stale ? staleNote(price.ts, cfg.timezone) : "");
    if (!(await tgSend(token, cfg.chatId, text))) {
      state.cooldown[pair] = previousCooldown;
      log("error", "rate_alert_send_failed", { pair });
    }
  }

  // weather
  if (cfg.region) {
    const w = await fetchWeather(cfg.region.lat, cfg.region.lon);
    if (w) {
      if (cfg.rainEnabled && w.rain && !quiet && !weatherMuted && state.lastNotified["weather:rain"] !== today) {
        if (await tgSend(token, cfg.chatId, `🌧️ Chuva prevista hoje (${w.amount.toFixed(1)} mm).`)) {
          state.lastNotified["weather:rain"] = today;
        }
      }
      if (cfg.stormEnabled && w.storm && !quiet && !weatherMuted && state.lastNotified["weather:storm"] !== today) {
        if (await tgSend(token, cfg.chatId, `⛈️ Tempestade prevista hoje (codigo ${w.weatherCode}).`)) {
          state.lastNotified["weather:storm"] = today;
        }
      }
      if (cfg.heavyRainEnabled && w.heavyRain && !quiet && !weatherMuted && state.lastNotified["weather:heavy"] !== today) {
        if (await tgSend(token, cfg.chatId, `🌊 Chuva forte prevista hoje (${w.amount.toFixed(1)} mm).`)) {
          state.lastNotified["weather:heavy"] = today;
        }
      }
      if (cfg.windEnabled && w.wind >= cfg.windThreshold && !quiet && !weatherMuted && state.lastNotified["weather:wind"] !== today) {
        if (await tgSend(token, cfg.chatId, `💨 Vento forte previsto hoje (${w.wind.toFixed(0)} km/h).`)) {
          state.lastNotified["weather:wind"] = today;
        }
      }
    }
  }

  await saveState(env.CONFIG, state);
}

export async function runDaily(env: Env): Promise<void> {
  const cfg = await loadConfig(env.CONFIG);
  if (cfg.paused || !cfg.chatId) return;
  if (isMuted(cfg)) return;
  if (isMutedUntil(cfg.muteRemindersUntil)) return;
  if (cfg.weekdaysOnly && isWeekend(cfg.timezone)) return;
  if (isQuietHours(cfg)) return;

  const targetHour = cfg.dailySummaryEnabled ? cfg.dailySummaryHour : 9;
  if (localHour(cfg.timezone) !== targetHour) return;

  const state = await loadState(env.CONFIG, cfg);
  const token = env.TELEGRAM_BOT_TOKEN;
  const today = localDate(cfg.timezone);
  if (state.lastNotified.daily === today) return;

  const lines: string[] = [];
  for (const s of cfg.subs) {
    const d = daysUntil(s.date, cfg.timezone);
    if (!Number.isFinite(d)) {
      log("error", "invalid_sub_date", { name: s.name, date: s.date });
      continue;
    }
    if (d < 0) lines.push(`❌ ${s.name} expirou há ${-d} dia(s) (${s.date})`);
    else if (d <= 7) lines.push(`⏰ ${s.name} vence em ${d} dia(s) (${s.date})`);
  }
  for (const b of cfg.bills) {
    const d = daysUntil(b.date, cfg.timezone);
    if (!Number.isFinite(d)) {
      log("error", "invalid_bill_date", { name: b.name, date: b.date });
      continue;
    }
    if (d < 0) lines.push(`❌ Conta ${b.name} venceu há ${-d} dia(s) (${b.date})`);
    else if (d <= 7) lines.push(`💳 Conta ${b.name} vence em ${d} dia(s) (${b.date})${b.amount ? " - " + b.amount : ""}`);
  }

  const pairs = Object.keys(cfg.thresholds);
  const quotes = await Promise.all(pairs.map((pair) => getPrice(env.CONFIG, pair)));
  const quoteLines = pairs
    .map((pair, i) => ({ pair, price: quotes[i] }))
    .filter((q) => q.price !== null)
    .map((q) => {
      const change = historyVariation(state.history[q.pair]);
      const suffix = [
        change,
        q.price!.stale ? "defasado" : null,
      ].filter(Boolean).join(", ");
      return `💱 ${q.pair}: ${formatPrice(q.price!.value)}${suffix ? ` (${suffix})` : ""}`;
    });
  if (quoteLines.length) {
    lines.push("");
    lines.push("Cotacoes do dia:");
    lines.push(...quoteLines);
  }

  if (lines.length) {
    const header = cfg.dailySummaryEnabled ? "Resumo diario:" : "Assinaturas:";
    const sent = await tgSend(token, cfg.chatId, header + "\n" + lines.join("\n"));
    if (!sent) {
      log("error", "summary_send_failed", {});
      return;
    }
  }
  state.lastNotified.daily = today;
  await saveState(env.CONFIG, state);
}
