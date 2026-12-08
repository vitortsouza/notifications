import { fetchWithTimeout, sleep } from "./http";
import { log, errorFields } from "./log";

const MAX_MESSAGE_LENGTH = 4000;
const MAX_ATTEMPTS = 3;

/** Divide mensagens longas (limite do Telegram: 4096) preferindo quebras de linha. */
export function chunkText(text: string, limit = MAX_MESSAGE_LENGTH): string[] {
  if (text.length <= limit) return [text];
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n", limit);
    if (cut <= 0) cut = limit;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  if (rest.length) chunks.push(rest);
  return chunks;
}

export type InlineKeyboardButton = {
  text: string;
  /** Botao de acao interna. */
  callback_data?: string;
  /** Botao que abre uma URL publica (ex.: documentacao no GitHub). */
  url?: string;
};

export type InlineKeyboard = InlineKeyboardButton[][];

function retryAfterSeconds(body: string): number | null {
  try {
    const parsed = JSON.parse(body) as { parameters?: { retry_after?: number } };
    const value = parsed.parameters?.retry_after;
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

async function sendOnce(
  token: string,
  chatId: number,
  text: string,
  replyMarkup?: unknown,
): Promise<boolean> {
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      const payload: Record<string, unknown> = { chat_id: chatId, text };
      if (replyMarkup) payload.reply_markup = replyMarkup;
      const res = await fetchWithTimeout(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) return true;

      const body = await res.text().catch(() => "");
      if (res.status === 429) {
        const wait = retryAfterSeconds(body) ?? 2 ** attempt;
        await sleep(wait * 1000);
        continue;
      }
      if (res.status >= 500) {
        await sleep(500 * 2 ** attempt);
        continue;
      }
      // 4xx (chat invalido, token invalido, texto invalido) nao adianta repetir
      log("error", "tg_send_failed", { status: res.status, body: body.slice(0, 300) });
      return false;
    } catch (e) {
      log("error", "tg_send_exception", errorFields(e));
      await sleep(500 * 2 ** attempt);
    }
  }
  return false;
}

export async function tgSend(token: string, chatId: number, text: string): Promise<boolean> {
  const chunks = chunkText(text);
  let allOk = true;
  for (const chunk of chunks) {
    if (!(await sendOnce(token, chatId, chunk))) allOk = false;
  }
  return allOk;
}

export async function tgSendKeyboard(
  token: string,
  chatId: number,
  text: string,
  keyboard: InlineKeyboard,
): Promise<boolean> {
  return sendOnce(token, chatId, text, { inline_keyboard: keyboard });
}

export async function tgEditMessage(
  token: string,
  chatId: number,
  messageId: number,
  text: string,
  keyboard?: InlineKeyboard,
): Promise<boolean> {
  try {
    const payload: Record<string, unknown> = { chat_id: chatId, message_id: messageId, text };
    if (keyboard) payload.reply_markup = { inline_keyboard: keyboard };
    const res = await fetchWithTimeout(`https://api.telegram.org/bot${token}/editMessageText`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      log("error", "tg_edit_failed", { status: res.status, body: (await res.text().catch(() => "")).slice(0, 200) });
      return false;
    }
    return true;
  } catch (e) {
    log("error", "tg_edit_exception", errorFields(e));
    return false;
  }
}

export async function tgAnswerCallback(token: string, callbackQueryId: string, text?: string): Promise<void> {
  try {
    await fetchWithTimeout(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ callback_query_id: callbackQueryId, text }),
    });
  } catch (e) {
    log("error", "tg_answer_exception", errorFields(e));
  }
}

export async function tgSetWebhook(token: string, url: string): Promise<any> {
  const res = await fetchWithTimeout(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url }),
  });
  return res.json();
}
