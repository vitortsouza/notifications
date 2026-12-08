import { loadConfig, saveConfig, sanitizeConfig, type Config, type ProductSource, type ProductWatch } from "./config";
import { tgSend, tgSendKeyboard, tgEditMessage, tgAnswerCallback, type InlineKeyboard } from "./telegram";
import { runHourly, runDaily, runWeekly, formatPrice, historyVariation, recordHistory } from "./jobs";
import { loadState, saveState } from "./state";
import { SUPPORTED_FIAT, SUPPORTED_CRYPTO, isSupportedPair, getPrice, normalizePair } from "./rates";
import { fetchWeather } from "./weather";
import { fetchPelandoDeals, formatDealMessage } from "./deals";
import { fetchWatchDealsDetailed } from "./watch";
import { daysUntil, parseDate, localDate } from "./subs";
import type { Env, TelegramUpdate } from "./types";
import { log, errorFields } from "./log";

export { Env };

const README_URL = "https://github.com/vitortsouza/notifications/blob/main/README.md";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function toggleKeyboard(cfg: Config): InlineKeyboard {
  const mark = (on: boolean) => (on ? "✅" : "⬜");
  return [
    [{ text: cfg.paused ? "▶️ Retomar" : "⏸ Pausar", callback_data: cfg.paused ? "cb:resume" : "cb:pause" }],
    [
      { text: `${mark(cfg.rainEnabled)} Chuva`, callback_data: "cb:rain" },
      { text: `${mark(cfg.stormEnabled)} Tempestade`, callback_data: "cb:storm" },
    ],
    [
      { text: `${mark(cfg.heavyRainEnabled)} Chuva forte`, callback_data: "cb:heavy" },
      { text: `${mark(cfg.windEnabled)} Vento`, callback_data: "cb:wind" },
    ],
    [{ text: `${mark(cfg.dailySummaryEnabled)} Resumo diario`, callback_data: "cb:daily" }],
    [
      { text: `${mark(cfg.quietEnabled)} Silencio ${cfg.quietStart}h-${cfg.quietEnd}h`, callback_data: "cb:quiet" },
      { text: `${mark(cfg.weeklySummaryEnabled)} Resumo semanal`, callback_data: "cb:weekly" },
    ],
    [
      { text: `${mark(cfg.freebiesEnabled)} Gratis`, callback_data: "cb:freebies" },
      { text: `${mark(cfg.couponsEnabled)} Cupons`, callback_data: "cb:coupons" },
    ],
    [{ text: "📖 Documentacao e exemplos", url: README_URL }],
  ];
}

function toggleText(cfg: Config): string {
  return [
    "⚙️ Ajustes rapidos",
    `Pausado: ${cfg.paused ? "sim" : "nao"} | Dias uteis: ${cfg.weekdaysOnly ? "sim" : "nao"}`,
    `Chuva: ${cfg.rainEnabled ? "on" : "off"} | Tempestade: ${cfg.stormEnabled ? "on" : "off"}`,
    `Chuva forte: ${cfg.heavyRainEnabled ? "on" : "off"} | Vento: ${cfg.windEnabled ? "on" : "off"}`,
    `Resumo diario: ${cfg.dailySummaryEnabled ? "on" : "off"} (${cfg.dailySummaryHour}h)`,
    `Silencio: ${cfg.quietEnabled ? cfg.quietStart + "h-" + cfg.quietEnd + "h" : "off"} | Resumo semanal: ${cfg.weeklySummaryEnabled ? "on" : "off"}`,
    `Gratis: ${cfg.freebiesEnabled ? "on" : "off"} | Cupons: ${cfg.couponsEnabled ? "on" : "off"}`,
    `Documentacao completa: ${README_URL}`,
  ].join("\n");
}

type MuteScope = "all" | "rates" | "weather" | "reminders" | "freebies" | "coupons" | "products";

const MUTE_SCOPES: Record<string, MuteScope> = {
  all: "all",
  tudo: "all",
  rates: "rates",
  cambio: "rates",
  weather: "weather",
  clima: "weather",
  reminders: "reminders",
  lembretes: "reminders",
  freebies: "freebies",
  gratis: "freebies",
  coupons: "coupons",
  cupons: "coupons",
  products: "products",
  produtos: "products",
  watch: "products",
};

function parseDurationMs(arg?: string): number | null {
  if (!arg) return 60 * 60 * 1000;
  const m = arg.match(/^(\d+)\s*(m|h|d)?$/i);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  const unit = (m[2] || "m").toLowerCase();
  if (unit === "h") return n * 60 * 60 * 1000;
  if (unit === "d") return n * 24 * 60 * 60 * 1000;
  return n * 60 * 1000;
}

function parseWatchSources(raw?: string): ProductSource[] | null {
  if (!raw) return ["pelando", "buscape"];
  const parts = [...new Set(raw.toLowerCase().split(/[,\s]+/).filter(Boolean))];
  if (!parts.length || parts.some((part) => part !== "pelando" && part !== "buscape")) return null;
  return parts as ProductSource[];
}

/** Soma meses a uma data ISO (YYYY-MM-DD), ajustando o dia ao fim do mes. */
function addMonthsIso(dateStr: string, months: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, lastDay));
  return first.toISOString().slice(0, 10);
}

function fmtMute(ts?: number): string {
  if (!ts || Date.now() >= ts) return "-";
  return new Date(ts).toISOString().slice(11, 16) + "Z";
}

function fmtTimestamp(ts?: number): string {
  if (!ts) return "-";
  return new Date(ts).toISOString().slice(0, 16).replace("T", " ") + "Z";
}

