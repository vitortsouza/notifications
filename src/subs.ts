export function daysUntil(dateStr: string, tz: string): number {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const today = fmt.format(new Date());
  const t = new Date(today + "T00:00:00Z").getTime();
  const d = new Date(dateStr + "T00:00:00Z").getTime();
  return Math.round((d - t) / 86400000);
}

export function isWeekend(tz: string): boolean {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(
    new Date(),
  );
  return day === "Sat" || day === "Sun";
}

export function localHour(tz: string): number {
  return parseInt(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", hour12: false }).format(
      new Date(),
    ),
    10,
  );
}

export function localDate(tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
}

export function parseDate(input: string): string | null {
  const m = input.match(/^(\d{1,4})[-\/](\d{1,2})[-\/](\d{1,4})$/);
  if (!m) return null;
  const a = m[1], b = m[2], c = m[3];
  if (a.length === 4) {
    const y = a, mo = b.padStart(2, "0"), d = c.padStart(2, "0");
    if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31) return null;
    return `${y}-${mo}-${d}`;
  }
  const d = a.padStart(2, "0");
  const mo = b.padStart(2, "0");
  let y = c;
  if (y.length === 2) y = "20" + y;
  if (y.length !== 4) return null;
  if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31) return null;
  return `${y}-${mo}-${d}`;
}
