// Who did something in a folder's history: a person, an agent or Lasso itself.

import { ACTOR_TYPES } from '../config.js';
import { HttpError } from './errors.js';

/** An actor as history records it, with a type it knows and an id made from its name when it has none. */
export function normalizeActor(actor, fallbackType = 'HUMAN_SELF') {
  const candidate = actor ?? {};
  const actorType = ACTOR_TYPES.has(candidate.actorType) ? candidate.actorType : fallbackType;
  const displayName = String(candidate.displayName ?? '').trim();
  if (!displayName) throw new HttpError(400, 'Actor displayName is required.');
  return {
    id: String(candidate.id ?? `${actorType.toLowerCase()}:${displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`),
    displayName,
    actorType,
  };
}

/**
 * The actors that stand for the person at this Mac: the Mac app's ("Desktop"),
 * a share's and the browser workbench's ("Local user"). They are shown by the
 * name the person signs AI records with, the Mac account's full name until changed.
 */
export const THIS_MAC_PEOPLE = new Set(['human:desktop', 'human-self:local', 'human-self:local-user']);

/** `actor` named by the person when it stands for them, otherwise as it was. */
export function namedThisMac(actor, personName) {
  if (!personName || actor.actorType !== 'HUMAN_SELF' || !THIS_MAC_PEOPLE.has(actor.id)) return actor;
  return { ...actor, displayName: personName };
}
