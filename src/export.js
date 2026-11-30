const COLUMNS = [
  "number",
  "at",
  "type",
  "targetId",
  "targetTag",
  "actorId",
  "actorTag",
  "reason",
  "channelId",
  "durationMs",
  "expiresAt",
  "deleted",
];

const DATES = new Set(["at", "expiresAt"]);

function stamp(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? new Date(number).toISOString() : "";
}

export function csvCell(value) {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvOf(records = []) {
  const rows = records.map((record) =>
    COLUMNS.map((key) => csvCell(DATES.has(key) ? stamp(record[key]) : record[key])).join(","),
  );

  return [`${COLUMNS.join(",")}\n`, ...rows.map((row) => `${row}\n`)].join("");
}

export function exportOf({ guildId = null, settings = {}, records = [], now = Date.now() }) {
  const clean = Object.fromEntries(
    Object.entries(settings ?? {}).filter(([key]) => key !== "guildId"),
  );

  return {
    source: "beadle",
    guildId,
    exportedAt: new Date(now).toISOString(),
    count: records.length,
    settings: clean,
    cases: records,
  };
}
