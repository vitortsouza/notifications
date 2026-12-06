# notifications (Cloudflare Worker)

Bot do Telegram para alertas de câmbio (fiat + cripto), clima (chuva/tempestade/vento), vencimento de assinaturas e contas, com resumo diário. Roda em Cloudflare Workers com KV para configuração.

## Visão geral

- Webhook do Telegram + cron único `0 * * * *` (UTC).
- Configuração persistida em KV (namespace `CONFIG`).
- Timezone padrão `America/Sao_Paulo`; dias úteis calculados em código.
- Dedup por transição para câmbio; clima notifica uma vez por dia por tipo.
- Mute temporário, pause/resume, modo somente dias úteis.

## Pré-requisitos (WSL Ubuntu 22.04)

- Node via nvm (`source ~/.nvm/nvm.sh`), Node v22+.
- Wrangler v4 (`npm install` no projeto).
- Conta Cloudflare autenticada (`npx wrangler login`).
- Token do bot do Telegram (BotFather).
- Projetos em `/mnt/c/Scripts/` (acesso via WSL: `/mnt/c/Scripts/notifications`).

Build/typecheck:
```bash
source ~/.nvm/nvm.sh
cd /mnt/c/Scripts/notifications
npm install
npm run typecheck
```

## Setup inicial

1. Criar KV namespace:
   ```bash
   npx wrangler kv namespace create CONFIG
   npx wrangler kv namespace create CONFIG --preview
   ```
   Copie os IDs para `wrangler.toml` (`id` e `preview_id`).

2. Secret do bot:
   ```bash
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   ```

3. Dev local:
   ```bash
   npm run dev
   # cron local: curl "http://localhost:8787/__scheduled?cron=0+*+*+*+*"
   ```

4. Deploy:
   ```bash
   npm run deploy
   ```

5. Registrar webhook (uma vez):
   ```bash
   curl "https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<worker>.workers.dev/webhook"
   ```

## Comandos do bot

- `/start` registra o chat.
- `/help`, `/status`, `/pause`, `/resume`
- `/mute [duracao]` / `/unmute` — silencia notificações (ex.: `/mute 2h`, `/mute 30m`).
- `/region <lat>,<lon>` — região para clima.
- `/alert <PAR> up <v...>` / `down <v...>` / `clear` / `list` (ex.: `/alert USD/BRL up 6.00`, `/alert BTC/USD up 70000`).
- `/currencies` — moedas fiat e criptos suportados.
- `/quote <PAR ou MOEDA>` — cotação atual (ex.: `/quote USD`, `/quote BTC`).
- `/history <PAR ou MOEDA>` — histórico de cotação (até 30 dias).
- `/rain on|off`, `/storm on|off`, `/heavy on|off`, `/wind on|off` (alertas severos individualmente).
- `/wind threshold <km/h>` — limiar de vento.
- `/weekdays on|off` — alertas apenas em dias úteis.
- `/subs add <nome> <DD-MM-YY>` / `remove` / `list`
- `/bill add <nome> <DD-MM-YY> [valor]` / `remove` / `list`
- `/daily on [hora]` / `off` — resumo diário.
- `/notify` — teste.

## Datas

Padrão de entrada: `DD-MM-YY` (aceita também `DD-MM-YYYY`, `DD/MM/YY`, `YYYY-MM-DD`). Convertido internamente para `YYYY-MM-DD`.

## Moedas e criptos suportados

- Fiat (Frankfurter): USD, BRL, EUR, GBP, JPY, CHF, CAD, AUD, CNY, ARS, MXN, HKD, SGD, KRW, INR, TRY, ZAR, NOK, SEK, DKK, PLN, CZK, HUF, RON, NZD, THB, PHP, IDR, MYR, ILS.
- Cripto (CoinGecko): BTC, ETH, BNB, SOL, XRP.

## Arquitetura / arquivos

