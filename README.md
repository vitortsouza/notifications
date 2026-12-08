# notifications (Cloudflare Worker)

Bot do Telegram para alertas de câmbio (fiat + 15 criptos), clima (chuva/tempestade/vento), vencimento de assinaturas e contas, ofertas/cupons do Pelando e monitoramento de preço de produtos no Pelando/Buscape. Roda em Cloudflare Workers com KV para configuração.

## Visão geral

- Webhook do Telegram + cron único `0 * * * *` (UTC).
- Webhook autenticado via `secret_token` (header `X-Telegram-Bot-Api-Secret-Token`).
- Chamadas externas com timeout (8s), retry com backoff e mensagens longas divididas em partes.
- Configuração persistida em KV (namespace `CONFIG`) com backup automático em `config:bak`.
- Timezone padrão `America/Sao_Paulo`; dias úteis calculados em código.
- Dedup por transição para câmbio; clima notifica uma vez por dia por tipo.
- Mute temporário, pause/resume, modo somente dias úteis.
- Silêncio noturno 22h–07h também cobre ofertas, cupons e watches de produto.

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

Link público da documentação (também disponível no botão **📖 Documentação e exemplos** do `/toggles` e no comando `/docs`):

```text
https://github.com/vitortsouza/notifications/blob/main/README.md
```

| Comando | Parâmetros | Exemplo | O que faz |
|---|---|---|---|
| `/start` | — | `/start` | Registra o primeiro chat como dono do bot. |
| `/help` | — | `/help` | Lista resumida dos comandos. |
| `/docs` | — | `/docs` | Envia o link completo desta documentação com botão para abrir. |
| `/status` | — | `/status` | Mostra estado, mutes, silêncio, alertas, ofertas e watches. |
| `/toggles` | — | `/toggles` | Teclado inline com pause/resume, alertas, ofertas e botão de documentação. |
| `/pause` | — | `/pause` | Pausa todos os envios automáticos. |
| `/resume` | — | `/resume` | Retoma os envios. |
| `/mute` | `[all\|rates\|weather\|reminders\|gratis\|cupons\|produtos] [30m\|2h\|1d]` | `/mute 2h`, `/mute clima 30m`, `/mute produtos 1d` | Silencia tudo ou um escopo por tempo. Padrão: 1h. |
| `/unmute` | `[escopo]` | `/unmute rates`, `/unmute` | Remove mute do escopo (sem argumento, remove todos). |
| `/region` | `<lat>,<lon>` | `/region -23.55,-46.63` | Define a região usada pelo clima. |
| `/alert` | `<PAR> up <v...> \| down <v...> \| clear \| list` | `/alert USD/BRL up 6.00 6.10`, `/alert XMR/USD down 150`, `/alert BTC/USD clear`, `/alert list` | Configura/remove limiares de câmbio/cripto. `clear` pede confirmação. |
| `/currencies` | — | `/currencies` | Lista fiat e as 15 criptos suportadas. |
| `/quote` | `<PAR ou MOEDA>` | `/quote USD/BRL`, `/quote BTC`, `/quote XMR` | Cotação atual com variação do histórico; grava histórico. |
| `/history` | `<PAR ou MOEDA>` | `/history USD/BRL` | Histórico recente (até 14 linhas). |
| `/rain` | `on\|off` | `/rain off` | Liga/desliga alerta de chuva. |
| `/storm` | `on\|off` | `/storm on` | Liga/desliga alerta de tempestade. |
| `/heavy` | `on\|off` | `/heavy on` | Liga/desliga alerta de chuva forte. |
| `/wind` | `on\|off \| threshold <km/h>` | `/wind on`, `/wind threshold 45` | Liga/desliga vento forte ou define o limiar. |
| `/weekdays` | `on\|off` | `/weekdays on` | Alertas automáticos só em dias úteis. |
| `/subs` | `add <nome> <DD-MM-YY> \| remove <nome> \| list` | `/subs add Netflix 31-12-26` | Gerencia assinaturas e lembretes de vencimento. |
| `/bill` | `add <nome> <DD-MM-YY> [valor] \| remove <nome> \| list` | `/bill add Luz 10-01-27 149.90` | Gerencia contas; `remove` pede confirmação. |
| `/paid` | `<nome>` | `/paid Netflix` | Renova a data da conta/assinatura em 1 mês. |
| `/reminddays` | `<0-30>` | `/reminddays 3` | Antecedência dos lembretes de vencimento. |
| `/daily` | `on [hora] \| off` | `/daily on 9`, `/daily off` | Resumo diário com cotações; desligado envia só lembretes. |
| `/weekly` | `on [hora] \| off` | `/weekly on 18` | Resumo semanal aos domingos, padrão 18h. |
| `/quiet` | `on [inicio] [fim] \| off` | `/quiet on 22 7`, `/quiet off` | Silêncio noturno; padrão ligado 22h–07h. |
| `/cooldown` | `<0-168>` | `/cooldown 6` | Intervalo mínimo entre alertas do mesmo par; 0 desativa. |
| `/gratis` | `on\|off\|now` | `/gratis on`, `/gratis now` | Ofertas gratuitas do Pelando. `now` consulta na hora, sem baseline. |
| `/cupons` | `on\|off\|now\|lojas <slug,...>\|min <temp>` | `/cupons on`, `/cupons lojas shopee,mercadolivre`, `/cupons min 50` | Cupons do Pelando, desligados por padrão. |
| `/watch add` | `<id> <preco-alvo> [pelando,buscape]` | `/watch add dualsense 250`, `/watch add dualsense 250 pelando` | Cria monitor de produto; máx. 10. |
| `/watch list` | — | `/watch list` | Lista watches, alvo, fontes e termo. |
| `/watch remove` | `<id>` | `/watch remove dualsense` | Remove imediatamente. |
| `/watch on\|off` | `<id>` | `/watch off dualsense` | Liga/desliga um watch. |
| `/watch test` | `<id\|termo>` | `/watch test dualsense` | **Consulta imediata**, não espera o intervalo de 3h; mostra diagnóstico por fonte. |
| `/export` | `[csv]` | `/export`, `/export csv` | Exporta config JSON ou histórico de cotações CSV. |
| `/restore` | `<json do /export>` | `/restore {"paused":false,...}` | Restaura config sanitizada; nunca troca o dono. |
| `/notify` | — | `/notify` | Envia mensagem de teste. |

