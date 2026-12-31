import { createHmac, randomBytes } from 'node:crypto'
import { createDb, type Db } from '@linagora/twake-node-server/postgres'
import { sql } from 'drizzle-orm'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { RejectedEventError } from './events/errors.ts'
import { assertRowLevelSecurity, inTenant } from './infra/db.ts'
import { deliveries, subscriptions } from './infra/schema.ts'
import { accountHandler } from './modules/accounts/accounts.ts'
import { sweep } from './modules/deliveries/janitor.ts'
import type { Post, PostResult } from './modules/deliveries/transport.ts'
import {
  deliveryWorker,
  type DeliveryResult
} from './modules/deliveries/worker.ts'
import { accountDirectory } from './modules/directory/directory.ts'
import { activityHandler } from './modules/ingest/activity.ts'
import { refusalWatch } from './modules/ingest/refusals.ts'
import {
  parsePrefix,
  type UrlPrefix
} from './modules/subscriptions/allowlist.ts'
import {
  subscriptionStore,
  type Caller
} from './modules/subscriptions/store.ts'
import {
  ACTOR,
  ASSIGNEE,
  calendarEventCreated,
  DELEGATE_EMAIL,
  OWNER_EMAIL,
  taskAssigned
} from './testing/fixtures.ts'
import { freshDatabase, TEST_DATABASE_URL } from './testing/postgres.ts'

const KEY = randomBytes(32)
const URL_PREFIX = parsePrefix('https://n8n.example.com/webhook/') as UrlPrefix
const TYPE = 'com.twake.tasks.task.assigned.v1'
const CALENDAR_TYPE = 'com.twake.calendar.event.created.v1'
const OTHER = '6f1c1b5e-0000-4000-8000-000000000003'

const caller = (overrides: Partial<Caller> = {}): Caller => ({
  userId: ASSIGNEE,
  organizationId: 'acme123',
  email: null,
  clientId: 'n8n',
  ...overrides
})

const event = (overrides: object = {}) => ({
  ...taskAssigned,
  id: crypto.randomUUID(),
  ...overrides
})

const calendarEvent = (overrides: object = {}) => ({
  ...calendarEventCreated,
  id: crypto.randomUUID(),
  ...overrides
})

const now = () => new Date().toISOString()

