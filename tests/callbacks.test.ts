import { beforeEach, describe, expect, it, vi } from "vitest";

const loadConfig = vi.fn();
const saveConfig = vi.fn(async (..._args: unknown[]) => undefined);
const tgAnswerCallback = vi.fn(async (..._args: unknown[]) => undefined);
const tgEditMessage = vi.fn(async (..._args: unknown[]) => true);

vi.mock("../src/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/config")>();
  return {
    ...actual,
    loadConfig: (...args: unknown[]) => loadConfig(...args),
    saveConfig: (...args: unknown[]) => saveConfig(...args),
  };
});

vi.mock("../src/telegram", () => ({
  tgSend: vi.fn(async () => true),
  tgSendKeyboard: vi.fn(async () => true),
  tgEditMessage: (...args: unknown[]) => tgEditMessage(...args),
  tgAnswerCallback: (...args: unknown[]) => tgAnswerCallback(...args),
  tgSetWebhook: vi.fn(),
}));

import { handleCallback } from "../src/index";
import { defaultConfig } from "../src/config";
import type { Env } from "../src/types";

const env = { TELEGRAM_BOT_TOKEN: "token" } as Env;

function callback(data: string) {
  return {
    id: "callback-1",
    data,
    message: { message_id: 99, chat: { id: 1 } },
  };
}

beforeEach(() => {
  loadConfig.mockReset();
  saveConfig.mockClear();
  tgAnswerCallback.mockClear();
  tgEditMessage.mockClear();
  loadConfig.mockResolvedValue({
    ...defaultConfig(),
    chatId: 1,
    productWatches: [
      { id: "dualsense", name: "dualsense", query: "dualsense", target: 250, sources: ["pelando", "buscape"], enabled: true },
    ],
  });
});

describe("handleCallback - watch", () => {
  it("remove o watch somente no callback de confirmacao", async () => {
    await handleCallback(callback("confirm:watchremove:dualsense"), env);
    expect(saveConfig).toHaveBeenCalledTimes(1);
    const saved = saveConfig.mock.calls[0][1] as ReturnType<typeof defaultConfig>;
    expect(saved.productWatches).toEqual([]);
    expect(tgAnswerCallback).toHaveBeenCalledWith("token", "callback-1", "Alerta removido");
    expect(tgEditMessage).toHaveBeenCalled();
  });

  it("manter alerta nao salva nem edita a mensagem", async () => {
    await handleCallback(callback("cb:keepwatch:dualsense"), env);
    expect(saveConfig).not.toHaveBeenCalled();
    expect(tgEditMessage).not.toHaveBeenCalled();
    expect(tgAnswerCallback).toHaveBeenCalledWith("token", "callback-1", "Alerta mantido");
  });

  it("callback de outro chat nao e autorizado", async () => {
    await handleCallback({
      id: "callback-2",
      data: "confirm:watchremove:dualsense",
      message: { message_id: 99, chat: { id: 999 } },
    }, env);
    expect(saveConfig).not.toHaveBeenCalled();
    expect(tgAnswerCallback).toHaveBeenCalledWith("token", "callback-2", "Nao autorizado");
  });
});