function muteTargets(cfg: Config, scope: MuteScope) {
  if (scope === "all") return [cfg, "mutedUntil"] as const;
  if (scope === "rates") return [cfg, "muteRatesUntil"] as const;
  if (scope === "weather") return [cfg, "muteWeatherUntil"] as const;
  if (scope === "freebies") return [cfg, "muteFreebiesUntil"] as const;
  if (scope === "coupons") return [cfg, "muteCouponsUntil"] as const;
  if (scope === "products") return [cfg, "muteProductsUntil"] as const;
  return [cfg, "muteRemindersUntil"] as const;
}

/** Comparação em tempo constante para evitar timing attacks no secret do webhook. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      try {
        const heartbeat = await env.CONFIG.get("heartbeat");
        const ts = heartbeat ? Number(heartbeat) : 0;
        if (!ts || Number.isNaN(ts)) {
          // Primeiro deploy ainda sem execução de cron: não alarmar.
          return json({ status: "unknown", heartbeatAgeMinutes: null });
        }
        const age = Math.round((Date.now() - ts) / 60000);
        const stale = age > 120;
        return json(
          { status: stale ? "stale" : "ok", heartbeatAgeMinutes: age },
          stale ? 503 : 200,
        );
      } catch (e) {
        log("error", "health_check_failed", errorFields(e));
        return json({ status: "error" }, 503);
      }
    }
    if (url.pathname === "/webhook") {
      if (request.method !== "POST") {
        return new Response("method not allowed", { status: 405 });
      }
      if (env.TELEGRAM_WEBHOOK_SECRET) {
        const received = request.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "";
        if (!safeEqual(received, env.TELEGRAM_WEBHOOK_SECRET)) {
          log("warn", "webhook_rejected", {});
          return new Response("forbidden", { status: 403 });
        }
      } else {
        log("warn", "webhook_secret_missing", {});
      }
      let update: any = null;
      try {
        update = await request.json();
      } catch {
        return new Response("bad request", { status: 400 });
      }
      try {
        await handleUpdate(update, env);
      } catch (e) {
        log("error", "handle_update_failed", errorFields(e));
      }
      return new Response("ok");
    }
    return new Response("not found", { status: 404 });
  },
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      (async () => {
        try {
          await runHourly(env);
        } catch (e) {
          log("error", "run_hourly_failed", errorFields(e));
        }
        try {
          await runDaily(env);
        } catch (e) {
          log("error", "run_daily_failed", errorFields(e));
        }
        try {
          await runWeekly(env);
        } catch (e) {
          log("error", "run_weekly_failed", errorFields(e));
        }
        try {
          await env.CONFIG.put("heartbeat", String(Date.now()));
        } catch (e) {
          log("error", "heartbeat_write_failed", errorFields(e));
        }
      })(),
    );
  },
};

async function handleUpdate(update: TelegramUpdate, env: Env): Promise<void> {
  if (update.callback_query) {
    await handleCallback(update.callback_query, env);
    return;
  }
  const msg = update?.message;
  if (!msg) return;
  const chatId = msg.chat?.id;
  const text = (msg.text || "").trim();
  if (!chatId || !text) return;

  const cfg = await loadConfig(env.CONFIG);

  const cmd = text.split(/\s+/)[0].toLowerCase().split("@")[0];
  const token = env.TELEGRAM_BOT_TOKEN;

  // Sem dono configurado: apenas /start registra o chat; nada mais é aceito.
  if (!cfg.chatId) {
    if (cmd !== "/start") return;
    cfg.chatId = chatId;
    await saveConfig(env.CONFIG, cfg);
    await tgSend(token, chatId, "Ola! Bot de alertas ativo. Use /help.");
    return;
  }
  if (cfg.chatId !== chatId) {
    log("info", "update_from_non_owner", { chatId, owner: cfg.chatId });
    return;
  }
  if (cmd === "/start") {
    await tgSend(token, chatId, "Bot ja configurado para este chat. Use /help.");
    return;
  }

  const reply = (t: string) => tgSend(token, chatId, t);

  if (cmd === "/help") {
    await reply(
      [
        "Comandos:",
        "/status - estado atual",
        "/toggles - botoes para pausar/alternar alertas",
        "/pause /resume",
        "/mute [all|rates|weather|reminders|gratis|cupons|produtos] [duracao] /unmute [escopo] - silenciar (ex.: /mute 2h, /mute clima 30m)",
        "/region <lat>,<lon> - regiao para clima",
        "/alert <PAR> up <v...> | down <v...> | clear | list",
        "  ex.: /alert USD/BRL up 6.00 | /alert list",
        "/currencies - moedas/criptos suportados",
        "/quote <PAR> - cotacao atual",
        "/history <PAR> - historico de cotacao",
        "/rain on|off  /storm on|off  /heavy on|off  /wind on|off",
        "/weekdays on|off (alertas so em dias uteis)",
        "/subs add <nome> <DD-MM-YY> | remove | list",
        "/bill add <nome> <DD-MM-YY> [valor] | remove | list",
        "/paid <nome> - renova conta/assinatura por 1 mes",
        "/reminddays <0-30> - antecedencia dos lembretes",
        "/daily on|off [hora] - resumo diario",
        "/weekly on|off [hora] - resumo semanal (domingo)",
        "/gratis on|off|now - itens gratuitos do Pelando",
        "/cupons on|off|now - cupons do Pelando",
        "/cupons lojas <slug,...> | min <temperatura> - filtros de cupons",
        "/watch add <id> <preco> [fontes] - alerta de produto (ex.: /watch add dualsense 250)",
        "/watch list|remove|on|off <id> - gerencia watches",
        "/watch test <id|termo> - menor preco atual sem salvar",
        "/quiet on [inicio] [fim] | off - horario de silencio (ex.: /quiet on 22 7)",
        "/cooldown <horas> - intervalo minimo entre alertas do mesmo par (padrao 6h).",
        "/export [csv] - exporta a configuracao (JSON) ou o historico (CSV)",
        "/restore <json> - restaura a configuracao (use o JSON do /export)",
        "/notify - teste",
        "/docs - documentacao completa, parametros e exemplos",
      ].join("\n"),
    );
    return;
  }
  if (cmd === "/docs") {
    await tgSendKeyboard(
      token,
      chatId,
      `Documentacao completa (comandos, parametros e exemplos):\n${README_URL}`,
      [[{ text: "📖 Abrir README no GitHub", url: README_URL }]],
    );
    return;
  }
  if (cmd === "/toggles") {
    await tgSendKeyboard(token, chatId, toggleText(cfg), toggleKeyboard(cfg));
    return;
  }
  if (cmd === "/status") {
    const simNao = (b: boolean) => (b ? "sim" : "nao");
    const state = await loadState(env.CONFIG, cfg);
    await reply(
      [
        "📊 Estado",
        `Pausado: ${simNao(cfg.paused)} | Mute: all ${fmtMute(cfg.mutedUntil)} | cambio ${fmtMute(cfg.muteRatesUntil)} | clima ${fmtMute(cfg.muteWeatherUntil)}`,
        `Mute lembretes ${fmtMute(cfg.muteRemindersUntil)} | gratis ${fmtMute(cfg.muteFreebiesUntil)} | cupons ${fmtMute(cfg.muteCouponsUntil)} | produtos ${fmtMute(cfg.muteProductsUntil)}`,
        `Fuso: ${cfg.timezone} | Dias uteis: ${simNao(cfg.weekdaysOnly)}`,
        `Silencio: ${cfg.quietEnabled ? cfg.quietStart + "h-" + cfg.quietEnd + "h" : "off"} | Cooldown: ${cfg.cooldownHours}h`,
        "",
        "🌦 Clima",
        `Chuva: ${simNao(cfg.rainEnabled)} | Tempestade: ${simNao(cfg.stormEnabled)} | Chuva forte: ${simNao(cfg.heavyRainEnabled)}`,
        `Vento: ${simNao(cfg.windEnabled)} (>=${cfg.windThreshold} km/h)`,
        `Regiao: ${cfg.region ? cfg.region.lat + "," + cfg.region.lon : "-"}`,
        "",
        "💱 Alertas",
        Object.keys(cfg.thresholds).join(", ") || "-",
        "",
        "📅 Lembretes",
        `Assinaturas: ${cfg.subs.length} | Contas: ${cfg.bills.length} | Antecedencia: ${cfg.remindDays}d`,
        `Resumo diario: ${simNao(cfg.dailySummaryEnabled)} (${cfg.dailySummaryHour}h) | Semanal: ${simNao(cfg.weeklySummaryEnabled)} (dom ${cfg.weeklySummaryHour}h)`,
        "",
        "🎁 Ofertas",
        `Gratis: ${simNao(cfg.freebiesEnabled)} | Cupons: ${simNao(cfg.couponsEnabled)} | Temp. minima: ${cfg.couponMinTemperature}`,
        `Lojas cupons: ${cfg.couponStores.join(", ") || "todas"}`,
        `Ultima checagem: ${fmtTimestamp(state.lastDealCheck)}${state.lastDealError ? ` | Erro: ${state.lastDealError}` : ""}`,
        "",
        "🛒 Produtos",
        `Watches: ${cfg.productWatches.length} (ativos ${cfg.productWatches.filter((w) => w.enabled).length}) | Intervalo: ${cfg.watchCheckHours}h`,
        `Fontes: Pelando/Buscape`,
      ].join("\n"),
    );
    return;
  }
  if (cmd === "/pause") {
    cfg.paused = true;
    await saveConfig(env.CONFIG, cfg);
    await reply("Pausado.");
    return;
  }
  if (cmd === "/resume") {
    cfg.paused = false;
    await saveConfig(env.CONFIG, cfg);
    await reply("Retomado.");
    return;
  }
  if (cmd === "/mute") {
    const toks = text.split(/\s+/);
    const first = toks[1]?.toLowerCase();
    let scope: MuteScope = "all";
    let durationArg = first;
    if (first && MUTE_SCOPES[first]) {
      scope = MUTE_SCOPES[first];
      durationArg = toks[2];
    }
    const ms = parseDurationMs(durationArg);
    if (ms === null) {
      await reply("Duracao invalida. Use /mute [all|rates|weather|reminders|gratis|cupons|produtos] <30m|2h|1d>.");
      return;
    }
    const [target, key] = muteTargets(cfg, scope);
    target[key] = Date.now() + ms;
    await saveConfig(env.CONFIG, cfg);
    await reply(`Silenciado (${scope}) por ${Math.round(ms / 60000)} min.`);
    return;
  }
  if (cmd === "/unmute") {
    const arg = text.split(/\s+/)[1]?.toLowerCase();
    if (arg && MUTE_SCOPES[arg]) {
      const [target, key] = muteTargets(cfg, MUTE_SCOPES[arg]);
      target[key] = undefined;
      await saveConfig(env.CONFIG, cfg);
      await reply(`Notificacoes reativadas (${MUTE_SCOPES[arg]}).`);
      return;
    }
    cfg.mutedUntil = undefined;
    cfg.muteRatesUntil = undefined;
    cfg.muteWeatherUntil = undefined;
    cfg.muteRemindersUntil = undefined;
    cfg.muteFreebiesUntil = undefined;
    cfg.muteCouponsUntil = undefined;
    cfg.muteProductsUntil = undefined;
    await saveConfig(env.CONFIG, cfg);
    await reply("Notificacoes reativadas.");
    return;
  }
  if (cmd === "/region") {
    const parts = text.split(/\s+/)[1]?.split(",");
    const rawLat = parts?.[0]?.trim() ?? "";
    const rawLon = parts?.[1]?.trim() ?? "";
    const lat = rawLat ? Number(rawLat) : NaN;
    const lon = rawLon ? Number(rawLon) : NaN;
    const valid =
      parts?.length === 2 &&
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      lat >= -90 &&
      lat <= 90 &&
      lon >= -180 &&
      lon <= 180;
    if (valid) {
      cfg.region = { lat, lon };
      await saveConfig(env.CONFIG, cfg);
      await reply(`Regiao definida: ${cfg.region.lat}, ${cfg.region.lon}`);
    } else {
      await reply("Uso: /region <lat>,<lon> (ex.: /region -23.55,-46.63)");
    }
    return;
  }
  if (cmd === "/rain") {
    const arg = text.split(/\s+/)[1];
    cfg.rainEnabled = arg !== "off";
    await saveConfig(env.CONFIG, cfg);
    await reply(`Alertas de chuva: ${cfg.rainEnabled ? "on" : "off"}`);
    return;
  }
  if (cmd === "/storm") {
    const arg = text.split(/\s+/)[1];
    cfg.stormEnabled = arg !== "off";
    await saveConfig(env.CONFIG, cfg);
    await reply(`Alertas de tempestade: ${cfg.stormEnabled ? "on" : "off"}`);
    return;
  }
  if (cmd === "/heavy") {
    const arg = text.split(/\s+/)[1];
    cfg.heavyRainEnabled = arg !== "off";
    await saveConfig(env.CONFIG, cfg);
    await reply(`Alertas de chuva forte: ${cfg.heavyRainEnabled ? "on" : "off"}`);
    return;
  }
  if (cmd === "/wind") {
    const toks = text.split(/\s+/);
    const arg = toks[1];
    if (arg === "threshold" && toks[2]) {
      const value = Number(toks[2]);
      if (!Number.isFinite(value) || value <= 0) {
        await reply("Limiar de vento invalido. Use /wind threshold <km/h> (ex.: 60).");
        return;
      }
      cfg.windThreshold = value;
      await saveConfig(env.CONFIG, cfg);
      await reply(`Limiar de vento: ${cfg.windThreshold} km/h`);
      return;
    }
    cfg.windEnabled = arg !== "off";
    await saveConfig(env.CONFIG, cfg);
    await reply(`Alertas de vento: ${cfg.windEnabled ? "on" : "off"}`);
    return;
  }
  if (cmd === "/weekdays") {
    const arg = text.split(/\s+/)[1];
    cfg.weekdaysOnly = arg === "on";
    await saveConfig(env.CONFIG, cfg);
    await reply(`Somente dias uteis: ${cfg.weekdaysOnly ? "sim" : "nao"}`);
    return;
  }
  if (cmd === "/currencies") {
    await reply(
      "Fiat: " + SUPPORTED_FIAT.join(", ") + "\nCripto: " + SUPPORTED_CRYPTO.join(", "),
    );
    return;
  }
  if (cmd === "/quote") {
    const raw = text.split(/\s+/)[1];
    if (!raw) {
      await reply("Uso: /quote <PAR ou MOEDA> (ex.: /quote USD/BRL ou /quote BTC)");
      return;
    }
    const pair = normalizePair(raw);
    if (!isSupportedPair(pair)) {
      await reply(`Par ${pair.toUpperCase()} nao suportado. Use /currencies para ver os suportados.`);
      return;
    }
    const price = await getPrice(env.CONFIG, pair);
    if (!price) {
      await reply(`Nao foi possivel obter cotacao de ${pair.toUpperCase()} (fonte indisponivel e sem cache).`);
    } else {
      const state = await loadState(env.CONFIG, cfg);
      const change = historyVariation(state.history[pair]);
      const note = [change, price.stale ? "defasado" : null].filter(Boolean).join(", ");
      await reply(`${pair.toUpperCase()}: ${formatPrice(price.value)}${note ? ` (${note})` : ""}`);
      const before = JSON.stringify(state.history[pair] ?? []);
      recordHistory(state, pair, price.value, cfg.timezone);
      if (JSON.stringify(state.history[pair]) !== before) {
        await saveState(env.CONFIG, state).catch(() => {});
      }
    }
    return;
  }
  if (cmd === "/history") {
    const raw = text.split(/\s+/)[1];
    if (!raw) {
      await reply("Uso: /history <PAR ou MOEDA>");
      return;
    }
    const pair = normalizePair(raw);
    const state = await loadState(env.CONFIG, cfg);
    const hist = state.history[pair] ?? [];
    if (!hist.length) {
      await reply("Sem historico para " + pair);
      return;
    }
    await reply(pair + ":\n" + hist.slice(-14).map((h) => `${h.date}: ${formatPrice(h.value)}`).join("\n"));
    return;
  }
  if (cmd === "/alert") {
    const toks = text.split(/\s+/);
    const sub = toks[1]?.toLowerCase();
    if (sub === "list") {
      const keys = Object.keys(cfg.thresholds);
      if (!keys.length) {
        await reply("Nenhum alerta configurado.");
        return;
      }
      const lines = keys.map((k) => {
        const th = cfg.thresholds[k];
        return `${k}: up=[${th.up.join(",")}] down=[${th.down.join(",")}]`;
      });
      await reply(lines.join("\n"));
      return;
    }
    const pair = toks[1];
    if (!pair || !pair.includes("/")) {
      await reply(
        "Uso: /alert <PAR> up <v...> | down <v...> | clear | list\nO par precisa ter / (ex.: USD/BRL). Ex.: /alert USD/BRL up 6.00",
      );
      return;
    }
    const key = pair.toUpperCase();
    const th = cfg.thresholds[key] ?? { up: [], down: [] };
    const mode = toks[2];
    if (mode === "clear") {
      if (!cfg.thresholds[key]) {
        await reply(`Nenhum threshold configurado para ${key}.`);
        return;
      }
      await tgSendKeyboard(
        token,
        chatId,
        `Remover os thresholds de ${key}?`,
        [[
          { text: "✅ Confirmar", callback_data: `confirm:alertclear:${key}` },
          { text: "❌ Cancelar", callback_data: "cb:cancel" },
        ]],
      );
      return;
    }
    if (mode !== "up" && mode !== "down") {
      await reply("Modo deve ser up/down/clear/list");
      return;
    }
    if (!isSupportedPair(key)) {
      await reply(`Par ${key} nao suportado. Use /currencies para ver os suportados.`);
      return;
    }
    const vals: number[] = toks.slice(3).map((t) => Number(t));
    if (!vals.length || vals.some((n) => !Number.isFinite(n) || n <= 0)) {
      await reply(
        `Informe pelo menos um valor numerico > 0. Ex.: /alert ${key} ${mode} ${mode === "up" ? "6.00" : "5.00"}`,
      );
      return;
    }
    if (mode === "up") th.up = vals;
    else th.down = vals;
    cfg.thresholds[key] = th;
    await saveConfig(env.CONFIG, cfg);
    await reply(`${key}: up=[${th.up.join(",")}] down=[${th.down.join(",")}]`);
    return;
  }
  if (cmd === "/subs") {
    const toks = text.split(/\s+/);
    const subcmd = toks[1];
    if (subcmd === "add") {
      const name = toks[2];
      const rawDate = toks[3];
      if (!name || !rawDate) {
        await reply("Uso: /subs add <nome> <DD-MM-YY>");
        return;
      }
      const date = parseDate(rawDate);
      if (!date) {
        await reply("Data invalida. Use DD-MM-YY (ex.: 31-12-25)");
        return;
      }
      cfg.subs = cfg.subs.filter((s) => s.name !== name);
      cfg.subs.push({ name, date });
      await saveConfig(env.CONFIG, cfg);
      await reply(`Adicionado: ${name} (${date})`);
      return;
    }
    if (subcmd === "remove") {
      const name = toks[2];
      if (!name) {
        await reply("Uso: /subs remove <nome>");
        return;
      }
      cfg.subs = cfg.subs.filter((s) => s.name !== name);
      await saveConfig(env.CONFIG, cfg);
      await reply(`Removido: ${name}`);
      return;
    }
    if (subcmd === "list") {
      if (!cfg.subs.length) {
        await reply("Nenhuma assinatura.");
        return;
      }
      await reply(cfg.subs.map((s) => `${s.name}: ${s.date}`).join("\n"));
      return;
    }
    await reply("Uso: /subs add|remove|list");
    return;
  }
  if (cmd === "/bill") {
    const toks = text.split(/\s+/);
    const subcmd = toks[1];
    if (subcmd === "add") {
      const name = toks[2];
      const rawDate = toks[3];
      if (!name || !rawDate) {
        await reply("Uso: /bill add <nome> <DD-MM-YY> [valor]");
        return;
      }
      const date = parseDate(rawDate);
      if (!date) {
        await reply("Data invalida. Use DD-MM-YY (ex.: 31-12-25)");
        return;
      }
      let amount: number | undefined;
      if (toks[4] !== undefined) {
        amount = Number(toks[4]);
        if (!Number.isFinite(amount) || amount < 0) {
          await reply("Valor invalido. Use um numero >= 0 (ex.: 149.90).");
          return;
        }
      }
      cfg.bills = cfg.bills.filter((b) => b.name !== name);
      cfg.bills.push({ name, date, amount });
      await saveConfig(env.CONFIG, cfg);
      await reply(`Conta adicionada: ${name} (${date})`);
      return;
    }
    if (subcmd === "remove") {
      const name = toks[2];
      if (!name) {
        await reply("Uso: /bill remove <nome>");
        return;
      }
      const index = cfg.bills.findIndex((b) => b.name === name);
      if (index < 0) {
        await reply(`Conta nao encontrada: ${name}`);
        return;
      }
      await tgSendKeyboard(
        token,
        chatId,
        `Remover a conta "${name}"?`,
        [[
          { text: "✅ Confirmar", callback_data: `confirm:billremove:${index}` },
          { text: "❌ Cancelar", callback_data: "cb:cancel" },
        ]],
      );
      return;
    }
    if (subcmd === "list") {
      if (!cfg.bills.length) {
        await reply("Nenhuma conta.");
        return;
      }
      await reply(cfg.bills.map((b) => `${b.name}: ${b.date}${b.amount ? " (" + b.amount + ")" : ""}`).join("\n"));
      return;
    }
    await reply("Uso: /bill add|remove|list");
    return;
  }
  if (cmd === "/gratis") {
    const arg = text.split(/\s+/)[1]?.toLowerCase();
    if (!arg) {
      await reply(
        `Gratis: ${cfg.freebiesEnabled ? "on" : "off"}. Use /gratis on|off|now`,
      );
      return;
    }
    if (arg === "now") {
      const deals = await fetchPelandoDeals();
      const freebies = (deals ?? []).filter((deal) => deal.kind === "freebie");
      if (deals === null) {
        await reply("Nao foi possivel consultar o Pelando agora. Tente novamente em alguns minutos.");
      } else if (!freebies.length) {
        await reply("Nenhum item gratuito encontrado no Pelando agora.");
      } else {
        await reply(formatDealMessage("🎁 Gratis atuais:", freebies));
      }
      return;
    }
    if (arg === "on" || arg === "off") {
      cfg.freebiesEnabled = arg === "on";
      await saveConfig(env.CONFIG, cfg);
      await reply(
        cfg.freebiesEnabled
          ? "Alertas de itens gratuitos ativados. A proxima varredura cria a baseline sem reenviar itens antigos."
          : "Alertas de itens gratuitos desativados.",
      );
      return;
    }
    await reply("Uso: /gratis on|off|now");
    return;
  }
  if (cmd === "/cupons") {
    const toks = text.split(/\s+/);
    const arg = toks[1]?.toLowerCase();
    if (!arg) {
      await reply(
        `Cupons: ${cfg.couponsEnabled ? "on" : "off"} | Lojas: ${cfg.couponStores.join(", ") || "todas"} | Temp. minima: ${cfg.couponMinTemperature}. Use /cupons on|off|now|lojas|min`,
      );
      return;
    }
    if (arg === "now") {
      const deals = await fetchPelandoDeals();
      const coupons = (deals ?? []).filter((deal) => {
        if (deal.kind !== "coupon") return false;
        if (cfg.couponStores.length && (!deal.storeSlug || !cfg.couponStores.includes(deal.storeSlug))) return false;
        return (deal.temperature ?? 0) >= cfg.couponMinTemperature;
      });
      if (deals === null) {
        await reply("Nao foi possivel consultar o Pelando agora. Tente novamente em alguns minutos.");
      } else if (!coupons.length) {
        await reply("Nenhum cupom encontrado com os filtros atuais.");
      } else {
        await reply(formatDealMessage("🎟 Cupons atuais:", coupons));
      }
      return;
    }
    if (arg === "lojas") {
      const raw = toks.slice(2).join(" ").trim().toLowerCase();
      if (!raw || raw === "all" || raw === "todas" || raw === "limpar") {
        cfg.couponStores = [];
        await saveConfig(env.CONFIG, cfg);
        await reply("Filtro de lojas de cupons limpo (todas as lojas).");
        return;
      }
      const stores = [...new Set(raw.split(/[,\s]+/).filter(Boolean))];
      if (stores.length > 20 || stores.some((s) => !/^[a-z0-9.-]+$/.test(s))) {
        await reply("Lojas invalidas. Use slugs simples (ex.: /cupons lojas shopee,mercadolivre).");
        return;
      }
      cfg.couponStores = stores;
      await saveConfig(env.CONFIG, cfg);
      await reply(`Lojas de cupons: ${stores.join(", ")}`);
      return;
    }
    if (arg === "min") {
      const value = Number(toks[2]);
      if (!Number.isFinite(value) || value < 0 || value > 10000) {
        await reply("Temperatura invalida. Use /cupons min <0-10000> (0 aceita todos).");
        return;
      }
      cfg.couponMinTemperature = value;
      await saveConfig(env.CONFIG, cfg);
      await reply(`Temperatura minima dos cupons: ${value}.`);
      return;
    }
    if (arg === "on" || arg === "off") {
      cfg.couponsEnabled = arg === "on";
      await saveConfig(env.CONFIG, cfg);
      await reply(
        cfg.couponsEnabled
          ? "Alertas de cupons ativados. A proxima varredura cria a baseline sem reenviar cupons antigos."
          : "Alertas de cupons desativados.",
      );
      return;
    }
    await reply("Uso: /cupons on|off|now|lojas <slug,...>|min <temperatura>");
    return;
  }
  if (cmd === "/watch") {
    const toks = text.split(/\s+/);
    const sub = toks[1]?.toLowerCase() ?? "list";
    if (sub === "list") {
      if (!cfg.productWatches.length) {
        await reply("Nenhum monitor de produto. Use /watch add dualsense 250.");
        return;
      }
      await reply(
        cfg.productWatches.map((watch) =>
          `${watch.id}: alvo ${formatPrice(watch.target)} | ${watch.sources.join(",")} | ${watch.enabled ? "on" : "off"} | termo: ${watch.query}`
        ).join("\n"),
      );
      return;
    }
    if (sub === "add") {
      const rawId = toks[2];
      const target = Number(toks[3]);
      if (!rawId || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(rawId)) {
        await reply("Id invalido. Use letras/numeros, '-' ou '_'. Ex.: /watch add dualsense 250");
        return;
      }
      if (!Number.isFinite(target) || target <= 0 || target > 1e9) {
        await reply("Preco-alvo invalido. Use um numero > 0 (ex.: /watch add dualsense 250).");
        return;
      }
      const sources = parseWatchSources(toks[4]);
      if (!sources) {
        await reply("Fontes invalidas. Use pelando, buscape ou pelando,buscape.");
        return;
      }
      const id = rawId.toLowerCase();
      if (!cfg.productWatches.some((watch) => watch.id === id) && cfg.productWatches.length >= 10) {
        await reply("Limite de 10 watches atingido. Remova um antes de adicionar outro.");
        return;
      }
      const watch: ProductWatch = {
        id,
        name: rawId,
        query: rawId.replace(/[-_]+/g, " "),
        target,
        sources,
        enabled: true,
      };
      cfg.productWatches = cfg.productWatches.filter((item) => item.id !== id);
      cfg.productWatches.push(watch);
      await saveConfig(env.CONFIG, cfg);
      await reply(
        `Watch adicionado: ${id} <= ${formatPrice(target)} (${sources.join(", ")}). Checagem a cada ${cfg.watchCheckHours}h. Nao repete alerta por 7 dias.`,
      );
      return;
    }
    if (sub === "remove") {
      const id = toks[2]?.toLowerCase();
      if (!id) {
        await reply("Uso: /watch remove <id>");
        return;
      }
      const existing = cfg.productWatches.find((watch) => watch.id === id);
      if (!existing) {
        await reply(`Watch nao encontrado: ${id}`);
        return;
      }
      cfg.productWatches = cfg.productWatches.filter((watch) => watch.id !== id);
      await saveConfig(env.CONFIG, cfg);
      await reply(`Watch removido: ${id}`);
      return;
    }
    if (sub === "on" || sub === "off") {
      const id = toks[2]?.toLowerCase();
      const watch = cfg.productWatches.find((item) => item.id === id);
      if (!watch) {
        await reply(`Watch nao encontrado: ${id ?? "-"}`);
        return;
      }
      watch.enabled = sub === "on";
      await saveConfig(env.CONFIG, cfg);
      await reply(`Watch ${watch.enabled ? "ativado" : "desativado"}: ${watch.id}`);
      return;
    }
    if (sub === "test") {
      const raw = toks.slice(2).join(" ").trim();
      if (!raw) {
        await reply("Uso: /watch test <id|termo>");
        return;
      }
      const existing = cfg.productWatches.find((watch) => watch.id === raw.toLowerCase());
      const query = existing?.query ?? raw;
      const result = await fetchWatchDealsDetailed(query, existing?.sources ?? ["pelando", "buscape"]);
      const { deals } = result;
      if (!deals.length) {
        const diagnostics = result.sources.map((source) => {
          if (source.error) return `${source.source}: falha na consulta (${source.error})`;
          return `${source.source}: ${source.matched}/${source.fetched} com preco e termo correspondente`;
        });
        await reply(
          `Nenhum preco encontrado para "${query}" nas fontes selecionadas.\n${diagnostics.join("\n")}`,
        );
        return;
      }
      const best = deals.reduce((acc, deal) => (deal.price! < acc.price! ? deal : acc));
      await reply(
        [
          `Menor preco encontrado para "${query}":`,
          `${best.title}: ${formatPrice(best.price!)}${best.storeName ? ` (${best.storeName})` : ""}`,
          `Fonte: ${best.source}`,
          best.url,
        ].join("\n"),
      );
      return;
    }
    await reply("Uso: /watch add <id> <preco> [pelando,buscape] | list | remove <id> | on|off <id> | test <id|termo>");
    return;
  }
  if (cmd === "/daily") {
    const toks = text.split(/\s+/);
    const arg = toks[1];
    if (arg === "on") {
      if (toks[2]) {
        const hour = Number(toks[2]);
        if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
          await reply("Hora invalida. Use /daily on <0-23> (ex.: /daily on 9).");
          return;
        }
        cfg.dailySummaryHour = hour;
      }
      cfg.dailySummaryEnabled = true;
      await saveConfig(env.CONFIG, cfg);
      await reply(`Resumo diario ativado (${cfg.dailySummaryHour}h).`);
      return;
    }
    if (arg === "off") {
      cfg.dailySummaryEnabled = false;
      await saveConfig(env.CONFIG, cfg);
      await reply("Resumo diario desativado.");
      return;
    }
    await reply("Uso: /daily on [hora] | off");
    return;
  }
  if (cmd === "/weekly") {
    const toks = text.split(/\s+/);
    const arg = toks[1];
    if (arg === "off") {
      cfg.weeklySummaryEnabled = false;
      await saveConfig(env.CONFIG, cfg);
      await reply("Resumo semanal desativado.");
      return;
    }
    if (arg === "on") {
      if (toks[2]) {
        const hour = Number(toks[2]);
        if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
          await reply("Hora invalida. Use /weekly on <0-23> (ex.: /weekly on 18).");
          return;
        }
        cfg.weeklySummaryHour = hour;
      }
      cfg.weeklySummaryEnabled = true;
      await saveConfig(env.CONFIG, cfg);
      await reply(`Resumo semanal ativado (domingo, ${cfg.weeklySummaryHour}h).`);
      return;
    }
    await reply("Uso: /weekly on [hora] | off");
    return;
  }
  if (cmd === "/reminddays") {
    const arg = text.split(/\s+/)[1];
    if (arg === undefined) {
      await reply(`Antecedencia atual: ${cfg.remindDays} dia(s). Use /reminddays <0-30>.`);
      return;
    }
    const days = Number(arg);
    if (!Number.isInteger(days) || days < 0 || days > 30) {
      await reply("Valor invalido. Use /reminddays <0-30>.");
      return;
    }
    cfg.remindDays = days;
    await saveConfig(env.CONFIG, cfg);
    await reply(`Lembretes passam a avisar com ${days} dia(s) de antecedencia.`);
    return;
  }
  if (cmd === "/paid") {
    const name = text.split(/\s+/)[1];
    if (!name) {
      await reply("Uso: /paid <nome da conta ou assinatura>");
      return;
    }
    const target = cfg.bills.find((b) => b.name === name) ?? cfg.subs.find((s) => s.name === name);
    if (!target) {
      await reply(`Nao encontrei "${name}" em contas ou assinaturas.`);
      return;
    }
    let next = addMonthsIso(target.date, 1);
    // Se a renovacao ainda cair no passado, conta um mes a partir de hoje.
    if (daysUntil(next, cfg.timezone) < 0) next = addMonthsIso(localDate(cfg.timezone), 1);
    target.date = next;
    await saveConfig(env.CONFIG, cfg);
    await reply(`Renovado: ${target.name} -> ${target.date}`);
    return;
  }
  if (cmd === "/quiet") {
    const toks = text.split(/\s+/);
    const arg = toks[1];
    if (arg === "off") {
      cfg.quietEnabled = false;
      await saveConfig(env.CONFIG, cfg);
      await reply("Horario de silencio desativado.");
      return;
    }
    if (arg === "on") {
      const start = toks[2] !== undefined ? Number(toks[2]) : cfg.quietStart;
      const end = toks[3] !== undefined ? Number(toks[3]) : cfg.quietEnd;
      if (
        !Number.isInteger(start) || start < 0 || start > 23 ||
        !Number.isInteger(end) || end < 0 || end > 23
      ) {
        await reply("Horas invalidas. Use /quiet on <0-23> <0-23> (ex.: /quiet on 22 7).");
        return;
      }
      cfg.quietEnabled = true;
      cfg.quietStart = start;
      cfg.quietEnd = end;
      await saveConfig(env.CONFIG, cfg);
      await reply(`Horario de silencio: ${start}h-${end}h.`);
      return;
    }
    await reply(
      `Horario de silencio: ${cfg.quietEnabled ? cfg.quietStart + "h-" + cfg.quietEnd + "h" : "off"}. Use /quiet on [inicio] [fim] | off`,
    );
    return;
  }
  if (cmd === "/cooldown") {
    const arg = text.split(/\s+/)[1];
    if (arg === undefined) {
      await reply(`Cooldown atual: ${cfg.cooldownHours}h. Use /cooldown <0-168> (0 desativa).`);
      return;
    }
    const hours = Number(arg);
    if (!Number.isInteger(hours) || hours < 0 || hours > 168) {
      await reply("Valor invalido. Use /cooldown <0-168> (0 desativa).");
      return;
    }
    cfg.cooldownHours = hours;
    await saveConfig(env.CONFIG, cfg);
    await reply(`Cooldown definido: ${hours}h.`);
    return;
  }
  if (cmd === "/export") {
    const mode = text.split(/\s+/)[1]?.toLowerCase();
    if (mode === "csv") {
      const state = await loadState(env.CONFIG, cfg);
      const rows = ["date,pair,value"];
      for (const [pair, hist] of Object.entries(state.history)) {
        for (const h of hist) rows.push(`${h.date},${pair},${h.value}`);
      }
      if (rows.length === 1) {
        await reply("Sem historico para exportar. Use /quote ou aguarde o cron.");
        return;
      }
      await reply("```csv\n" + rows.join("\n") + "\n```");
      return;
    }
    await reply(JSON.stringify(cfg, null, 2));
    return;
  }
  if (cmd === "/restore") {
    const payload = text.slice(text.indexOf(" ") + 1).trim();
    if (!payload.startsWith("{")) {
      await reply("Uso: /restore <json do /export>");
      return;
    }
    try {
      const parsed: unknown = JSON.parse(payload);
      const restored = sanitizeConfig(parsed, chatId);
      await saveConfig(env.CONFIG, restored);
      await reply(
        `Configuracao restaurada (${restored.subs.length} assinaturas, ${restored.bills.length} contas, ${Object.keys(restored.thresholds).length} alertas).`,
      );
    } catch (e) {
      await reply("JSON invalido: " + (e instanceof Error ? e.message : "erro"));
    }
    return;
  }
  if (cmd === "/notify") {
    await reply("Teste de notificacao OK.");
    return;
  }
  await reply("Comando nao reconhecido. /help");
}

export async function handleCallback(
  cq: NonNullable<TelegramUpdate["callback_query"]>,
  env: Env,
): Promise<void> {
  const chatId = cq.message?.chat?.id;
  const messageId = cq.message?.message_id;
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!chatId || !messageId) return;

  const cfg = await loadConfig(env.CONFIG);
  if (!cfg.chatId || cfg.chatId !== chatId) {
    await tgAnswerCallback(token, cq.id, "Nao autorizado");
    return;
  }

  const data = cq.data ?? "";

  if (data === "cb:cancel") {
    await tgAnswerCallback(token, cq.id, "Cancelado");
    await tgEditMessage(token, chatId, messageId, "Operacao cancelada.");
    return;
  }

  if (data.startsWith("cb:keepwatch:")) {
    await tgAnswerCallback(token, cq.id, "Alerta mantido");
    return;
  }

  if (data.startsWith("confirm:watchremove:")) {
    const id = data.slice("confirm:watchremove:".length).toLowerCase();
    const watch = cfg.productWatches.find((item) => item.id === id);
    if (!watch) {
      await tgAnswerCallback(token, cq.id, "Alerta ja removido");
      return;
    }
    cfg.productWatches = cfg.productWatches.filter((item) => item.id !== id);
    await saveConfig(env.CONFIG, cfg);
    await tgAnswerCallback(token, cq.id, "Alerta removido");
    await tgEditMessage(token, chatId, messageId, `Alerta removido: ${watch.name}`);
    return;
  }

  if (data.startsWith("confirm:alertclear:")) {
    const pair = data.slice("confirm:alertclear:".length);
    delete cfg.thresholds[pair];
    await saveConfig(env.CONFIG, cfg);
    await tgAnswerCallback(token, cq.id, "Removido");
    await tgEditMessage(token, chatId, messageId, `Thresholds de ${pair} removidos.`);
    return;
  }

  if (data.startsWith("confirm:billremove:")) {
    const index = Number(data.slice("confirm:billremove:".length));
    const bill = Number.isInteger(index) ? cfg.bills[index] : undefined;
    if (!bill) {
      await tgAnswerCallback(token, cq.id, "Conta nao encontrada");
      return;
    }
    cfg.bills.splice(index, 1);
    await saveConfig(env.CONFIG, cfg);
    await tgAnswerCallback(token, cq.id, "Conta removida");
    await tgEditMessage(token, chatId, messageId, `Conta removida: ${bill.name}`);
    return;
  }

  if (data === "cb:pause" || data === "cb:resume") {
    cfg.paused = data === "cb:pause";
  } else if (data === "cb:rain") {
    cfg.rainEnabled = !cfg.rainEnabled;
  } else if (data === "cb:storm") {
    cfg.stormEnabled = !cfg.stormEnabled;
  } else if (data === "cb:heavy") {
    cfg.heavyRainEnabled = !cfg.heavyRainEnabled;
  } else if (data === "cb:wind") {
    cfg.windEnabled = !cfg.windEnabled;
  } else if (data === "cb:daily") {
    cfg.dailySummaryEnabled = !cfg.dailySummaryEnabled;
  } else if (data === "cb:quiet") {
    cfg.quietEnabled = !cfg.quietEnabled;
  } else if (data === "cb:weekly") {
    cfg.weeklySummaryEnabled = !cfg.weeklySummaryEnabled;
  } else if (data === "cb:freebies") {
    cfg.freebiesEnabled = !cfg.freebiesEnabled;
  } else if (data === "cb:coupons") {
    cfg.couponsEnabled = !cfg.couponsEnabled;
  } else {
    await tgAnswerCallback(token, cq.id);
    return;
  }

  await saveConfig(env.CONFIG, cfg);
  await tgAnswerCallback(token, cq.id, "Atualizado");
  await tgEditMessage(token, chatId, messageId, toggleText(cfg), toggleKeyboard(cfg));
}