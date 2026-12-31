import { counter } from '../../infra/metrics.ts'

// A publisher whose broker user is out of step has every event refused: said
// at error once a minute, not only one warning per event. Watched per broker
// user, so one organization out of step shows while the others publish.
export function refusalWatch(deps: {
  logger: { error(object: object, message: string): void }
  now?: () => number
  everyMs?: number
  maxWatched?: number
}) {
  const now = deps.now ?? Date.now
  const everyMs = deps.everyMs ?? 60_000
  const maxWatched = deps.maxWatched ?? 1000
  const since = new Map<string, { at: number; refused: number }>()
  const counts = counter()
  const keyOf = (app: string, user?: string) => `${app}\n${user ?? ''}`
  return {
    counts,
    accepted(app: string, user?: string) {
      since.delete(keyOf(app, user))
    },
    refused(app: string, user?: string) {
      counts.add(app)
      const key = keyOf(app, user)
      // The organization in the user comes from the event: bound the users watched
      if (!since.has(key) && since.size >= maxWatched) {
        since.delete(since.keys().next().value ?? '')
      }
      const streak = since.get(key) ?? { at: now(), refused: 0 }
      streak.refused += 1
      if (now() - streak.at >= everyMs) {
        deps.logger.error(
          { app, user, refused: streak.refused },
          'every event of this app expected from this broker user was refused for a minute: check the broker user it publishes as'
        )
        since.set(key, { at: now(), refused: 0 })
      } else {
        since.set(key, streak)
      }
    }
  }
}

export type RefusalWatch = ReturnType<typeof refusalWatch>
