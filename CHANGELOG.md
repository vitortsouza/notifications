# Changelog

## 2026-12-08 (2) — Busca do Pelando corrigida e documentação no Telegram

- `parsePelandoDeals` agora suporta os dois layouts reais do Pelando:
  - feed `/c/tudo-gratis` → `initialDeals`;
  - busca `/busca/<termo>` → `initialData.deals.deals`.
  Isso corrige `/watch test dualsense` retornando "Nenhum preco encontrado".
- `/watch test` continua **imediato** (não depende do intervalo `watchCheckHours` de 3h)
  e agora responde com diagnóstico por fonte (`fetched/matched` ou `fetch_failed`).
- `InlineKeyboard` passou a aceitar botões com `url`, além de `callback_data`.
- `/toggles` ganhou o botão **📖 Documentação e exemplos** abrindo o README no GitHub;
  novo comando `/docs` envia o mesmo link.
- README virou referência completa de comandos, parâmetros e exemplos, com link público:
  https://github.com/vitortsouza/notifications/blob/main/README.md
- Testes novos para o layout `initialData.deals.deals` e para o diagnóstico por fonte.

## 2026-12-08 — 15 criptos, ofertas do Pelando e watch de produtos

### Criptos
- `SUPPORTED_CRYPTO` passa de 5 para **15**: BTC, ETH, BNB, SOL, XRP, XMR, ADA,
  DOGE, TRX, LINK, AVAX, DOT, LTC, BCH, TON.
- XMR usa CoinGecko e cache de 24h; não há fallback Binance para XMR.

### Ofertas (grátis/cupons)
- `/gratis on|off|now` e `/cupons on|off|now`, **desligados por padrão**.
- `/cupons lojas <slug,...>` e `/cupons min <temperatura>`.
- Fonte: Pelando `/c/tudo-gratis` (HTML público, sem API). Parser extrai
  `astro-island`/`initialDeals` e monta link `https://www.pelando.com.br/d/<slug>`.
- Primeira varredura cria baseline sem enviar itens antigos; dedup por
  `pelando:<id>` em `state.seenDeals` (máx. 1000 / 30 dias).
- Máx. 8 itens por mensagem por categoria; falha de envio não marca como visto.
- `/toggles` ganhou botões "Gratis" e "Cupons"; `/mute gratis|cupons` e
  `/mute produtos` são escopos separados; silêncio 22h–07h também bloqueia ofertas.

### Watch de produto
- `/watch add <id> <preco> [pelando,buscape]`, `list`, `remove`, `on|off`, `test`.
- Fontes: busca do Pelando (`/busca/<termo>`) e Buscape (`/search?q=<termo>`,
  via `__NEXT_DATA__`). Promobit ficou fora (sem endpoint público estável).
- Máx. 10 watches, 5 por ciclo, intervalo `watchCheckHours` (padrão 3h).
- Alerta no menor preço ≤ alvo; **não repete nos próximos 7 dias**.
- Mensagem inclui botão "🗑️ Remover alerta"; a remoção só acontece no callback
  `confirm:watchremove:<id>`. "✅ Manter alerta" só responde ao callback.
- Preço é indicativo (frete/cupom podem alterar o total) e inclui link da fonte.

### Qualidade
- 51 testes passando (8 arquivos), incluindo parser Pelando/Buscape, baseline,
  filtros, dedup, watch 7 dias, mute, quiet e callbacks de remoção.
- Logs estruturados para falhas de fetch/parse/envio de ofertas e watches.

## 2026-12-07 — Silêncio noturno, resumos e lembretes

### Correções
- **Sem alertas de madrugada**: silêncio noturno 22h–07h ligado por padrão
  (envios apenas entre 07:00 e 22:00). Configs antigas recebem migração única
  (`quietMigrated`) que ativa `/quiet on 22 7`.
- **Resumo diário desligado não envia mais "Assinaturas:" vazio nem cotações**:
  com `dailySummaryEnabled=false` só sai mensagem "Lembretes:" quando há
  assinatura/conta vencendo ou vencida; sem vencimentos, nada é enviado.
- Blocos "Assinaturas/contas:" e "Cotacoes do dia:" só aparecem quando têm conteúdo.

### Funcionalidades
- Alertas de cotação durante o silêncio ficam retidos em `state.pendingAlerts`
  (até 20 por par) e são entregues ao fim da janela, em "Alertas acumulados".
- Alertas de clima (chuva, tempestade, chuva forte, vento) agrupados numa única
  mensagem por ciclo; dedup por tipo só é gravado após envio confirmado.
- `/reminddays <0-30>`: antecedência dos lembretes (padrão 7 dias).
- `/paid <nome>`: renova conta/assinatura por 1 mês (se ainda ficar no passado,
  conta 1 mês a partir de hoje).
- `/weekly on [hora] | off`: resumo semanal aos domingos (padrão 18h) com variação
  7d e vencimentos da semana.
- `/toggles` ganha botões de silêncio noturno e resumo semanal; `/status` mostra
  antecedência e resumo semanal.

### Operação e qualidade
- `scripts/deploy.sh --versions` e `--rollback [version-id]`.
- Novos testes dos jobs (silêncio, clima agrupado, resumo diário/semanal,
  retenção de alertas) com KV e APIs mockados.

## 2026-12-06 (3) — Silêncio por tipo, logs e operação

