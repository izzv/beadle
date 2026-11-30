const text = (value) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};

const integer = (value, fallback, min, max) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
};

const flag = (value, fallback) => {
  const word = String(value ?? "").trim().toLowerCase();
  if (!word) return fallback;
  if (["on", "true", "yes", "1"].includes(word)) return true;
  if (["off", "false", "no", "0"].includes(word)) return false;
  return fallback;
};

export function config(env = process.env) {
  return {
    token: text(env.DISCORD_TOKEN),
    clientId: text(env.CLIENT_ID),
    guildId: text(env.GUILD_ID),
    dbFile: text(env.DB_FILE) ?? "data/beadle.db",
    automod: flag(env.AUTOMOD_DEFAULT, true),
    sweepSeconds: integer(env.SWEEP_INTERVAL, 30, 5, 3_600),
  };
}

export function problems(settings) {
  const missing = [];
  if (!settings.token) missing.push("DISCORD_TOKEN");
  if (!settings.clientId) missing.push("CLIENT_ID");
  return missing;
}
