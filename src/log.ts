type Level = "info" | "warn" | "error";

/** Log em uma linha JSON, facilitando filtro no Workers Logs / wrangler tail. */
export function log(level: Level, event: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ level, event, ts: new Date().toISOString(), ...fields });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export function errorFields(e: unknown): { error: string } {
  return { error: e instanceof Error ? e.message : String(e) };
}
