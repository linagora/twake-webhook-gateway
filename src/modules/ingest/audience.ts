import type { Audience, CloudEvent } from '../../events/envelope.ts'
import type { Holder } from '../directory/directory.ts'

export interface ResolvedAudience {
  // The people to match, by the organization their subscriptions are in
  // (null for B2C).
  byOrganization: Map<string | null, string[]>
  // The uuid of an actor the event names by email.
  actorId?: string
}

// The clock of a publisher is not the gateway's, and a publisher may round the
// time of its events down to the second.
export const CLOCK_TOLERANCE_MS = 60_000

// An email may have been given to someone else since the event: only its
// holder at the time of the event is the person the event is about. An event
// that does not tell when it happened may be an old one.
function heldAt(holder: Holder, time: string | undefined): boolean {
  if (time === undefined) return false
  return Date.parse(time) + CLOCK_TOLERANCE_MS >= holder.since.getTime()
}

/**
 * Turns the audience of an event into uuids. A person named by uuid is in the
 * organization of the event. A person named by email is whoever holds it
 * today, in their own organization, and is left out when:
 * - no one holds the email;
 * - they got it after the event;
 * - the event names an organization that is not theirs;
 * - `organization` is given (null for none) and is not theirs.
 */
export function resolveAudience(
  event: Pick<CloudEvent, 'time' | 'twakeorg'>,
  audience: Audience,
  holders: ReadonlyMap<string, Holder>,
  organization?: string | null
): ResolvedAudience {
  const people = new Map<string | null, Set<string>>()
  const add = (organizationId: string | null, uuid: string) => {
    const group = people.get(organizationId) ?? new Set()
    people.set(organizationId, group.add(uuid))
  }
  const only = organization !== undefined ? organization : event.twakeorg
  for (const uuid of audience.uuids) add(only ?? null, uuid)

  let actorId: string | undefined
  for (const email of audience.emails) {
    const holder = holders.get(email)
    if (holder === undefined || !heldAt(holder, event.time)) continue
    if (only !== undefined && holder.organizationId !== only) continue
    add(holder.organizationId, holder.uuid)
    if (email === audience.actorEmail) actorId = holder.uuid
  }
  return {
    byOrganization: new Map(
      [...people].map(([organizationId, uuids]) => [organizationId, [...uuids]])
    ),
    ...(actorId !== undefined && { actorId })
  }
}
