import { AuditLogEvent, PermissionFlagsBits } from "discord.js";

const KINDS = new Map([
  [AuditLogEvent.ChannelDelete, "channel"],
  [AuditLogEvent.RoleDelete, "role"],
  [AuditLogEvent.MemberBanAdd, "ban"],
  [AuditLogEvent.RoleUpdate, "escalation"],
]);

export const KIND_LABELS = {
  channel: "channels deleted",
  role: "roles deleted",
  ban: "bans",
  escalation: "permission grants",
};

const DANGEROUS = [
  ["Administrator", PermissionFlagsBits.Administrator],
  ["ManageGuild", PermissionFlagsBits.ManageGuild],
  ["ManageRoles", PermissionFlagsBits.ManageRoles],
  ["ManageChannels", PermissionFlagsBits.ManageChannels],
  ["BanMembers", PermissionFlagsBits.BanMembers],
  ["ManageWebhooks", PermissionFlagsBits.ManageWebhooks],
];

function bitsOf(value) {
  if (value === null || value === undefined) return 0n;
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return BigInt(Math.trunc(value));
  if (typeof value === "string") {
    try {
      return BigInt(value.trim() || "0");
    } catch {
      return 0n;
    }
  }
  if (typeof value.bitfield === "bigint") return value.bitfield;
  if (typeof value.bitfield === "number") return BigInt(value.bitfield);
  return 0n;
}

export function dangerousGrants(changes = []) {
  const granted = new Set();

  for (const change of Array.isArray(changes) ? changes : []) {
    if (change?.key !== "permissions") continue;

    const added = bitsOf(change.new) & ~bitsOf(change.old);
    for (const [name, bit] of DANGEROUS) {
      if ((added & bit) === bit) granted.add(name);
    }
  }

  return [...granted];
}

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

  snapshot() {
    return {
      entries: Object.fromEntries(this.entries),
      windows: Object.fromEntries(this.windows),
      fired: Object.fromEntries(this.fired),
    };
  }

  restore(state = {}, now = Date.now()) {
    const list = (value) => (Array.isArray(value) ? value.filter((at) => Number.isFinite(at)) : []);

    this.entries = new Map(
      Object.entries(state?.entries ?? {}).map(([key, value]) => [key, list(value)]),
    );
    this.windows = new Map(
      Object.entries(state?.windows ?? {}).filter(([, ms]) => Number.isFinite(Number(ms))),
    );
    this.fired = new Map(
      Object.entries(state?.fired ?? {}).filter(([, at]) => Number.isFinite(Number(at))),
    );

    this.sweep(now);
    return this;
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

export function ownerNote({ record, extra, headline = "anti-nuke tripped" }) {
  const who = record.targetTag ?? record.targetId ?? "someone";
  const why = record.reason ?? "no reason recorded";

  return [
    `${headline} in **${record.guildName ?? "your server"}**`,
    `${who} — ${why}`,
    record.count > 1 ? `${record.count} destructive actions were counted.` : null,
    extra,
    "No log channel is set, so this is the only copy. `/config logs` puts the next one in the server.",
    `Case ${record.number}.`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function ownerAlert({ record, extra }) {
  return ownerNote({ record, extra });
}

export function escalationReason({ grants = [], roleName = null }) {
  const names = grants.length ? grants.join(", ") : "a dangerous permission";
  return roleName ? `granted ${names} to the role "${roleName}"` : `granted ${names}`;
}

export function nukeReason({ count, kind, windowSeconds }) {
  return `${count} ${KIND_LABELS[kind] ?? "destructive actions"} in ${windowSeconds} seconds`;
}
