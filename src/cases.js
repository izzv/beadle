import { EmbedBuilder } from "discord.js";

import { colourOf } from "./settings.js";
import { formatDuration, timeLeft } from "./duration.js";

export const COLOURS = {
  ban: 0xed4245,
  unban: 0x57f287,
  kick: 0xe67e22,
  softban: 0xe67e22,
  timeout: 0xfee75c,
  untimeout: 0x57f287,
  warn: 0xf1c40f,
  note: 0x95a5a6,
  purge: 0x5865f2,
  lock: 0xed4245,
  unlock: 0x57f287,
  slowmode: 0x5865f2,
  automod: 0x9b59b6,
  raid: 0x9b59b6,
  antinuke: 0x992d22,
  raidmode: 0x9b59b6,
  escalation: 0x992d22,
  role: 0x5865f2,
  nick: 0x5865f2,
};

const LABELS = {
  ban: "Ban",
  unban: "Unban",
  kick: "Kick",
  softban: "Softban",
  timeout: "Timeout",
  untimeout: "Timeout removed",
  warn: "Warning",
  note: "Note",
  purge: "Messages removed",
  lock: "Channel locked",
  unlock: "Channel unlocked",
  slowmode: "Slowmode set",
  automod: "Automod",
  raid: "Raid guard",
  antinuke: "Anti-nuke",
  raidmode: "Raid mode",
  escalation: "Permission escalation",
  role: "Roles changed",
  nick: "Nickname changed",
};

export const labelOf = (type) => LABELS[type] ?? "Case";

export function escalationAction({ active, threshold, action }) {
  if (!Number.isFinite(threshold) || threshold <= 0) return null;
  if (!action || action === "none") return null;
  if (active < threshold) return null;
  return action;
}

export function durationOf(record) {
  if (record.expiresAt) return timeLeft(record.expiresAt) ?? formatDuration(record.durationMs ?? 0);
  if (record.durationMs) return formatDuration(record.durationMs);
  return null;
}

export function oneLine(record) {
  const parts = [`#${record.number}`, labelOf(record.type)];

  if (record.targetTag) parts.push(record.targetTag);
  if (record.actorTag) parts.push(`by ${record.actorTag}`);
  if (record.reason) parts.push(`— ${record.reason}`);

  return parts.join(" ");
}

export function historyLines(records, limit = 10) {
  if (!records.length) return "Nothing on record.";

  return records
    .slice(-limit)
    .reverse()
    .map((record) => {
      const when = new Date(record.at).toISOString().slice(0, 10);
      const length = record.durationMs ? ` (${formatDuration(record.durationMs)})` : "";
      const gone = record.deleted ? " · removed" : "";
      return `\`#${String(record.number).padStart(4, "0")}\` ${when} **${labelOf(record.type)}**${length}${gone}`;
    })
    .join("\n");
}

export function buildEmbed(record, { guildName = null, colour = null, extra = null } = {}) {
  const embed = new EmbedBuilder()
    .setColor(colour ?? COLOURS[record.type] ?? colourOf({ colour: "#d4a24c" }))
    .setTitle(`${labelOf(record.type)} · case ${record.number}`);

  if (record.reason) embed.setDescription(record.reason);

  const fields = [];

  if (record.targetTag || record.targetId) {
    fields.push({
      name: "Member",
      value: `${record.targetTag ?? "unknown"}\n\`${record.targetId ?? "0"}\``,
      inline: true,
    });
  }

  if (record.actorTag || record.actorId) {
    fields.push({
      name: "By",
      value: `${record.actorTag ?? "unknown"}\n\`${record.actorId ?? "0"}\``,
      inline: true,
    });
  }

  const length = durationOf(record);
  if (length) fields.push({ name: "Length", value: length, inline: true });

  if (record.channelId) fields.push({ name: "Channel", value: `<#${record.channelId}>`, inline: true });
  if (record.count) fields.push({ name: "Count", value: String(record.count), inline: true });

  if (fields.length) embed.addFields(fields);

  embed.setTimestamp(new Date(record.at ?? Date.now()));

  const footer = [guildName, `case ${record.number}`].filter(Boolean).join(" · ");
  if (footer) embed.setFooter({ text: footer });

  if (extra) embed.addFields({ name: "Note", value: extra });

  return embed;
}

export function dmBody(record, settings) {
  const lines = [];

  if (record.type === "ban") {
    lines.push(`You were banned from **${record.guildName ?? "the server"}**.`);
    if (record.expiresAt) lines.push(`It lifts in ${durationOf(record)}.`);
    else lines.push("It does not lift on its own.");
  } else if (record.type === "kick") {
    lines.push(`You were removed from **${record.guildName ?? "the server"}**.`);
  } else if (record.type === "softban") {
    lines.push(`You were removed from **${record.guildName ?? "the server"}**, and your recent messages went with you.`);
  } else if (record.type === "timeout") {
    lines.push(`You are muted in **${record.guildName ?? "the server"}** for ${durationOf(record)}.`);
  } else if (record.type === "warn") {
    lines.push(`You were warned in **${record.guildName ?? "the server"}**.`);
  } else if (record.type === "untimeout") {
    lines.push(`Your mute in **${record.guildName ?? "the server"}** was lifted.`);
  } else if (record.type === "unban") {
    lines.push(`Your ban from **${record.guildName ?? "the server"}** was lifted.`);
  } else {
    lines.push(`Something happened to your account in **${record.guildName ?? "the server"}**.`);
  }

  if (record.reason) lines.push(`Reason: ${record.reason}`);
  if (settings?.appeal) lines.push(`If you think this is wrong: ${settings.appeal}`);
  if (record.number) lines.push(`Case ${record.number}.`);

  return lines.join("\n");
}
