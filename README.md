# notifications (Cloudflare Worker)

Bot do Telegram para alertas de câmbio (fiat + cripto), clima (chuva/tempestade/vento), vencimento de assinaturas e contas, com resumo diário. Roda em Cloudflare Workers com KV para configuração.

## Visão geral

- Webhook do Telegram + cron único `0 * * * *` (UTC).
- Webhook autenticado via `secret_token` (header `X-Telegram-Bot-Api-Secret-Token`).
- Chamadas externas com timeout (8s), retry com backoff e mensagens longas divididas em partes.
- Configuração persistida em KV (namespace `CONFIG`) com backup automático em `config:bak`.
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

2. Secrets do bot:
   ```bash
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put TELEGRAM_WEBHOOK_SECRET   # string aleatoria longa
   ```
   O secret do webhook é opcional, mas **recomendado**: se existir, todo POST em
   `/webhook` precisa enviar o header `X-Telegram-Bot-Api-Secret-Token` com o
   mesmo valor, caso contrário recebe `403`.

3. Dev local:
   ```bash
   npm run dev
   # cron local: curl "http://localhost:8787/__scheduled?cron=0+*+*+*+*"
   ```

4. Deploy:
   ```bash
   npm run deploy
   ```

5. Registrar webhook (uma vez). Inclua `secret_token` igual ao secret configurado:
   ```bash
   curl "https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<worker>.workers.dev/webhook&secret_token=<SECRET>"
   ```

6. `chatId` é definido pelo primeiro `/start` e não pode mais ser trocado por outro
   chat (proteção contra sequestro do bot). Para transferir, edite `chatId` no KV
   manualmente ou remova a chave `config`.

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

- Fiat (Frankfurter): USD, BRL, EUR, GBP, JPY, CHF, CAD, AUD, CNY, MXN, HKD, SGD, KRW, INR, TRY, ZAR, NOK, SEK, DKK, PLN, CZK, HUF, RON, NZD, THB, PHP, IDR, MYR, ILS.
  (`ARS` foi removido: o Frankfurter responde 404 para essa moeda.)
- Cripto (CoinGecko): BTC, ETH, BNB, SOL, XRP.

## Arquitetura / arquivos

- `src/index.ts` — entry, webhook, comandos do bot.
- `src/jobs.ts` — `runHourly` (câmbio + clima) e `runDaily` (subs/contas/resumo).
- `src/config.ts` — tipos e load/save no KV.
- `src/rates.ts` — `fetchPrice` (fiat + cripto), listas suportadas.
- `src/weather.ts` — `fetchWeather` (chuva, tempestade, vento).
- `src/subs.ts` — `daysUntil`, `isWeekend`, `localHour`, `localDate`, `parseDate`.
- `src/http.ts` — `fetchWithTimeout`, `fetchJsonWithRetry` (timeout + backoff).
- `src/telegram.ts` — `tgSend` (retry/chunking), `tgSetWebhook`.
- `src/types.ts` — interface `Env`.
- `wrangler.toml` — cron, KV binding, compatibility_date.

## APIs externas

- Frankfurter (câmbio fiat, fixing diário): https://api.frankfurter.dev
- CoinGecko (cripto, sem chave): https://api.coingecko.com
- Open-Meteo (clima, uso não-comercial): https://api.open-meteo.com

## Segurança e resiliência (implementado)

- `POST /webhook` só é aceito com o header `X-Telegram-Bot-Api-Secret-Token`
  correto quando `TELEGRAM_WEBHOOK_SECRET` está definido (comparação em tempo
  constante). Sem o secret, o Worker loga um aviso e aceita qualquer origem.
- `/start` só registra o `chatId` quando ainda não há dono; comandos de outros
  chats são ignorados.
- Todas as chamadas HTTP usam `AbortSignal.timeout(8000)`; cotação e clima fazem
  até 2 tentativas com backoff em 429/5xx. O Telegram tenta até 3 vezes,
  respeitando `retry_after`, e não repete erros 4xx permanentes.
- Mensagens acima de 4000 caracteres são divididas em partes.
- Validação de entrada: datas de calendário (rejeita `31-02-25`), latitude/
  longitude, hora do resumo (0-23), limiar de vento, valores de `/alert` e
  `/bill`, e pares de moeda suportados antes de gravar.
