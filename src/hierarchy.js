export const HALF_REFUSAL = "I am not allowed to do that to them, so I will not touch them.";

export function refusal({ target, actor, me, ownerId, verb = "punished" }) {
  if (!target?.id) return "there is nobody to act on";

  if (target.id === actor.id) return `you cannot ${verb} yourself`;
  if (me?.id && target.id === me.id) return `that is me`;
  if (ownerId && target.id === ownerId) return "the server owner cannot be touched, by me or by you";

  if (actor.id !== ownerId && Number(target.position) >= Number(actor.position)) {
    return "their highest role is not below yours, so you cannot do that";
  }

  if (me?.id && me.id !== ownerId && Number(target.position) >= Number(me.position)) {
    return "my highest role is not above theirs, so Discord would refuse";
  }

  return null;
}

export function canBanId({ targetId, ownerId, meId }) {
  if (targetId === meId) return "that is me";
  if (targetId === ownerId) return "the server owner cannot be banned";
  return null;
}

export function topPosition(member) {
  return member?.roles?.highest?.position ?? 0;
}

export function about(member) {
  return { id: member.id, position: topPosition(member) };
}
