function parseIsoUtc(dateStr: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const t = Date.parse(dateStr + "T00:00:00Z");
  if (Number.isNaN(t)) return null;
  // Date.parse aceita overflow (2025-02-31 vira 03-03); exige round-trip exato.
  if (new Date(t).toISOString().slice(0, 10) !== dateStr) return null;
  return t;
}

export function daysUntil(dateStr: string, tz: string): number {
  const target = parseIsoUtc(dateStr);
  if (target === null) return NaN;
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const today = fmt.format(new Date());
  const t = new Date(today + "T00:00:00Z").getTime();
  return Math.round((target - t) / 86400000);
}

export function isWeekend(tz: string): boolean {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(
    new Date(),
  );
  return day === "Sat" || day === "Sun";
}

export function localHour(tz: string): number {
  return parseInt(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(new Date()),
    10,
  );
}

export function localDate(tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
}

/** Data de calendário válida (rejeita 31-02, 30-02, etc.) no formato YYYY-MM-DD. */
function isValidIsoDate(iso: string): boolean {
  const t = Date.parse(iso + "T00:00:00Z");
  if (Number.isNaN(t)) return false;
  return new Date(t).toISOString().slice(0, 10) === iso;
}

export function parseDate(input: string): string | null {
  const m = input.match(/^(\d{1,4})[-\/](\d{1,2})[-\/](\d{1,4})$/);
  if (!m) return null;
  const a = m[1], b = m[2], c = m[3];
  let iso: string;
  if (a.length === 4) {
    const y = a, mo = b.padStart(2, "0"), d = c.padStart(2, "0");
    iso = `${y}-${mo}-${d}`;
  } else {
    const d = a.padStart(2, "0");
    const mo = b.padStart(2, "0");
    let y = c;
    if (y.length === 2) y = "20" + y;
    if (y.length !== 4) return null;
    iso = `${y}-${mo}-${d}`;
  }
  if (+iso.slice(5, 7) < 1 || +iso.slice(5, 7) > 12) return null;
  if (+iso.slice(8, 10) < 1 || +iso.slice(8, 10) > 31) return null;
  return isValidIsoDate(iso) ? iso : null;
}