- `src/index.ts` — entry, webhook, comandos do bot.
- `src/jobs.ts` — `runHourly` (câmbio + clima) e `runDaily` (subs/contas/resumo).
- `src/config.ts` — tipos e load/save no KV.
- `src/rates.ts` — `fetchPrice` (fiat + cripto), listas suportadas.
- `src/weather.ts` — `fetchWeather` (chuva, tempestade, vento).
- `src/subs.ts` — `daysUntil`, `isWeekend`, `localHour`, `localDate`, `parseDate`.
- `src/telegram.ts` — `tgSend`, `tgSetWebhook`.
- `src/types.ts` — interface `Env`.
- `wrangler.toml` — cron, KV binding, compatibility_date.

## APIs externas

- Frankfurter (câmbio fiat, fixing diário): https://api.frankfurter.dev
- CoinGecko (cripto, sem chave): https://api.coingecko.com
- Open-Meteo (clima, uso não-comercial): https://api.open-meteo.com

## Configuração (KV)

Chave `config` (JSON). Campos principais:
- `chatId`, `paused`, `mutedUntil`, `timezone`, `weekdaysOnly`
- `region: { lat, lon }`
- `rainEnabled`, `stormEnabled`, `heavyRainEnabled`, `windEnabled`, `windThreshold`
- `thresholds: { "USD/BRL": { up, down, lastValue } }`
- `subs: [{ name, date }]`, `bills: [{ name, date, amount }]`
- `dailySummaryEnabled`, `dailySummaryHour`, `lastDailySummaryDate`
- `history: { "USD/BRL": [{ date, value }] }`

## Manutenção / deploy

Deploy via WSL (evitar `/mnt/c` lento):
```bash
# sync código para WSL
rsync -a /mnt/c/Scripts/notifications/ /home/vitor/notif/ --exclude='node_modules'
# instalar deps (primeira vez)
cd /home/vitor/notif && npm install
# typecheck
source ~/.nvm/nvm.sh && cd /home/vitor/notif && npx tsc --noEmit
# deploy
source ~/.nvm/nvm.sh && cd /home/vitor/notif && node node_modules/wrangler/bin/wrangler.js deploy
# sync de volta
rsync -a /home/vitor/notif/src/ /mnt/c/Scripts/notifications/src/
```

Após deploy, verificar `/health`:
```bash
curl -s https://notifications.sky-rel-9ae.workers.dev/health
```

## Troubleshooting

- `/help` não responde: normalizar comando (strip `@username` e args) já implementado; verificar `wrangler tail` e logs.
- `/quote` falha: par precisa ter `/` ou moeda única suportada; verificar conectividade às APIs.
- Cron não dispara localmente: usar `curl "http://localhost:8787/__scheduled?cron=0+*+*+*+*"`.
- Wrangler lento no `/mnt/c`: usar cópia em `/home/vitor` (ver Manutenção).
- KV não atualiza: confirmar binding `CONFIG` no `wrangler.toml` e namespace ID.

## Possíveis melhorias futuras

- Alertas intraday (trocar Frankfurter por fonte intraday).
- Clima severo via WeatherAPI.com (compartilhar bot).
- Multi-chat (suporte a vários chatIds).
- Histórico gráfico / exportação.
- Lembretes genéricos com recorrência.
- Comando `/mute` por tipo de alerta.

### Sugestões ranqueadas (maior valor primeiro)

1. Cooldown/re-arm e alertas de retorno ao normal — evita spam e avisa quando volta ao normal.
2. Teclados inline (botões) para pause/mute/toggles — melhor UX no Telegram.
3. Horário de silêncio (quiet hours) além do mute manual.
4. Resumo diário consolidado em uma única mensagem.
5. Tendência 7 dias nas cotações (variação %) no resumo.
6. Limiares de clima configuráveis (temperatura, UV, qualidade do ar, probabilidade de chuva).
7. Portfólio cripto (quantidades) com valor total diário.
8. Exportação de histórico (CSV/JSON).
9. Fallback de fontes de cotação (robustez).
10. Suporte a múltiplos chats/canais com config por chat.
11. Backup/restore da config (export/import JSON).
12. Monitoramento de saúde (uptime) e alerta se o cron falhar.

## Observações

- Cron único `0 * * * *` (UTC). Assinaturas/contas verificadas na hora configurada (padrão 9h).
- Open-Meteo é não-comercial; para compartilhar o bot, migrar para WeatherAPI.com.
- Segredos (token Telegram) via `wrangler secret`, nunca no código.