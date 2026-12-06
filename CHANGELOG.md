# Changelog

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