- Backup automático da config: cada `saveConfig` copia a versão anterior para
  `config:bak`; config inválida é restaurada do backup, e se o backup também
  estiver inválido o conteúdo corrompido é preservado em `config:corrupt:<ts>`.
- Deduplicação diária (clima/resumo) só é marcada depois de um envio confirmado.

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
  Sintoma típico: `npx wrangler deploy`/`whoami` fica **pendurado sem saída** e o
  processo aparece em estado `D` (I/O wait). Rode a partir de `/home/vitor/notif`
  com `node node_modules/wrangler/bin/wrangler.js deploy`.
- KV não atualiza: confirmar binding `CONFIG` no `wrangler.toml` e namespace ID.
- Webhook retorna `403`: `TELEGRAM_WEBHOOK_SECRET` está definido mas o webhook foi
  registrado sem `secret_token` (ou com valor diferente). Refaça o `setWebhook`.
- Deploy avisa que vai remover `TELEGRAM_WEBHOOK_SECRET`: o valor foi criado como
  *var* no dashboard. Vars são sobrescritas pelo deploy; use
  `wrangler secret put TELEGRAM_WEBHOOK_SECRET` (secrets não são removidos no deploy).
- `/start` não responde a um segundo chat: comportamento esperado (single-owner).
- Config "resetou": verificar log `config invalida no KV`; a versão anterior está
  em `config:bak` e a corrompida em `config:corrupt:*`.

## Melhorias pendentes (não críticas, não implementadas)

Itens de estabilidade/segurança críticos já foram aplicados (ver seção
"Segurança e resiliência"). O que segue é backlog priorizado por valor.

### Curto prazo

1. **Heartbeat / watchdog do cron** — gravar `heartbeat` no KV a cada execução,
   `/health` validar o frescor (< 2h) e alertar o dono se o cron parar. Hoje uma
   falha silenciosa do trigger/token só é percebida por ausência de mensagens.
2. **Observabilidade** — habilitar `[observability]` no `wrangler.toml` e
   padronizar logs estruturados (`command`, `pair`, `duration`, `chatId` mascarado).
3. **Atomicidade da config** — toda a config vive numa chave KV e o ciclo
   cron/comando é read-modify-write. Durable Object (ou D1) elimina lost updates;
   alternativa paliativa é separar estado (`history`/`lastValue`) do restante.
4. **Fallback de provedores de cotação** — fiat: `open.er-api.com`; cripto:
   `api.binance.com/api/v3/ticker/price`. Guardar último valor válido com timestamp
   e avisar "dado de HH:mm" quando a fonte falhar.
5. **Testes e CI** — Vitest + `wrangler unstable_dev`, GitHub Actions com
   `typecheck` + `test` + deploy; `.nvmrc` e script `test` no `package.json`.
6. **Registry de comandos** — substituir a cadeia de `if` em `handleUpdate` por um
   mapa `command -> handler`; tipar `TelegramUpdate` (hoje `any`).

### Evolução

7. **Multi-chat / allowlist** com config por chat (`cfg:{chatId}`).
8. **Teclados inline** para toggles, mute e confirmação de operações destrutivas
   (`/alert clear`, `/bill remove`).
9. **Quiet hours** (janela noturna automática) e mute por tipo de alerta.
10. **Cooldown/re-arm + aviso de retorno ao normal** para evitar spam em oscilação.
11. **Formatação monetária adaptativa** (2 casas para fiat, 6-8 para cripto) e
    mensagens de erro acionáveis (par inválido × API fora × rate limit).
12. **`/export` e `/restore`** da config em JSON, com schema versionado.
13. **Histórico independente de threshold** — registrar histórico de qualquer par
    consultado via `/quote`.
14. **UI de clima configurável** (temperatura, UV, qualidade do ar, probabilidade
    de chuva), portfólio cripto e exportação CSV/JSON do histórico.
15. **Deploy idempotente** — script único (KV create, secrets, webhook, deploy) e
    uso de `wrangler versions`/`rollback`.

## Observações

- Cron único `0 * * * *` (UTC). Assinaturas/contas verificadas na hora configurada (padrão 9h).
- Open-Meteo é não-comercial; para compartilhar o bot, migrar para WeatherAPI.com.
- Segredos (token Telegram) via `wrangler secret`, nunca no código.