## Datas

Padrão de entrada: `DD-MM-YY` (aceita também `DD-MM-YYYY`, `DD/MM/YY`, `YYYY-MM-DD`). Convertido internamente para `YYYY-MM-DD`.

## Moedas e criptos suportados

- Fiat (Frankfurter): USD, BRL, EUR, GBP, JPY, CHF, CAD, AUD, CNY, MXN, HKD, SGD, KRW, INR, TRY, ZAR, NOK, SEK, DKK, PLN, CZK, HUF, RON, NZD, THB, PHP, IDR, MYR, ILS.
  (`ARS` foi removido: o Frankfurter responde 404 para essa moeda.)
- Cripto (CoinGecko, 15): BTC, ETH, BNB, SOL, XRP, XMR, ADA, DOGE, TRX, LINK, AVAX, DOT, LTC, BCH, TON.
  XMR não tem fallback na Binance; usa CoinGecko e cache de 24h.

## Arquitetura / arquivos

- `src/index.ts` — entry, webhook, comandos do bot.
- `src/jobs.ts` — `runHourly` (câmbio + clima + ofertas/watches), `runDaily` e `runWeekly`.
- `src/deals.ts` — parser/fetch do Pelando (grátis/cupons/busca) e Buscape (`__NEXT_DATA__`).
- `src/watch.ts` — monitores de produto, menor preço, alerta com teclado e regra de 7 dias.
- `src/config.ts` — tipos e load/save no KV.
- `src/rates.ts` — `fetchPrice` (fiat + cripto), listas suportadas.
- `src/weather.ts` — `fetchWeather` (chuva, tempestade, vento).
- `src/subs.ts` — `daysUntil`, `isWeekend`, `localHour`, `localDate`, `parseDate`.
- `src/http.ts` — `fetchWithTimeout`, `fetchJsonWithRetry`, `fetchTextWithRetry` (timeout + backoff).
- `src/state.ts` — estado de execução separado da config (histórico, dedup, seenDeals, watchState).
- `src/telegram.ts` — `tgSend`/`tgSendKeyboard` (retry/chunking), `tgSetWebhook`.
- `src/types.ts` — `Env` e `TelegramUpdate`.
- `tests/` — Vitest para datas, chunking, pares, ofertas, watches e callbacks.
- `.github/workflows/ci.yml` — typecheck + testes (+ deploy opcional).
- `wrangler.toml` — cron, KV binding, compatibility_date.