describe.skipIf(TEST_DATABASE_URL === undefined)(
  'the gateway on Postgres',
  () => {
    let database: Awaited<ReturnType<typeof freshDatabase>>
    let db: Db
    let client: postgres.Sql
    let owner: postgres.Sql
    let calls: { url: string; headers: Record<string, string>; body: string }[]
    let answer: PostResult
    let prefixes: UrlPrefix[]
    let results: DeliveryResult[]

    const store = () =>
      subscriptionStore(db, { encryptionKey: KEY, maxPerUser: 3 })
    const ingest = () =>
      activityHandler({
        db,
        publishers: {
          tasks: { source: 'twake://tasks' },
          calendar: { source: 'twake://calendar' }
        },
        directory: accountDirectory(db),
        wake: () => undefined,
        refusals: refusalWatch({ logger: { error: () => undefined } })
      })
    const accounts = () =>
      accountHandler({
        db,
        directory: accountDirectory(db),
        logger: { warn: () => undefined }
      })
    const post: Post = (url, headers, body) => {
      calls.push({ url: url.href, headers, body })
      return Promise.resolve(answer)
    }
    const worker = (now = Date.now) =>
      deliveryWorker({
        db,
        post,
        options: {
          encryptionKey: KEY,
          prefixes,
          concurrency: 10,
          pollMs: 1000,
          maxAgeMs: 24 * 3_600_000,
          leaseSeconds: 60
        },
        record: result => results.push(result),
        logger: console,
        now
      })
    const subscribe = async (who = caller(), types = [TYPE]) => {
      const created = await store().create(who, {
        url: `https://n8n.example.com/webhook/${crypto.randomUUID()}`,
        types
      })
      if (!created.ok) throw new Error(created.error)
      return created
    }

    beforeAll(async () => {
      database = await freshDatabase(TEST_DATABASE_URL ?? '')
      ;({ sql: client, db } = createDb(database.servingUrl, { log: console }))
      owner = postgres(database.ownerUrl, { onnotice: () => undefined })
    })

    afterAll(async () => {
      await client.end()
      await owner.end()
      await database.drop()
    })

    beforeEach(async () => {
      await owner`truncate subscriptions, deliveries, seen_events, disabled_members, accounts`
      calls = []
      answer = { status: 200 }
      prefixes = [URL_PREFIX]
      results = []
    })

    it('serves as a role that row level security binds', async () => {
      const warnings: object[] = []
      await assertRowLevelSecurity(client, { warn: w => warnings.push(w) })
      expect(warnings).toEqual([])
    })

    it('cannot list the emails as the role that serves', async () => {
      await subscribe(caller({ email: OWNER_EMAIL }))
      expect(await owner`select email from accounts`).toEqual([
        { email: OWNER_EMAIL }
      ])
      for (const attempt of [
        client`select * from accounts`,
        client`delete from accounts`,
        client`insert into accounts (email, holder, since)
               values ('eve@acme.example.com', ${OTHER}, now())`
      ]) {
        await expect(attempt).rejects.toThrow(/permission denied/)
      }
      // It can only ask who holds an email it already knows.
      expect(
        await client`select holder from holders_of(${[OWNER_EMAIL]})`
      ).toEqual([{ holder: ASSIGNEE }])
    })

    it('sees no row of another tenant, nor one without a tenant set', async () => {
      await subscribe()
      await subscribe(caller({ organizationId: 'other-org' }))
      const visible = await inTenant(db, { organizationId: 'acme123' }, tx =>
        tx.select({ org: subscriptions.orgId }).from(subscriptions)
      )
      expect(visible).toEqual([{ org: 'acme123' }])
      expect(await db.select().from(subscriptions)).toEqual([])
    })

    it('caps the subscriptions of a person', async () => {
      for (let i = 0; i < 3; i++) await subscribe()
      expect(
        await store().create(caller(), {
          url: 'https://n8n.example.com/webhook/x',
          types: [TYPE]
        })
      ).toEqual({ ok: false, error: 'too_many_subscriptions' })
    })

    it('delivers an event to its actor and recipients, signed, once', async () => {
      const assignee = await subscribe()
      const actor = await subscribe(caller({ userId: ACTOR }))
      await subscribe(caller({ userId: OTHER }))
      await subscribe(caller(), ['com.twake.tasks.task.created.v1'])
      await subscribe(caller({ organizationId: 'other-org' }))
      const published = event()

      expect(await ingest()(published)).toBe('queued')
      expect(await ingest()(published)).toBe('duplicate')
      expect(await worker().runOnce()).toBe(2)

      expect(results).toEqual(['delivered', 'delivered'])
      expect(calls.map(call => call.url).sort()).toEqual(
        [assignee.subscription.url, actor.subscription.url].sort()
      )
      const call = calls.find(c => c.url === assignee.subscription.url)
      const [, t = '', v1 = ''] =
        /^t=(\d+),v1=([0-9a-f]+)$/.exec(
          call?.headers['twake-signature'] ?? ''
        ) ?? []
      expect(v1).toBe(
        createHmac('sha256', assignee.secret)
          .update(`${t}.${call?.body ?? ''}`)
          .digest('hex')
      )
      expect(JSON.parse(call?.body ?? '')).toEqual({
        specversion: '1.0',
        id: published.id,
        type: TYPE,
        source: 'twake://tasks',
        time: published.time,
        twakeorg: 'acme123',
        twakeactorid: ACTOR,
        data: {
          object: { type: 'task', id: 'task-1', board: { id: 'board-1' } },
          container: { kind: 'project', id: 'project-1' },
          assignee: { id: 'member-2' }
        }
      })
      expect(await owner`select * from deliveries`).toHaveLength(0)
      const [row] = await owner`
      select last_success_at from subscriptions where id = ${assignee.subscription.id}`
      expect(row?.last_success_at).toBeInstanceOf(Date)
    })

    it('dead letters an event that is malformed', async () => {
      await expect(ingest()({ id: 'x' })).rejects.toBeInstanceOf(
        RejectedEventError
      )
    })

    it('retries a failed delivery later, and ends the subscription on 410', async () => {
      const { subscription } = await subscribe()
      await ingest()(event())
      answer = { status: 503 }
      await worker().runOnce()
      expect(results).toEqual(['failed'])
      const [failed] =
        await owner`select attempts, due_at, last_error from deliveries`
      expect(failed?.attempts).toBe(1)
      expect(failed?.last_error).toBe('status 503')
      expect(failed?.due_at).toBeInstanceOf(Date)
      expect(Number(failed?.due_at)).toBeGreaterThan(Date.now())
      const [failing] = await owner`select failing_since from subscriptions`
      expect(failing?.failing_since).toBeInstanceOf(Date)

      // Due again: the next attempt meets a gone subscriber.
      await owner`update deliveries set due_at = now()`
      answer = { status: 410 }
      await worker().runOnce()
      expect(results).toEqual(['failed', 'gone'])
      expect(
        await owner`select 1 from subscriptions where id = ${subscription.id}`
      ).toHaveLength(0)
    })

    it('drops a delivery after its maximum age', async () => {
      await subscribe()
      await ingest()(event())
      answer = { error: 'ECONNREFUSED' }
      const later = () => Date.now() + 24 * 3_600_000
      await worker(later).runOnce()
      expect(results).toEqual(['expired'])
      expect(await owner`select * from deliveries`).toHaveLength(0)
    })

    it('drops a delivery whose URL left the allowlist', async () => {
      await subscribe()
      await ingest()(event())
      prefixes = [
        parsePrefix('https://other.example.com/webhook/') as UrlPrefix
      ]
      await worker().runOnce()
      expect(results).toEqual(['refused_url'])
      expect(calls).toEqual([])
    })

    it('pauses a disabled member, and resumes them once enabled', async () => {
      await subscribe()
      await ingest()(event())
      const member = { organizationId: 'acme123', uuid: ASSIGNEE }
      await accounts()('b2b.member.disabled', member)
      expect(await owner`select * from deliveries`).toHaveLength(0)
      expect(await ingest()(event())).toBe('unmatched')
      await accounts()('b2b.member.enabled', member)
      expect(await ingest()(event())).toBe('queued')
    })

    it('ends the subscriptions of a deleted person or organization', async () => {
      await subscribe()
      await subscribe(caller({ organizationId: null }))
      await subscribe(caller({ userId: ACTOR }))
      await accounts()('user.deleted', { uuid: ASSIGNEE })
      expect(await owner`select owner from subscriptions`).toEqual([
        { owner: ACTOR }
      ])
      await accounts()('domain.organization.deleted', {
        organizationId: 'acme123'
      })
      expect(await owner`select * from subscriptions`).toHaveLength(0)
    })

    it('keeps an organization deletion to its tenant as a role that owns the tables', async () => {
      await subscribe()
      await subscribe(caller({ organizationId: 'other' }))
      const owning = createDb(database.ownerUrl, { log: console })
      await accountHandler({
        db: owning.db,
        directory: accountDirectory(owning.db),
        logger: { warn: () => undefined }
      })('domain.organization.deleted', { organizationId: 'acme123' })
      await owning.sql.end()
      expect(await owner`select org_id from subscriptions`).toEqual([
        { org_id: 'other' }
      ])
    })

    it('delivers an event that names people by email to who holds it', async () => {
      // No one is known to hold these emails yet.
      await subscribe(caller({ userId: OTHER }), [CALENDAR_TYPE])
      expect(await ingest()(calendarEvent({ time: now() }))).toBe('unmatched')

      const ownerSubscription = await subscribe(
        caller({ email: OWNER_EMAIL }),
        [CALENDAR_TYPE]
      )
      const delegate = await subscribe(
        caller({ userId: ACTOR, organizationId: null, email: DELEGATE_EMAIL }),
        [CALENDAR_TYPE]
      )
      const published = calendarEvent({ time: now() })

      expect(await ingest()(published)).toBe('queued')
      expect(await ingest()(published)).toBe('duplicate')
      expect(await worker().runOnce()).toBe(2)

      // The owner, in their organization, and the delegate, a B2C user.
      expect(calls.map(call => call.url).sort()).toEqual(
        [ownerSubscription.subscription.url, delegate.subscription.url].sort()
      )
      expect(JSON.parse(calls[0]?.body ?? '')).toEqual({
        specversion: '1.0',
        id: published.id,
        type: CALENDAR_TYPE,
        source: 'twake://calendar',
        time: published.time,
        subject: published.subject,
        twakeactorid: ACTOR,
        data: {}
      })
    })

    it('learns the email of a person when they subscribe', async () => {
      const bob = await subscribe(caller({ email: OWNER_EMAIL }), [
        CALENDAR_TYPE
      ])
      // Events from before the SSO told whose email it is are not theirs.
      expect(
        await ingest()(calendarEvent({ time: '2026-01-01T00:00:00Z' }))
      ).toBe('unmatched')
      // The time of an event may be rounded down to the second.
      const second = new Date(Math.floor(Date.now() / 1000) * 1000)
      expect(
        await ingest()(calendarEvent({ time: second.toISOString() }))
      ).toBe('queued')
      await worker().runOnce()
      expect(calls.map(call => call.url)).toEqual([bob.subscription.url])

      // Subscribing again keeps the date they were first known to hold it.
      const [first] = await owner`select since from accounts`
      await subscribe(caller({ email: OWNER_EMAIL }), [CALENDAR_TYPE])
      expect(await owner`select since from accounts`).toEqual([first])

      // The SSO now names them by another email: the old one stops leading
      // to them, and leads to whoever subscribes with it next.
      await subscribe(caller({ email: 'robert@acme.example.com' }), [
        CALENDAR_TYPE
      ])
      expect(await owner`select email, holder from accounts`).toEqual([
        { email: 'robert@acme.example.com', holder: ASSIGNEE }
      ])
      expect(await ingest()(calendarEvent({ time: now() }))).toBe('unmatched')
      const next = await subscribe(
        caller({ userId: OTHER, email: OWNER_EMAIL }),
        [CALENDAR_TYPE]
      )
      calls = []
      expect(await ingest()(calendarEvent({ time: now() }))).toBe('queued')
      await worker().runOnce()
      expect(calls.map(call => call.url)).toEqual([next.subscription.url])
    })

    it('follows an email given to someone else', async () => {
      const previous = await subscribe(caller({ email: OWNER_EMAIL }), [
        CALENDAR_TYPE
      ])
      await owner`update accounts set since = '2026-01-01T00:00:00Z'`
      const next = await subscribe(
        caller({ userId: OTHER, email: OWNER_EMAIL }),
        [CALENDAR_TYPE]
      )

      expect(await ingest()(calendarEvent({ time: now() }))).toBe('queued')
      await worker().runOnce()
      expect(calls.map(call => call.url)).toEqual([next.subscription.url])
      expect(calls.map(call => call.url)).not.toContain(
        previous.subscription.url
      )

      // An event from before the email changed hands is about neither of
      // them for the gateway.
      expect(
        await ingest()(calendarEvent({ time: '2026-10-01T00:00:00Z' }))
      ).toBe('unmatched')
    })

    it('forgets the email of a deleted person', async () => {
      await subscribe(caller({ email: OWNER_EMAIL }), [CALENDAR_TYPE])
      const deletedAt = now()
      await accounts()('domain.user.deleted', {
        uuid: ASSIGNEE,
        internalEmail: OWNER_EMAIL,
        deletedAt
      })
      expect(await owner`select * from accounts`).toHaveLength(0)
      expect(await ingest()(calendarEvent({ time: now() }))).toBe('unmatched')

      // A replay of that deletion, after the email was given again, leaves
      // its new holder alone.
      await subscribe(caller({ userId: OTHER, email: OWNER_EMAIL }), [
        CALENDAR_TYPE
      ])
      await owner`update accounts set since = now() + interval '1 hour'`
      await accounts()('domain.user.deleted', {
        internalEmail: OWNER_EMAIL,
        deletedAt
      })
      expect(await owner`select holder from accounts`).toEqual([
        { holder: OTHER }
      ])

      // A deletion that names the account by its email only forgets it.
      await accounts()('user.deleted', {
        internalEmail: OWNER_EMAIL,
        deletedAt: new Date(Date.now() + 2 * 3_600_000).toISOString()
      })
      expect(await owner`select * from accounts`).toHaveLength(0)
    })

    it('leaves an email to its holder when someone else is deleted', async () => {
      await subscribe(caller({ userId: OTHER, email: OWNER_EMAIL }))
      await accounts()('domain.user.deleted', {
        uuid: ASSIGNEE,
        internalEmail: OWNER_EMAIL
      })
      expect(await owner`select holder from accounts`).toEqual([
        { holder: OTHER }
      ])
    })

    it('ends the subscriptions of a deleted person whose emails it fails to forget', async () => {
      await subscribe(caller({ email: OWNER_EMAIL }))
      await owner`alter function forget_holder(uuid) rename to forget_holder_away`
      const failure = await accounts()('user.deleted', {
        uuid: ASSIGNEE
      }).catch((error: unknown) => error)
      await owner`alter function forget_holder_away(uuid) rename to forget_holder`
      expect(failure).toBeInstanceOf(Error)
      expect(await owner`select * from subscriptions`).toHaveLength(0)
    })

    it('tells no email when a query on the emails fails', async () => {
      await owner`alter table accounts rename to accounts_away`
      const failure = await ingest()(calendarEvent({ time: now() })).catch(
        (error: unknown) => error
      )
      await owner`alter table accounts_away rename to accounts`
      expect(failure).toBeInstanceOf(Error)
      const { message, stack, cause } = failure as Error
      expect([message, stack ?? '', String(cause)].join(' ')).not.toContain('@')
      expect(JSON.stringify(failure)).not.toContain('@')
    })

    it('ends the subscriptions of a deleted person whose email or date it cannot read', async () => {
      await subscribe(caller({ email: OWNER_EMAIL }))
      await accounts()('domain.user.deleted', {
        uuid: ASSIGNEE,
        internalEmail: 'bob@intranet',
        deletedAt: 'yesterday'
      })
      expect(await owner`select * from subscriptions`).toHaveLength(0)
      expect(await owner`select * from accounts`).toHaveLength(0)
    })

    it('forgets the email of a person who has no subscription left', async () => {
      const { subscription } = await subscribe(caller({ email: OWNER_EMAIL }))
      await subscribe(caller({ email: OWNER_EMAIL }))
      const none = { expiredSubscriptions: 0, forgottenAccounts: 0 }
      expect(await sweep(db, { failureDays: 7 })).toEqual(none)

      // One subscription is left: the email is still needed.
      await store().delete(caller(), subscription.id)
      expect(await sweep(db, { failureDays: 7 })).toEqual(none)
      expect(await owner`select holder from accounts`).toEqual([
        { holder: ASSIGNEE }
      ])

      await owner`delete from subscriptions`
      // Someone who is creating a subscription is left to the next sweep.
      await owner.begin(async creating => {
        await creating`
        select pg_advisory_xact_lock(hashtextextended(${ASSIGNEE}, 0))`
        expect(await sweep(db, { failureDays: 7 })).toEqual(none)
      })
      expect(await sweep(db, { failureDays: 7 })).toEqual({
        expiredSubscriptions: 0,
        forgottenAccounts: 1
      })
      expect(await owner`select * from accounts`).toHaveLength(0)
    })

    it('reads no email of an event that names an organization of another', async () => {
      await subscribe(caller({ organizationId: 'other-org' }), [CALENDAR_TYPE])
      await subscribe(caller({ email: OWNER_EMAIL }), [CALENDAR_TYPE])
      expect(
        await ingest()(calendarEvent({ time: now(), twakeorg: 'other-org' }))
      ).toBe('unmatched')
      expect(
        await ingest()(calendarEvent({ time: now(), twakeorg: 'acme123' }))
      ).toBe('queued')
    })

    it('keeps the people of an organization out of a message published without one', async () => {
      const CHAT_TYPE = 'com.twake.chat.message.created.v1'
      const refusals = refusalWatch({ logger: { error: () => undefined } })
      const chatIngest = activityHandler({
        db,
        publishers: {
          chat: {
            source: 'twake://chat',
            user: 'twake-workplace',
            organizations: {
              types: 'com.twake.chat.message.',
              user: 'twake-chat-org-{organization}',
              userWithoutOrganization: 'twake-chat'
            }
          }
        },
        directory: accountDirectory(db),
        wake: () => undefined,
        refusals
      })
      await subscribe(caller({ email: OWNER_EMAIL }), [CHAT_TYPE])
      const message = (overrides: object = {}) =>
        calendarEvent({
          type: CHAT_TYPE,
          source: 'twake://chat',
          time: now(),
          ...overrides
        })

      expect(await chatIngest(message(), 'twake-chat')).toBe('unmatched')
      expect(
        await chatIngest(
          message({ twakeorg: 'acme123' }),
          'twake-chat-org-acme123'
        )
      ).toBe('queued')
      await expect(
        chatIngest(message({ twakeorg: 'acme123' }), 'twake-chat')
      ).rejects.toThrow(RejectedEventError)
      expect(refusals.counts.values).toEqual(new Map([['chat', 1]]))
    })

    it('ends subscriptions failing for 7 days and forgets old events', async () => {
      const { subscription } = await subscribe()
      await subscribe()
      await owner`
      update subscriptions set failing_since = now() - interval '8 days'
      where id = ${subscription.id}`
      await owner`
      insert into seen_events (source, id, seen_at)
      values ('twake://tasks', 'old', now() - interval '25 hours')`
      expect(await sweep(db, { failureDays: 7 })).toEqual({
        expiredSubscriptions: 1,
        forgottenAccounts: 0
      })
      expect(await owner`select * from subscriptions`).toHaveLength(1)
      expect(await owner`select * from seen_events`).toHaveLength(0)
    })

    it('lets no other replica take a leased delivery', async () => {
      await subscribe()
      await ingest()(event())
      const [first, second] = await Promise.all([
        db.execute(sql`select id from claim_deliveries(60, 10)`),
        db.execute(sql`select id from claim_deliveries(60, 10)`)
      ])
      expect(first.length + second.length).toBe(1)
      expect(await db.select().from(deliveries)).toEqual([])
    })
  }
)
