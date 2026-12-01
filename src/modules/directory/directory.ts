import { DrizzleQueryError, sql } from 'drizzle-orm'
import type { Db, Tx } from '../../infra/db.ts'

/** The person who holds an email. */
export interface Holder {
  uuid: string
  organizationId: string | null
  // Since when the gateway knows that they hold it.
  since: Date
}

/** Tells who holds an email today. An email it does not know has no holder. */
export interface Directory {
  holdersOf: (emails: readonly string[]) => Promise<Map<string, Holder>>
}

export interface Account {
  email: string
  uuid: string
  organizationId: string | null
  since: Date
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase()

// A failed query tells its parameters, which are emails here: the logs must
// not carry them.
async function hidingEmails<T>(query: () => PromiseLike<T>): Promise<T> {
  try {
    return await query()
  } catch (error) {
    if (!(error instanceof DrizzleQueryError)) throw error
    // oxlint-disable-next-line preserve-caught-error -- the caught error tells the emails, only its cause is kept
    throw new Error('a query on accounts failed', { cause: error.cause })
  }
}

// The `accounts` table is reached through functions only: the role that
// serves has no right on it, so it cannot list the emails.

/**
 * Records what the SSO just told of a person: the one email it names them by.
 * The email is taken from whoever held it before, and a person told again to
 * hold their email keeps the date they were first known to. Any other email
 * the gateway knew them by is forgotten, so an email they no longer have stops
 * leading to them.
 */
export async function confirmHolder(
  executor: Db | Tx,
  account: Account
): Promise<void> {
  const email = normalizeEmail(account.email)
  const holder = account.uuid.toLowerCase()
  const since = account.since.toISOString()
  await hidingEmails(() =>
    executor.execute(
      sql`select confirm_holder(${email}, ${holder}::uuid,
        ${account.organizationId}::text, ${since}::timestamptz)`
    )
  )
}

/** The directory the subscriptions build, in the `accounts` table. */
export function accountDirectory(db: Db) {
  return {
    async holdersOf(emails: readonly string[]): Promise<Map<string, Holder>> {
      if (emails.length === 0) return new Map()
      const asked = sql.join(
        emails.map(email => sql`${normalizeEmail(email)}`),
        sql`, `
      )
      const rows = await hidingEmails(() =>
        db.execute<{
          email: string
          holder: string
          org_id: string | null
          since_ms: number
        }>(
          sql`select email, holder, org_id,
            (extract(epoch from since) * 1000)::float8 as since_ms
          from holders_of(array[${asked}]::text[])`
        )
      )
      return new Map(
        rows.map(row => [
          row.email,
          {
            uuid: row.holder,
            organizationId: row.org_id,
            since: new Date(row.since_ms)
          }
        ])
      )
    },

    /** Forgets the emails of a deleted person. */
    async forgetPerson(uuid: string): Promise<void> {
      await db.execute(sql`select forget_holder(${uuid.toLowerCase()}::uuid)`)
    },

    /**
     * Forgets an email whose holder was deleted at `deletedAt`, unless someone
     * got it since: a replayed deletion must not hide the new holder. A
     * deletion that does not tell when it happened forgets the email.
     */
    async forgetEmail(email: string, deletedAt: Date | null): Promise<void> {
      const at = deletedAt === null ? null : deletedAt.toISOString()
      await hidingEmails(() =>
        db.execute(
          sql`select forget_email(${normalizeEmail(email)}, ${at}::timestamptz)`
        )
      )
    }
  }
}

export type AccountDirectory = ReturnType<typeof accountDirectory>
