export interface Env {
  CONFIG: KVNamespace;
  TELEGRAM_BOT_TOKEN: string;
  /** Opcional, mas recomendado: valida o header X-Telegram-Bot-Api-Secret-Token. */
  TELEGRAM_WEBHOOK_SECRET?: string;
}

/** Subconjunto do Update do Telegram usado pelo bot. */
export type TelegramUpdate = {
  update_id?: number;
  message?: {
    text?: string;
    chat?: { id?: number };
  };
  callback_query?: {
    id: string;
    data?: string;
    message?: {
      message_id: number;
      chat?: { id?: number };
    };
  };
};
