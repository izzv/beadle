export const MAX_PURGE = 1_000;

export function clampCount(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 1;
  return Math.min(MAX_PURGE, Math.max(1, Math.round(number)));
}

export function buildFilter({ userId = null, contains = null, bots = null } = {}) {
  const text = contains ? String(contains).trim().toLowerCase() : null;

  return {
    userId: userId ?? null,
    contains: text || null,
    bots: typeof bots === "boolean" ? bots : null,
  };
}

export function matches(message, filter) {
  if (!message) return false;
  if (filter.userId && message.author?.id !== filter.userId) return false;

  if (filter.bots !== null && Boolean(message.author?.bot) !== filter.bots) return false;

  if (filter.contains) {
    const content = String(message.content ?? "").toLowerCase();
    if (!content.includes(filter.contains)) return false;
  }

  return true;
}

export function tooOld(message, now = Date.now(), days = 14) {
  const at = Number(message?.createdTimestamp);
  if (!Number.isFinite(at)) return false;
  return now - at > days * 24 * 60 * 60 * 1_000;
}

export function summary(count, filter) {
  const parts = [`Removed **${count}** message${count === 1 ? "" : "s"}`];
  if (filter.userId) parts.push(`from <@${filter.userId}>`);
  if (filter.contains) parts.push(`containing \`${filter.contains}\``);
  if (filter.bots === true) parts.push("from bots only");
  if (filter.bots === false) parts.push("from people only");
  return `${parts.join(" ")}.`;
}
