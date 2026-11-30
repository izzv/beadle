export const RAID_MINUTES = 30;

export class JoinWatch {
  constructor({ threshold = 0, windowMs = 20_000 } = {}) {
    this.threshold = threshold;
    this.windowMs = windowMs;
    this.entries = new Map();
    this.windows = new Map();
  }

  join(guildId, { threshold = this.threshold, windowMs = this.windowMs, now = Date.now() } = {}) {
    if (!Number.isFinite(threshold) || threshold <= 0) return { count: 0, trigger: false };

    const kept = (this.entries.get(guildId) ?? []).filter((at) => now - at <= windowMs);
    kept.push(now);
    this.entries.set(guildId, kept);
    this.windows.set(guildId, windowMs);

    return { count: kept.length, trigger: kept.length >= threshold };
  }

  forget(guildId) {
    this.entries.delete(guildId);
    this.windows.delete(guildId);
  }

  sweep(now = Date.now()) {
    for (const [guildId, list] of this.entries) {
      const windowMs = this.windows.get(guildId) ?? this.windowMs;
      const kept = list.filter((at) => now - at <= windowMs);

      if (kept.length) {
        this.entries.set(guildId, kept);
      } else {
        this.entries.delete(guildId);
        this.windows.delete(guildId);
      }
    }
  }

  reset() {
    this.entries.clear();
    this.windows.clear();
  }
}

export function raidActive({ settings = null, until = 0, now = Date.now() } = {}) {
  return Boolean(settings?.raid) || Number(until) > now;
}

export function raidReason({ count, windowSeconds, until }) {
  return `${count} accounts joined in ${windowSeconds} seconds, so the raid guard is on until ${new Date(
    until,
  ).toISOString().slice(0, 16).replace("T", " ")}`;
}

export function raidAlert({ guildName, count, windowSeconds, until }) {
  return [
    `${count} accounts joined **${guildName ?? "your server"}** in ${windowSeconds} seconds.`,
    `The raid guard is on until <t:${Math.floor(Number(until) / 1_000)}:t>, so accounts younger than the minimum age are kicked as they arrive.`,
    "No log channel is set, so this is the only copy. `/config logs` puts the next one in the server.",
  ].join("\n");
}
