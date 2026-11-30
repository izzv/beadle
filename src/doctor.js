import { raidActive } from "./raid.js";
import { allowedHosts, idList } from "./settings.js";

export function diagnose({
  settings,
  hasChannel = () => true,
  hasRole = () => true,
  bot = null,
  raidUntil = 0,
  now = Date.now(),
}) {
  const rows = [];

  const add = (label, ok, detail) => rows.push({ label, ok, detail });

  add(
    "log channel",
    Boolean(settings.logs) && hasChannel(settings.logs),
    settings.logs
      ? hasChannel(settings.logs)
        ? `<#${settings.logs}>`
        : `<#${settings.logs}> is gone`
      : "not set, so nothing is recorded anywhere but this file",
  );

  add(
    "prefix",
    Boolean(settings.prefix),
    settings.prefix ? `\`${settings.prefix}\`` : "none, so only slash commands and a mention work",
  );

  add(
    "staff role",
    !settings.staff || hasRole(settings.staff),
    settings.staff
      ? hasRole(settings.staff)
        ? `<@&${settings.staff}>`
        : "<@&{}> is gone".replace("{}", settings.staff)
      : "not set, only people with Discord's own permissions can moderate",
  );

  const decay =
    settings.warndecay > 0
      ? `, and stop counting after ${settings.warndecay} days`
      : ", and never expire";

  const escalation =
    settings.warnthreshold > 0 && settings.warnaction !== "none"
      ? `${settings.warnthreshold} warnings then ${settings.warnaction}${decay}`
      : "off";

  add("warning escalation", settings.warnthreshold > 0, escalation);
  add("automod", Boolean(settings.automod), settings.automod ? "on" : "off");

  const filters = [];
  if (settings.invites) filters.push("invites");
  if (settings.links) filters.push(`links except ${allowedHosts(settings).join(", ") || "nothing"}`);
  if (settings.spam > 0) filters.push(`${settings.spam} msgs / ${settings.spamwindow}s`);
  if (settings.mentions > 0) filters.push(`${settings.mentions} mentions`);
  if (settings.caps > 0) filters.push(`${settings.caps}% caps`);
  if (settings.emojis > 0) filters.push(`${settings.emojis} emojis`);
  if (settings.duplicates) filters.push("repeats");

  add("filters", settings.automod ? filters.length > 0 : true, filters.join(", ") || "none");

  const exempt = [
    ...idList(settings.exemptchannels).map((id) => `<#${id}>`),
    ...idList(settings.exemptroles).map((id) => `<@&${id}>`),
  ];

  add(
    "automod exemptions",
    true,
    exempt.length ? exempt.join(", ") : "none, so every channel and role is filtered",
  );

  add(
    "appeal link",
    true,
    settings.appeal ?? "not set, the message people get does not say where to appeal",
  );

  add(
    "anti-nuke",
    !settings.antinuke || settings.nukethreshold > 0,
    settings.antinuke
      ? settings.nukethreshold > 0
        ? `${settings.nukethreshold} actions in ${settings.nukewindow}s, and a permission grant strips on its own`
        : "on, so grants still strip on their own, but deletes and bans need a threshold"
      : "off",
  );

  add(
    "trusted role",
    !settings.trusted || hasRole(settings.trusted),
    settings.trusted
      ? hasRole(settings.trusted)
        ? `<@&${settings.trusted}>`
        : `<@&${settings.trusted}> is gone, so anti-nuke counts everyone again`
      : "not set, so anti-nuke counts every role",
  );

  const auto = settings.raidauto
    ? `auto at ${settings.raidjoins} joins in ${settings.raidwindow}s`
    : "auto off";

  const raiding = raidActive({ settings, until: raidUntil, now });

  add(
    "raid guard",
    !settings.raid || settings.minage > 0,
    raiding
      ? `${settings.raid ? "on" : `on until <t:${Math.floor(Number(raidUntil) / 1_000)}:t>`}, kicking accounts younger than ${settings.minage} days · ${auto}`
      : settings.raidauto
        ? `off, turns itself on at ${settings.raidjoins} joins in ${settings.raidwindow}s`
        : "off, and not set to come on by itself",
  );

  if (bot) {
    const wants = [
      ["bot can ban", "BanMembers"],
      ["bot can kick", "KickMembers"],
      ["bot can time out", "ModerateMembers"],
      ["bot can delete messages", "ManageMessages"],
      ["bot can lock channels", "ManageChannels"],
      ["bot can strip roles", "ManageRoles"],
      ["bot can read the audit log", "ViewAuditLog"],
    ];

    for (const [label, permission] of wants) {
      add(label, bot.can?.(permission) ?? undefined, bot.can?.(permission) ? "yes" : `missing ${permission}`);
    }

    add(
      "bot sees message content",
      bot.contentIntent,
      bot.contentIntent
        ? "on"
        : "off, so the automod filters cannot read anything. Turn on Message Content in the developer portal",
    );
  }

  return rows;
}

export function renderDiagnosis(rows) {
  const broken = rows.filter((row) => row.ok === false);
  const unknown = rows.filter((row) => row.ok === undefined);

  const line = (row) => {
    const mark = row.ok === false ? "✗" : row.ok === undefined ? "?" : "✓";
    return `${mark} **${row.label}** ${row.detail ? `— ${row.detail}` : ""}`.trimEnd();
  };

  const head = broken.length
    ? `${broken.length} thing${broken.length === 1 ? "" : "s"} to fix`
    : unknown.length
      ? `${unknown.length} thing${unknown.length === 1 ? "" : "s"} I could not check`
      : "Everything checks out";

  return [`**${head}**`, ...rows.map(line)].join("\n");
}