## APIs externas

- Coinbase (câmbio fiat intraday, sem chave): https://api.coinbase.com
- Frankfurter (câmbio fiat, fixing diário — fallback): https://api.frankfurter.dev
  - fallback final: https://open.er-api.com
- CoinGecko (cripto, sem chave): https://api.coingecko.com
  - fallback (pares em USD): https://api.binance.com
- Open-Meteo (clima, uso não-comercial): https://api.open-meteo.com
- Pelando (HTML público, sem chave): https://www.pelando.com.br
  - `/c/tudo-gratis` usa `astro-island` com `initialDeals` (grátis/cupons).
  - `/busca/<termo>` usa `astro-island` com `initialData.deals.deals` (produtos).
- Buscape (HTML público, sem chave): https://www.buscape.com.br/search?q=<termo>
  - Resultados no `__NEXT_DATA__`; Zoom e Promobit não são usados nesta versão.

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
- **Estado separado da config** (`state`): histórico, último preço, cooldown e flags
  de dedup saem do objeto de configuração. Comandos gravam só `config`; o cron grava
  só `state`, reduzindo lost updates. Há migração automática dos campos legados.
- **Fallback de cotações**: fiat com Coinbase (intraday) → Frankfurter → open.er-api.com;
  cripto com CoinGecko → Binance (pares em USD), com cache de 24h. Se as fontes
  caírem, o último valor é usado e a mensagem avisa "(defasado)".
- **Cooldown configurável** (`/cooldown`, padrão 6h) e aviso de retorno ao normal
  quando o preço volta abaixo de um limiar `up` já alertado.
- **Teclados inline** (`/toggles`) para pausar e alternar alertas, botão de URL para
  a documentação completa no GitHub, e confirmação por botão em `/alert ... clear`,
  `/bill remove` e remoção de watch.
- **Backup do estado** em `state:bak` (além de `config:bak`), com restauração
  automática se o JSON principal estiver inválido.
- **`/restore` sanitizado**: valida tipos, horas, coordenadas, datas e limiares e
  nunca permite trocar o `chatId` pelo payload.
- **Heartbeat do cron** em `heartbeat`; `/health` retorna JSON com
  `status`/`heartbeatAgeMinutes` e HTTP 503 se o último pulso tem mais de 2h.
- **Horário de silêncio ligado por padrão (22h–07h)**: nada é enviado entre 22:00 e
  07:00. Clima é reavaliado às 07:00 (não se perde); alertas de cotação ficam em
  `state.pendingAlerts` e são entregues ao fim da janela. Configs antigas recebem
  migração única (`quietMigrated`).
- **Clima agrupado**: chuva, tempestade, chuva forte e vento saem numa única mensagem
  por ciclo (não mais 1 mensagem por tipo).
- **Resumo diário** só inclui cotações quando está ligado; desligado, envia apenas
  "Lembretes:" quando há vencimento próximo (nunca mais cabeçalho vazio).
