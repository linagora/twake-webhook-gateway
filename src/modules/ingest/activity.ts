import { afterCommit } from '@linagora/twake-node-server/postgres'
import { and, eq, inArray, notExists, sql } from 'drizzle-orm'
import { organizationUserOf, type Publishers } from '../../config.ts'
import {
  audienceOf,
  deliveryBody,
  parseCloudEvent,
  type CloudEvent
} from '../../events/envelope.ts'
import { RejectedEventError } from '../../events/errors.ts'
import { enterTenant, tenantOf, type Db, type Tx } from '../../infra/db.ts'
import {
  deliveries,
  disabledMembers,
  seenEvents,
  subscriptions
} from '../../infra/schema.ts'
import type { Directory } from '../directory/directory.ts'
import { resolveAudience } from './audience.ts'
import type { RefusalWatch } from './refusals.ts'

export type IngestOutcome = 'queued' | 'unmatched' | 'duplicate' | 'ignored'

const APP_OF_TYPE = /^com\.twake\.([a-z][a-z0-9-]*)\./

// An app may only publish its own events: the type names the app, and the
// source must be that app's. So must the AMQP user-id, which the broker checks
// against the user that published, for an app whose broker user is configured.
function publisherOf(event: CloudEvent, publishers: Publishers) {
  const app = APP_OF_TYPE.exec(event.type)?.[1]
  return app === undefined || !Object.hasOwn(publishers, app)
    ? undefined
    : publishers[app]
}

// The broker user an event of a known app must come from and, for the types
// published per organization, the one organization its audience may be in:
// that of the event, or none (null).
export function expectedPublisher(
  event: CloudEvent,
  publishers: Publishers
): { user?: string; organization?: string | null } | undefined {
  const publisher = publisherOf(event, publishers)
  if (publisher === undefined) return undefined
  const { organizations } = publisher
  if (
    organizations === undefined ||
    !event.type.startsWith(organizations.types)
  ) {
    return publisher.user === undefined ? {} : { user: publisher.user }
  }
  return event.twakeorg === undefined
    ? { user: organizations.userWithoutOrganization, organization: null }
    : {
        user: organizationUserOf(organizations.user, event.twakeorg),
        organization: event.twakeorg
      }
}

export function checkPublisher(
  event: CloudEvent,
  publishers: Publishers,
  userId?: string
): 'ok' | 'unknown_app' {
  const publisher = publisherOf(event, publishers)
  if (publisher === undefined) return 'unknown_app'
  if (event.source !== publisher.source) {
    throw new RejectedEventError(
      `the source of ${event.type} is not ${publisher.source}`
    )
  }
  const user = expectedPublisher(event, publishers)?.user
  if (user !== undefined && userId !== user) {
    throw new RejectedEventError(`${event.type} was not published by ${user}`)
  }
  return 'ok'
}

// The subscriptions of these people to this type, in one organization, whose
// owner is not a disabled member.
function matching(
  tx: Tx,
  type: string,
  organizationId: string | null,
  owners: string[]
) {
  return tx
    .select({ id: subscriptions.id, owner: subscriptions.owner })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.tenant, tenantOf(organizationId)),
        inArray(subscriptions.owner, owners),
        sql`${type} = any(${subscriptions.types})`,
        notExists(
          tx
            .select({ one: sql`1` })
            .from(disabledMembers)
            .where(
              and(
                eq(disabledMembers.orgId, subscriptions.orgId),
                eq(disabledMembers.owner, subscriptions.owner)
              )
            )
        )
      )
    )
}

export function activityHandler(deps: {
  db: Db
  publishers: Publishers
  // Who holds the emails of the people an event gives no uuid of.
  directory: Directory
  // Tells the delivery worker that deliveries are waiting.
  wake: () => void
  refusals: RefusalWatch
}) {
  return async (body: unknown, userId?: string): Promise<IngestOutcome> => {
    const parsed = parseCloudEvent(body)
    if (!parsed.ok) {
      throw new RejectedEventError(`malformed event: ${parsed.error}`)
    }
    const event = parsed.event
    const app = APP_OF_TYPE.exec(event.type)?.[1] ?? ''
    const expected = expectedPublisher(event, deps.publishers)
    let checked
    try {
      checked = checkPublisher(event, deps.publishers, userId)
    } catch (error) {
      deps.refusals.refused(app, expected?.user)
      throw error
    }
    if (checked === 'unknown_app') return 'ignored'
    deps.refusals.accepted(app, expected?.user)
    const named = audienceOf(event)
    const { byOrganization, actorId } = resolveAudience(
      event,
      named,
      await deps.directory.holdersOf(named.emails),
      expected?.organization
    )
    if (byOrganization.size === 0) return 'unmatched'

    // One transaction, which moves from one organization to the next: people
    // named by email may be in several.
    return deps.db.transaction(async tx => {
      const matched = []
      for (const [organizationId, owners] of byOrganization) {
        await enterTenant(tx, { organizationId })
        const found = await matching(tx, event.type, organizationId, owners)
        if (found.length > 0) matched.push({ organizationId, found })
      }
      if (matched.length === 0) return 'unmatched'
      // Written with the deliveries, so a redelivered event is either fully
      // queued already or not at all.
      const seen = await tx
        .insert(seenEvents)
        .values({ source: event.source, id: event.id })
        .onConflictDoNothing()
        .returning({ id: seenEvents.id })
      if (seen.length === 0) return 'duplicate'
      const payload = deliveryBody(event, actorId)
      for (const { organizationId, found } of matched) {
        await enterTenant(tx, { organizationId })
        await tx.insert(deliveries).values(
          found.map(subscription => ({
            subscriptionId: subscription.id,
            orgId: organizationId,
            owner: subscription.owner,
            eventId: event.id,
            body: payload
          }))
        )
      }
      afterCommit(tx, deps.wake)
      return 'queued'
    })
  }
}
