const UNIT_MS = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

const WORDS = {
  s: "s",
  sec: "s",
  secs: "s",
  second: "s",
  seconds: "s",
  m: "m",
  min: "m",
  mins: "m",
  minute: "m",
  minutes: "m",
  h: "h",
  hr: "h",
  hrs: "h",
  hour: "h",
  hours: "h",
  d: "d",
  day: "d",
  days: "d",
  w: "w",
  week: "w",
  weeks: "w",
};

export const TIMEOUT_MAX = 28 * UNIT_MS.d;
export const BAN_MAX = 365 * UNIT_MS.d;
export const TIMEOUT_MIN = 60 * UNIT_MS.s;

export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";

  let left = Math.round(ms / 1_000);
  const parts = [];

  for (const [name, size] of [
    ["d", 86_400],
    ["h", 3_600],
    ["m", 60],
    ["s", 1],
  ]) {
    if (left < size || parts.length === 2) continue;
    parts.push(`${Math.floor(left / size)}${name}`);
    left %= size;
  }

  return parts.join(" ") || "0s";
}

export function fromWords(input) {
  const text = String(input ?? "")
    .toLowerCase()
    .trim();

  if (!text) return { error: "give a length like 10m, 2h or 3d" };

  if (/^\d+$/.test(text)) {
    if (Number(text) < 1) return { error: "that is not a length" };
    return { ms: Number(text) * UNIT_MS.m };
  }

  let total = 0;
  let rest = text;
  const pattern = /(\d+(?:\.\d+)?)\s*([a-z]+)/g;
  let match;

  while ((match = pattern.exec(text)) !== null) {
    const unit = WORDS[match[2]];
    if (!unit) return { error: `there is no unit called ${match[2]}` };
    total += Number(match[1]) * UNIT_MS[unit];
    rest = rest.replace(match[0], " ");
  }

  if (!total) return { error: "give a length like 10m, 2h or 3d" };
  if (rest.replace(/[\s,]+/g, "")) return { error: `I do not understand ${JSON.stringify(input)}` };

  return { ms: Math.round(total) };
}

export function parseDuration(input, { max = Infinity, min = 1_000 } = {}) {
  const parsed = fromWords(input);
  if (parsed.error) return parsed;

  if (parsed.ms < min) {
    return { error: `the shortest I can do is ${formatDuration(min)}` };
  }

  if (parsed.ms > max) {
    return { error: `the longest I can do is ${formatDuration(max)}` };
  }

  return parsed;
}

export function timeLeft(endsAt, now = Date.now()) {
  if (!Number.isFinite(endsAt)) return null;
  const left = endsAt - now;
  return left > 0 ? formatDuration(left) : null;
}

export function expiry(ms, now = Date.now()) {
  return Number.isFinite(ms) && ms > 0 ? now + ms : null;
}