- **Resumo semanal** (`/weekly`, domingo) com variação 7d e vencimentos da semana.
- **Ofertas do Pelando** (`/gratis`, `/cupons`): desligadas por padrão, baseline na
  primeira ativação (não reenvia itens antigos), dedup por `pelando:<id>` em
  `state.seenDeals` (máx. 1000 / 30 dias), máx. 8 itens por mensagem por categoria,
  filtro por loja/temperatura e mutes próprios. Falha de envio não marca como visto.
- **Watch de produto** (`/watch`): Pelando + Buscape, máx. 10 watches, 5 por ciclo,
  intervalo de `watchCheckHours` (padrão 3h). Alerta no menor preço ≤ alvo e **não
  repete nos próximos 7 dias**; a mensagem tem botões "Remover alerta"/"Manter alerta"
  e a remoção só acontece no callback `confirm:watchremove:<id>`.
- **Scraping com limites**: HTML público com User-Agent de navegador, timeout 8s,
  no máximo 2 tentativas, sem login e sem retry agressivo. Erros viram logs
  (`deals_unavailable`, `pelando_parse_failed`, `buscape_parse_failed`,
  `watch_no_results`) e `/status` mostra última checagem/erro; o preço enviado é
  indicativo (frete/cupom podem alterar o total).
- `/export` e `/restore` para backup manual da configuração.
- Observabilidade do Worker habilitada (`[observability]` no `wrangler.toml`).
- Testes unitários (Vitest) e CI (typecheck + testes) no GitHub Actions.

## Configuração (KV)

Chaves:
- `config` (JSON, configuração do usuário)
- `state` (JSON, estado de execução: `lastValue`, `history`, `above`, `cooldown`,
  `lastNotified`, `pendingAlerts`, `seenDeals`, `dealsBaselineDone`, `watchState`,
  `lastDealCheck`, `lastDealError`)
- `heartbeat` (timestamp ms da última execução do cron)
- `price:<PAR>` (cache de cotação, TTL 24h)
- `config:bak` (versão anterior da config), `state:bak` (versão anterior do estado)
  e `config:corrupt:<ts>` (diagnóstico)

Campos de `config`:
- `chatId`, `paused`, `mutedUntil`, `mute*Until`, `timezone`, `weekdaysOnly`
- `region: { lat, lon }`
- `rainEnabled`, `stormEnabled`, `heavyRainEnabled`, `windEnabled`, `windThreshold`
- `thresholds: { "USD/BRL": { up, down } }`
- `subs: [{ name, date }]`, `bills: [{ name, date, amount }]`
- `dailySummaryEnabled`, `dailySummaryHour`
- `quietEnabled`, `quietStart`, `quietEnd`
- `remindDays`, `weeklySummaryEnabled`, `weeklySummaryHour`, `quietMigrated`
- `freebiesEnabled=false`, `couponsEnabled=false`, `couponStores`,
  `couponMinTemperature`
- `productWatches: [{ id, name, query, target, sources, enabled }]` (máx. 10)
  e `watchCheckHours` (padrão 3)

## Manutenção / deploy

Deploy via WSL (evitar `/mnt/c` lento):
```bash
# script idempotente (sync + typecheck + testes + deploy + health)
./scripts/deploy.sh
# opcional: também gravar o secret do webhook e registrá-lo
WORKER_URL=https://notifications.sky-rel-9ae.workers.dev \
TELEGRAM_BOT_TOKEN=... WEBHOOK_SECRET=... ./scripts/deploy.sh --webhook
# versionamento / rollback
./scripts/deploy.sh --versions
./scripts/deploy.sh --rollback            # versão anterior
./scripts/deploy.sh --rollback <version-id>
```

Manual:
```bash
# sync código para WSL (segredos em ~/.notif-webhook-secret ficam fora)
rsync -a --delete --exclude=node_modules --exclude=.wrangler --exclude=.git \
  /mnt/c/Scripts/notifications/ /home/vitor/notif/
cd /home/vitor/notif
npm install            # primeira vez / quando mudar dependências
npm run typecheck
npm test
node node_modules/wrangler/bin/wrangler.js deploy
```

