export async function tgSend(token: string, chatId: number, text: string): Promise<boolean> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error("tgSend failed", res.status, body);
      // retry once without any special handling
      const res2 = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text }),
      });
      if (!res2.ok) {
        console.error("tgSend retry failed", res2.status, await res2.text().catch(() => ""));
      }
      return res2.ok;
    }
    return true;
  } catch (e) {
    console.error("tgSend exception", e);
    return false;
  }
}

export async function tgSetWebhook(token: string, url: string): Promise<any> {
  const res = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url }),
  });
  return res.json();
}
