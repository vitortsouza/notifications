import { loadConfig } from "./config";
import { getPrice } from "./rates";
import { fetchWeather } from "./weather";
import { daysUntil, isWeekend, localHour, localDate } from "./subs";
import { tgSend } from "./telegram";
import { loadState, saveState } from "./state";
import { runDealAlerts } from "./deals";
import { runWatches } from "./watch";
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

  // Entrega o que ficou retido durante o silencio noturno.
  if (!quiet && !ratesMuted) {
    const pending = Object.values(state.pendingAlerts).flat();
    if (pending.length) {
      const text = "Alertas acumulados (silencio noturno):\n" + pending.join("\n");
      if (await tgSend(token, cfg.chatId, text)) {
        state.pendingAlerts = {};
      } else {
        log("error", "pending_alerts_send_failed", {});
      }
    }
  }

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
    if (ratesMuted) continue;
    if (quiet) {
      // Silencio noturno: retem o alerta para entregar ao fim da janela.
      const pending = state.pendingAlerts[pair] ?? [];
      for (const m of msgs) if (!pending.includes(m)) pending.push(m);
      if (pending.length > 20) pending.splice(0, pending.length - 20);
      state.pendingAlerts[pair] = pending;
      continue;
    }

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

  // weather: todos os alertas do ciclo em uma unica mensagem.
  if (cfg.region && !quiet && !weatherMuted) {
    const w = await fetchWeather(cfg.region.lat, cfg.region.lon);
    if (w) {
      const lines: string[] = [];
      const notified: string[] = [];
      const add = (enabled: boolean, active: boolean, key: string, line: string) => {
        if (!enabled || !active || state.lastNotified[key] === today) return;
        lines.push(line);
        notified.push(key);
      };
      add(cfg.rainEnabled, w.rain, "weather:rain", `🌧️ Chuva prevista hoje (${w.amount.toFixed(1)} mm).`);
      add(cfg.stormEnabled, w.storm, "weather:storm", `⛈️ Tempestade prevista hoje (codigo ${w.weatherCode}).`);
      add(cfg.heavyRainEnabled, w.heavyRain, "weather:heavy", `🌊 Chuva forte prevista hoje (${w.amount.toFixed(1)} mm).`);
      add(cfg.windEnabled, w.wind >= cfg.windThreshold, "weather:wind", `💨 Vento forte previsto hoje (${w.wind.toFixed(0)} km/h).`);
      if (lines.length) {
        if (await tgSend(token, cfg.chatId, lines.join("\n"))) {
          for (const key of notified) state.lastNotified[key] = today;
        } else {
          log("error", "weather_alert_send_failed", { count: lines.length });
        }
      }
    }
  }

  if (!quiet) {
    try {
      await runDealAlerts(env, cfg, state);
    } catch (e) {
      log("error", "deal_alerts_failed", errorFields(e));
    }
    try {
      await runWatches(env, cfg, state);
    } catch (e) {
      log("error", "watches_failed", errorFields(e));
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

  const subLines: string[] = [];
  for (const s of cfg.subs) {
    const d = daysUntil(s.date, cfg.timezone);
    if (!Number.isFinite(d)) {
      log("error", "invalid_sub_date", { name: s.name, date: s.date });
      continue;
    }
    if (d < 0) subLines.push(`❌ ${s.name} expirou há ${-d} dia(s) (${s.date})`);
    else if (d <= cfg.remindDays) subLines.push(`⏰ ${s.name} vence em ${d} dia(s) (${s.date})`);
  }
  for (const b of cfg.bills) {
    const d = daysUntil(b.date, cfg.timezone);
    if (!Number.isFinite(d)) {
      log("error", "invalid_bill_date", { name: b.name, date: b.date });
      continue;
    }
    if (d < 0) subLines.push(`❌ Conta ${b.name} venceu há ${-d} dia(s) (${b.date})`);
    else if (d <= cfg.remindDays) subLines.push(`💳 Conta ${b.name} vence em ${d} dia(s) (${b.date})${b.amount ? " - " + b.amount : ""}`);
  }

  // Cotações só fazem parte do resumo diário (quando ele está ligado).
  let quoteLines: string[] = [];
  if (cfg.dailySummaryEnabled) {
    const pairs = Object.keys(cfg.thresholds);
    const quotes = await Promise.all(pairs.map((pair) => getPrice(env.CONFIG, pair)));
    quoteLines = pairs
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
  }

  let text = "";
  if (cfg.dailySummaryEnabled) {
    const lines: string[] = [];
    if (subLines.length) lines.push("Assinaturas/contas:", ...subLines);
    if (quoteLines.length) {
      if (lines.length) lines.push("");
      lines.push("Cotacoes do dia:", ...quoteLines);
    }
    if (lines.length) text = "Resumo diario:\n" + lines.join("\n");
  } else if (subLines.length) {
    text = "Lembretes:\n" + subLines.join("\n");
  }

  if (text) {
    if (!(await tgSend(token, cfg.chatId, text))) {
      log("error", "summary_send_failed", {});
      return;
    }
  }
  state.lastNotified.daily = today;
  await saveState(env.CONFIG, state);
}

/** Resumo semanal (domingo) com variacao 7d e vencimentos da semana. */
export async function runWeekly(env: Env): Promise<void> {
  const cfg = await loadConfig(env.CONFIG);
  if (cfg.paused || !cfg.chatId) return;
  if (!cfg.weeklySummaryEnabled) return;
  if (isMuted(cfg)) return;
  if (isMutedUntil(cfg.muteRemindersUntil)) return;
  if (isQuietHours(cfg)) return;
  if (localHour(cfg.timezone) !== cfg.weeklySummaryHour) return;
  const weekday = new Intl.DateTimeFormat("en-US", {
    timeZone: cfg.timezone,
    weekday: "short",
  }).format(new Date());
  if (weekday !== "Sun") return;

  const state = await loadState(env.CONFIG, cfg);
  const today = localDate(cfg.timezone);
  if (state.lastNotified.weekly === today) return;

  const lines: string[] = [];
  const pairs = Object.keys(cfg.thresholds);
  const quotes = await Promise.all(pairs.map((pair) => getPrice(env.CONFIG, pair)));
  for (let i = 0; i < pairs.length; i++) {
    const price = quotes[i];
    if (!price) continue;
    const change = historyVariation(state.history[pairs[i]], 7);
    lines.push(`💱 ${pairs[i]}: ${formatPrice(price.value)}${change ? ` (${change})` : ""}`);
  }

  const due: string[] = [];
  for (const s of cfg.subs) {
    const d = daysUntil(s.date, cfg.timezone);
    if (Number.isFinite(d) && d >= 0 && d <= 7) due.push(`⏰ ${s.name} em ${d} dia(s) (${s.date})`);
  }
  for (const b of cfg.bills) {
    const d = daysUntil(b.date, cfg.timezone);
    if (Number.isFinite(d) && d >= 0 && d <= 7) {
      due.push(`💳 Conta ${b.name} em ${d} dia(s) (${b.date})${b.amount ? " - " + b.amount : ""}`);
    }
  }
  if (due.length) {
    if (lines.length) lines.push("");
    lines.push("Vencimentos da semana:", ...due);
  }

  if (lines.length) {
    const text = "Resumo semanal:\n" + lines.join("\n");
    if (!(await tgSend(env.TELEGRAM_BOT_TOKEN, cfg.chatId, text))) {
      log("error", "weekly_summary_send_failed", {});
      return;
    }
  }
  state.lastNotified.weekly = today;
  await saveState(env.CONFIG, state);
}
