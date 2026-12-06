export interface Env {
  CONFIG: KVNamespace;
  TELEGRAM_BOT_TOKEN: string;
  /** Opcional, mas recomendado: valida o header X-Telegram-Bot-Api-Secret-Token. */
  TELEGRAM_WEBHOOK_SECRET?: string;
}