Após deploy, verificar `/health` (JSON):
```bash
curl -s https://notifications.sky-rel-9ae.workers.dev/health
# {"status":"ok","heartbeatAgeMinutes":12}
```
`status: "unknown"` = cron ainda não rodou desde o deploy (não é erro);
`503 stale` = cron parado há mais de 2h.

## Troubleshooting

- `/help` não responde: normalizar comando (strip `@username` e args) já implementado; verificar `wrangler tail` e logs.
- `/quote` falha: par precisa ter `/` ou moeda única suportada; verificar conectividade às APIs.
- `/watch test dualsense` diz "Nenhum preco encontrado": o teste é imediato e não depende
  do intervalo de 3h. A resposta mostra `fetched/matched` por fonte ou `fetch_failed`.
  `fetched=0` pode indicar mudança de layout/bloqueio; `matched=0` com `fetched>0`
  indica que os títulos não continham o termo ou não tinham preço. Tente um termo mais
  simples ou apenas `pelando`/`buscape` em `/watch add`.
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

Itens do backlog original aplicados: heartbeat/health, observabilidade, separação
de estado, fallback/cache, testes/CI, quiet hours, cooldown configurável, retorno ao
normal, formatação adaptativa, `/export`/`/restore` sanitizado, teclados inline,
confirmação de remoções, câmbio fiat intraday (Coinbase), backup do estado, logs
estruturados (JSON), mute por tipo de alerta, histórico via `/quote` e export CSV.
Em 2026-12-07 foram aplicados: silêncio noturno 22h–07h por padrão (com retenção de
alertas), clima agrupado numa mensagem, correção do resumo diário desligado,
`/reminddays`, `/paid`, resumo semanal, toggles de silêncio/semanal, testes dos jobs
e `scripts/deploy.sh --versions|--rollback`.
Em 2026-12-08 foram aplicados: 15 criptos (incluindo XMR), grátis/cupons do Pelando,
monitores de produto no Pelando/Buscape com toggle de remoção, dedupe/baseline,
filtros, mutes e testes de parsing/callbacks.
O que permanece:

### Curto prazo

1. **Atomicidade de escrita (Durable Object ou D1)** — a separação
   `config`/`state` reduz o problema, mas não elimina lost updates em acessos
   concorrentes ao mesmo objeto. Não aplicado por exigir binding/infra nova e
   migração de estado; a janela de risco é pequena (1 cron/hora + comandos do dono).
2. **Registry de comandos** — `handleUpdate` ainda é uma cadeia de `if`; extrair
   para mapa `command -> handler` (refactor de manutenção, sem ganho funcional;
   adiado para não misturar refactor grande com mudanças de comportamento).
3. **Alerta ativo de cron parado** — `/health` detecta staleness, mas nada avisa o
   dono. Ação externa: apontar UptimeRobot/BetterStack para
   `https://notifications.sky-rel-9ae.workers.dev/health` (alerta com HTTP 503).

### Evolução

4. **Multi-chat / allowlist** com config por chat (`cfg:{chatId}`) — adiado por mudar
   o modelo de segurança (single-owner) e exigir migração de `config`/`state` por chat.
5. **UI de clima configurável** (temperatura, UV, qualidade do ar, probabilidade
   de chuva) e portfólio cripto — feature nova, requer mais chamadas de API.
6. **Promobit/Zoom como fontes adicionais** — Promobit não tem endpoint público
   estável para resultados e Zoom ficou fora por decisão de escopo; só incluir após
   validar API/HTML e limites de CPU/subrequests do Worker.

## Observações

- Cron único `0 * * * *` (UTC). Assinaturas/contas verificadas na hora configurada (padrão 9h).
- Open-Meteo é não-comercial; para compartilhar o bot, migrar para WeatherAPI.com.
- Segredos (token Telegram) via `wrangler secret`, nunca no código.