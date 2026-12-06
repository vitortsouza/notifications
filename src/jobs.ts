import { loadConfig, saveConfig } from "./config";
import { fetchPrice } from "./rates";
import { fetchWeather } from "./weather";
import { daysUntil, isWeekend, localHour, localDate } from "./subs";
import { tgSend } from "./telegram";
import type { Env } from "./types";

function isMuted(cfg: { mutedUntil?: number }): boolean {
  return !!cfg.mutedUntil && Date.now() < cfg.mutedUntil;
}

export async function runHourly(env: Env): Promise<void> {
  const cfg = await loadConfig(env.CONFIG);
  if (cfg.paused || !cfg.chatId) return;
  if (isMuted(cfg)) return;
  if (cfg.weekdaysOnly && isWeekend(cfg.timezone)) return;
  const token = env.TELEGRAM_BOT_TOKEN;

  // currency/crypto thresholds (transition-based dedup) + history
  for (const [pair, th] of Object.entries(cfg.thresholds)) {
    try {
      const val = await fetchPrice(pair);
      if (val === null) continue;
      // history
      const today = localDate(cfg.timezone);
      const hist = cfg.history[pair] ?? [];
      if (!hist.length || hist[hist.length - 1].date !== today) {
        hist.push({ date: today, value: val });
      } else {
        hist[hist.length - 1].value = val;
      }
      if (hist.length > 30) hist.splice(0, hist.length - 30);
      cfg.history[pair] = hist;

      const prev = th.lastValue;
      const msgs: string[] = [];
      if (prev !== undefined) {
        for (const v of th.up) {
          if (prev <= v && val > v) msgs.push(`📈 ${pair} subiu acima de ${v}: ${val.toFixed(4)}`);
        }
        for (const v of th.down) {
          if (prev >= v && val < v) msgs.push(`📉 ${pair} caiu abaixo de ${v}: ${val.toFixed(4)}`);
        }
      }
      th.lastValue = val;
      if (msgs.length && !(await tgSend(token, cfg.chatId, msgs.join("\n")))) {
        console.error("falha ao enviar alerta de cotacao", pair);
      }
    } catch (e) {
      console.error("erro ao processar par", pair, e);
    }
  }

  // weather
  if (cfg.region) {
    const w = await fetchWeather(cfg.region.lat, cfg.region.lon);
    if (w) {
      const today = localDate(cfg.timezone);
      // rain (any)
      if (cfg.rainEnabled && w.rain) {
        if (cfg.lastWeatherNotifiedDate !== today) {
          if (await tgSend(token, cfg.chatId, `🌧️ Chuva prevista hoje (${w.amount.toFixed(1)} mm).`)) {
            cfg.lastWeatherNotifiedDate = today;
          }
        }
      }
      // storm
      if (cfg.stormEnabled && w.storm) {
        if (cfg.lastStormNotifiedDate !== today) {
          if (await tgSend(token, cfg.chatId, `⛈️ Tempestade prevista hoje (codigo ${w.weatherCode}).`)) {
            cfg.lastStormNotifiedDate = today;
          }
        }
      }
      // heavy rain
      if (cfg.heavyRainEnabled && w.heavyRain) {
        if (cfg.lastHeavyRainNotifiedDate !== today) {
          if (await tgSend(token, cfg.chatId, `🌊 Chuva forte prevista hoje (${w.amount.toFixed(1)} mm).`)) {
            cfg.lastHeavyRainNotifiedDate = today;
          }
        }
      }
      // wind
      if (cfg.windEnabled && w.wind >= cfg.windThreshold) {
        if (cfg.lastWindNotifiedDate !== today) {
          if (await tgSend(token, cfg.chatId, `💨 Vento forte previsto hoje (${w.wind.toFixed(0)} km/h).`)) {
            cfg.lastWindNotifiedDate = today;
          }
        }
      }
    }
  }

  await saveConfig(env.CONFIG, cfg);
}

export async function runDaily(env: Env): Promise<void> {
  const cfg = await loadConfig(env.CONFIG);
  if (cfg.paused || !cfg.chatId) return;
  if (isMuted(cfg)) return;
  if (cfg.weekdaysOnly && isWeekend(cfg.timezone)) return;

  const targetHour = cfg.dailySummaryEnabled ? cfg.dailySummaryHour : 9;
  if (localHour(cfg.timezone) !== targetHour) return;

  const token = env.TELEGRAM_BOT_TOKEN;
  const today = localDate(cfg.timezone);
  if (cfg.dailySummaryEnabled && cfg.lastDailySummaryDate === today) return;
  // for non-summary mode, avoid duplicate daily subs spam? keep as before (no dedup previously). Add dedup anyway.
  if (!cfg.dailySummaryEnabled && cfg.lastDailySummaryDate === today) return;

  const lines: string[] = [];
  for (const s of cfg.subs) {
    const d = daysUntil(s.date, cfg.timezone);
    if (!Number.isFinite(d)) {
      console.error("data invalida em assinatura", s.name, s.date);
      continue;
    }
    if (d < 0) lines.push(`❌ ${s.name} expirou há ${-d} dia(s) (${s.date})`);
    else if (d <= 7) lines.push(`⏰ ${s.name} vence em ${d} dia(s) (${s.date})`);
  }
  for (const b of cfg.bills) {
    const d = daysUntil(b.date, cfg.timezone);
    if (!Number.isFinite(d)) {
      console.error("data invalida em conta", b.name, b.date);
      continue;
    }
    if (d < 0) lines.push(`❌ Conta ${b.name} venceu há ${-d} dia(s) (${b.date})`);
    else if (d <= 7) lines.push(`💳 Conta ${b.name} vence em ${d} dia(s) (${b.date})${b.amount ? " - " + b.amount : ""}`);
  }

  // daily quotes for configured pairs
  const quoteLines: string[] = [];
  for (const pair of Object.keys(cfg.thresholds)) {
    const v = await fetchPrice(pair);
    if (v !== null) quoteLines.push(`💱 ${pair}: ${v.toFixed(4)}`);
  }
  if (quoteLines.length) {
    lines.push("");
    lines.push("Cotacoes do dia:");
    lines.push(...quoteLines);
  }

  if (lines.length) {
    const header = cfg.dailySummaryEnabled ? "Resumo diario:" : "Assinaturas:";
    const sent = await tgSend(token, cfg.chatId, header + "\n" + lines.join("\n"));
    if (!sent) {
      console.error("falha ao enviar resumo/assinaturas; tentara novamente na proxima execucao");
      return;
    }
  }
  cfg.lastDailySummaryDate = today;
  await saveConfig(env.CONFIG, cfg);
}