- Logs estruturados em JSON (`src/log.ts`) com `level`, `event`, `ts` e campos
  (`pair`, `status`, `url`, `error`), filtráveis no Workers Logs.
- Mute por tipo de alerta: `/mute [all|rates|weather|reminders] [duracao]` e
  `/unmute [escopo]` (campos `muteRatesUntil`, `muteWeatherUntil`,
  `muteRemindersUntil`).
- `/quote` registra o par consultado no histórico, independente de ter threshold.
- `/export csv` exporta o histórico de cotações.
- `scripts/deploy.sh`: deploy idempotente (sync, typecheck, testes, deploy,
  secret/webhook opcionais e health check).
- `/status` mostra o mute de cada categoria.

## 2026-12-06 (2) — Intradiário, teclados e ajustes de operação

- Câmbio fiat passa a usar Coinbase (intraday) como fonte primária, com
  Frankfurter e open.er-api.com como fallbacks.
- `/cooldown <0-168>`: cooldown por par configurável (padrão 6h; 0 desativa).
- `/toggles`: teclado inline para pausar/retomar e alternar chuva, tempestade,
  chuva forte, vento e resumo diário.
- `/alert <par> clear` e `/bill remove <nome>` pedem confirmação por botão.
- `/status` reorganizado em blocos; variação de 7 dias no resumo diário e no
  `/quote`.
- Backup do estado em `state:bak`, com restauração automática.
- `/restore` agora valida e sanitiza o JSON (tipos, horas, coordenadas, datas,
  limiares) e nunca aceita `chatId` do payload.
- Testes: 17 casos (4 arquivos).

## 2026-12-06 — Melhorias não críticas (itens 8–18 da auditoria)

### Estado e estabilidade
- Estado de execução separado da config: nova chave KV `state` (`lastValue`,
  `history`, `above`, `cooldown`, `lastNotified`) com migração automática dos
  campos legados de `config`. Comandos gravam `config`; cron grava `state`.
- Cooldown de 6h por par e aviso de retorno ao normal após um limiar `up` alertado.
- Cotações coletadas em paralelo no ciclo horário e no resumo diário.
- `daysUntil` valida datas por round-trip (rejeita `2025-02-31`).

### Resiliência
- Fallback de provedores: Frankfurter → open.er-api.com; CoinGecko → Binance
  (pares em USD). Cache de preço de 24h em `price:<PAR>` com aviso "(defasado)".
- Heartbeat do cron em `heartbeat`; `/health` retorna JSON com status e idade do
  pulso (503 se > 2h; "unknown" no primeiro deploy).
- Observabilidade do Worker habilitada em `wrangler.toml`.

### Funcionalidades e UX
- `/quiet on [inicio] [fim] | off` (horário de silêncio; preços/estado continuam
  atualizando).
- `/export` e `/restore <json>` para backup/restauração da configuração.
- Formatação de valores adaptativa em pt-BR (fiat/cripto) em `/quote`, `/history`,
  alertas e resumo diário; mensagens de erro distinguem par inválido × fonte fora
  × dado defasado.
- `handleUpdate` tipado com `TelegramUpdate`; `normalizePair` centralizado; código
  morto removido (`fetchRate`, `fetchRainToday`).

### Qualidade
- Vitest com 13 testes (datas, chunking, pares suportados) e script `npm test`.
- GitHub Actions (`.github/workflows/ci.yml`): typecheck + testes em push/PR;
  job de deploy opcional via `vars.ENABLE_DEPLOY=true`.
- README/CHANGELOG atualizados com o comportamento novo e backlog restante.

## 2026-12-05 — Correções críticas da auditoria

### Segurança
- `/start` não permite mais takeover: `chatId` só é registrado se ainda não houver dono.
- Webhook valida `X-Telegram-Bot-Api-Secret-Token` (novo secret `TELEGRAM_WEBHOOK_SECRET`)
  com comparação em tempo constante; retorna 403 quando inválido.

### Validação
- `parseDate` rejeita datas de calendário inexistentes (ex.: 31-02) e `daysUntil`
  retorna `NaN` para entradas inválidas; jobs ignoram e logam tais registros.
- `/region`, `/wind threshold`, `/daily on`, `/alert` e `/bill add` validam
  números, faixas e valores positivos antes de gravar.
- `/alert` não apaga mais thresholds ao receber valores inválidos.
- `/subs remove` e `/bill remove` exigem nome.
- Remoção de `ARS` de moedas suportadas (Frankfurter retorna 404) e validação de
  par suportado em `/alert` e `/quote`.

### Resiliência
- Timeout de 8s em todas as chamadas HTTP; retry com backoff em 429/5xx.
- `tgSend` tenta até 3x respeitando `retry_after`, não repete 4xx e divide
  mensagens acima de 4000 caracteres.
- Deduplicação diária só é marcada após envio confirmado.
- Falha em um par de cotação não interrompe o ciclo horário.
- `localHour` usa `hourCycle: "h23"` (evita "24" à meia-noite).

### Configuração
- `saveConfig` copia a versão anterior para `config:bak`.
- Config inválida tenta restaurar do backup; se falhar, preserva o conteúdo em
  `config:corrupt:<timestamp>` antes de usar defaults.

### Infra
- Repositório git inicializado; `.gitignore` cobre `.freebuff/`, `.env*`, `*.tar.gz`.
