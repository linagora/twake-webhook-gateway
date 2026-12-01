import { z } from 'zod'

const key = z.string().min(1).max(255)

// A CloudEvent of the `activity` exchange (ADR 067). Only the fields the
// gateway reads are checked; the others are ignored.
const cloudEvent = z.looseObject({
  specversion: z.literal('1.0'),
  id: key,
  source: key,
  type: key,
  time: z.iso.datetime({ offset: true }).optional(),
  // What the event is about, as its app wrote it. One the gateway cannot
  // forward is left out of the delivery, not refused.
  subject: z.unknown().optional(),
  // A B2C user has no organization.
  twakeorg: key.optional(),
  twakeactorid: key.optional(),
  // Emails, read only for a person the event gives no uuid of. Anything else
  // than a string is ignored, not refused.
  twakeactor: z.unknown().optional(),
  twakeresourceowner: z.unknown().optional(),
  data: z
    .looseObject({
      object: z
        .looseObject({
          type: key.optional(),
          id: key.optional(),
          container: z.unknown().optional()
        })
        .optional(),
      container: z.unknown().optional(),
      // A recipient without a valid uuid is skipped, not refused.
      recipients: z.array(z.unknown()).max(10_000).optional()
    })
    .optional()
})

export type CloudEvent = z.infer<typeof cloudEvent>

export function parseCloudEvent(
  body: unknown
): { ok: true; event: CloudEvent } | { ok: false; error: string } {
  const result = cloudEvent.safeParse(body)
  return result.success
    ? { ok: true, event: result.data }
    : { ok: false, error: z.prettifyError(result.error) }
}

const recipient = z.looseObject({
  uuid: z.unknown().optional(),
  email: z.unknown().optional()
})

const uuidOf = (value: unknown) => {
  const parsed = z.uuid().safeParse(value)
  return parsed.success ? parsed.data.toLowerCase() : undefined
}

const emailOf = (value: unknown) => {
  const parsed = z.email().max(255).safeParse(value)
  return parsed.success ? parsed.data.toLowerCase() : undefined
}

/**
 * The people an event is about: its actor, the owner of what changed, and its
 * listed recipients. A person is named by their uuid. An app that does not
 * know it names them by email, which the directory then resolves.
 */
export interface Audience {
  uuids: string[]
  emails: string[]
  // The actor's email, when the event gives no uuid of them.
  actorEmail?: string
}

export function audienceOf(event: CloudEvent): Audience {
  const uuids = new Set<string>()
  const emails = new Set<string>()
  const actor = uuidOf(event.twakeactorid)
  const actorEmail =
    event.twakeactorid === undefined ? emailOf(event.twakeactor) : undefined
  if (actor !== undefined) uuids.add(actor)
  if (actorEmail !== undefined) emails.add(actorEmail)
  const owner = emailOf(event.twakeresourceowner)
  if (owner !== undefined) emails.add(owner)
  for (const candidate of event.data?.recipients ?? []) {
    const parsed = recipient.safeParse(candidate)
    if (!parsed.success) continue
    const uuid = uuidOf(parsed.data.uuid)
    const named = parsed.data.uuid !== undefined && parsed.data.uuid !== null
    const email = named ? undefined : emailOf(parsed.data.email)
    if (uuid !== undefined) uuids.add(uuid)
    if (email !== undefined) emails.add(email)
  }
  return {
    uuids: [...uuids],
    emails: [...emails],
    ...(actorEmail !== undefined && { actorEmail })
  }
}

const reference = z.looseObject({
  id: key,
  kind: key.optional(),
  type: key.optional()
})

const REFERENCE_KEY = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/
const MAX_REFERENCES = 10

// Only the id, kind and type of something an event points to, never its name.
function idsOf(value: unknown) {
  const parsed = reference.safeParse(value)
  if (!parsed.success) return undefined
  const { id, kind, type } = parsed.data
  return {
    id,
    ...(kind !== undefined && { kind }),
    ...(type !== undefined && { type })
  }
}

// The ids of what a record points to, such as a task's board, under keys a
// subscriber can read as JSON fields.
function referencesIn(record: Record<string, unknown>, skipped: Set<string>) {
  return Object.fromEntries(
    Object.entries(record)
      .filter(([name]) => !skipped.has(name) && REFERENCE_KEY.test(name))
      .flatMap(([name, value]) => {
        const ids = idsOf(value)
        return ids === undefined ? [] : [[name, ids] as const]
      })
      .slice(0, MAX_REFERENCES)
  )
}

const MAX_SUBJECT = 1024

// The subject is forwarded as the app wrote it, such as the path of a calendar
// event: the gateway cannot tell an id from a word, so the apps are trusted to
// name the object by ids there (ADR 075).
const subjectOf = (value: unknown) =>
  typeof value === 'string' && value !== '' && value.length <= MAX_SUBJECT
    ? value
    : undefined

const OBJECT_SKIPPED = new Set(['type', 'id', 'container'])
// The recipients are matched against subscriptions, never forwarded.
const DATA_SKIPPED = new Set(['object', 'container', 'recipients'])

// The basics only: the subscriber fetches the object with its own token, so
// the app's permissions decide what it reads. No title, name or email. The
// object keeps the ids of what it sits in, such as a task's board, which the
// subscriber may need to read it, and the data the ids of the other things the
// event is about, such as the person a task is assigned to. `actorId` is the
// uuid the directory resolved for an actor the event names by email. The
// subject is the one field forwarded as the app wrote it.
export function deliveryBody(event: CloudEvent, actorId?: string): string {
  const subject = subjectOf(event.subject)
  const object = event.data?.object
  const container = event.data?.container ?? object?.container
  const containerIds = idsOf(container)
  const data = {
    ...(object !== undefined && {
      object: {
        ...(object.type !== undefined && { type: object.type }),
        ...(object.id !== undefined && { id: object.id }),
        ...referencesIn(object, OBJECT_SKIPPED)
      }
    }),
    ...(containerIds !== undefined && { container: containerIds }),
    ...(event.data !== undefined && referencesIn(event.data, DATA_SKIPPED))
  }
  return JSON.stringify({
    specversion: '1.0',
    id: event.id,
    type: event.type,
    source: event.source,
    ...(event.time !== undefined && { time: event.time }),
    ...(subject !== undefined && { subject }),
    ...(event.twakeorg !== undefined && { twakeorg: event.twakeorg }),
    ...((event.twakeactorid ?? actorId) !== undefined && {
      twakeactorid: event.twakeactorid ?? actorId
    }),
    data
  })
}
