import { AuditLogEvent } from "discord.js";

const KINDS = new Map([
  [AuditLogEvent.ChannelDelete, "channel"],
  [AuditLogEvent.RoleDelete, "role"],
  [AuditLogEvent.MemberBanAdd, "ban"],
]);

export const KIND_LABELS = {
  channel: "channels deleted",
  role: "roles deleted",
  ban: "bans",
};

export function categoryOf(action) {
  return KINDS.get(action) ?? null;
}

export class NukeWatch {
  constructor({ threshold = 0, windowMs = 60_000 } = {}) {
    this.threshold = threshold;
    this.windowMs = windowMs;
    this.entries = new Map();
    this.windows = new Map();
    this.fired = new Map();
  }

  record(guildId, actorId, kind, { threshold = this.threshold, windowMs = this.windowMs, now = Date.now() } = {}) {
    if (!Number.isFinite(threshold) || threshold <= 0) return { count: 0, trigger: false };

    const key = `${guildId}:${actorId}:${kind}`;
    const kept = (this.entries.get(key) ?? []).filter((at) => now - at <= windowMs);
    kept.push(now);
    this.entries.set(key, kept);
    this.windows.set(key, windowMs);

    if (kept.length < threshold) return { count: kept.length, trigger: false, key };

    const firedAt = this.fired.get(key);
    if (firedAt !== undefined && now - firedAt <= windowMs) {
      return { count: kept.length, trigger: false, key, repeat: true };
    }

    this.fired.set(key, now);
    return { count: kept.length, trigger: true, key };
  }

  sweep(now = Date.now()) {
    for (const [key, list] of this.entries) {
      const windowMs = this.windows.get(key) ?? this.windowMs;
      const kept = list.filter((at) => now - at <= windowMs);

      if (kept.length) {
        this.entries.set(key, kept);
      } else {
        this.entries.delete(key);
        this.windows.delete(key);
        this.fired.delete(key);
      }
    }

    for (const [key, at] of this.fired) {
      const windowMs = this.windows.get(key) ?? this.windowMs;
      if (now - at > windowMs) this.fired.delete(key);
    }
  }

  reset() {
    this.entries.clear();
    this.windows.clear();
    this.fired.clear();
  }
}

export function stripRefusal({
  actorId,
  ownerId,
  meId,
  canManageRoles = true,
  mePosition = Infinity,
  targetPosition = 0,
}) {
  if (!actorId) return "there is no one to strip";
  if (actorId === meId) return "that is me";
  if (ownerId && actorId === ownerId) return "the server owner cannot be stripped";
  if (!canManageRoles) return "I am missing Manage Roles";
  if (Number(targetPosition) >= Number(mePosition)) return "their highest role is not below mine";
  return null;
}

export function trusted({ roleId, member }) {
  if (!roleId) return false;
  return Boolean(member?.roles?.cache?.has(roleId));
}

export function ownerAlert({ record, extra }) {
  const who = record.targetTag ?? record.targetId ?? "someone";
  const why = record.reason ?? "no reason recorded";

  return [
    `anti-nuke tripped in **${record.guildName ?? "your server"}**`,
    `${who} — ${why}`,
    record.count ? `${record.count} destructive actions were counted.` : null,
    extra,
    "No log channel is set, so this is the only copy. `/config logs` puts the next one in the server.",
    `Case ${record.number}.`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function nukeReason({ count, kind, windowSeconds }) {
  return `${count} ${KIND_LABELS[kind] ?? "destructive actions"} in ${windowSeconds} seconds`;
}
