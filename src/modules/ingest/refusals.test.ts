import { describe, expect, it, vi } from 'vitest'
import { refusalWatch } from './refusals.ts'

function watched() {
  let now = 0
  const logger = { error: vi.fn() }
  const watch = refusalWatch({ logger, now: () => now, everyMs: 60_000 })
  return {
    watch,
    logger,
    at: (ms: number) => {
      now = ms
    }
  }
}

describe('refusalWatch', () => {
  it('cries once a minute while it refuses every event of an app', () => {
    const { watch, logger, at } = watched()
    for (let ms = 0; ms <= 125_000; ms += 5_000) {
      at(ms)
      watch.refused('chat')
    }

    expect(logger.error).toHaveBeenCalledTimes(2)
    expect(logger.error).toHaveBeenCalledWith(
      { app: 'chat', refused: 13 },
      'every event of this app expected from this broker user was refused for a minute: check the broker user it publishes as'
    )
  })

  it('says nothing while some events of the app pass', () => {
    const { watch, logger, at } = watched()
    for (let ms = 0; ms <= 300_000; ms += 5_000) {
      at(ms)
      watch.refused('chat')
      if (ms % 50_000 === 0) watch.accepted('chat')
    }

    expect(logger.error).not.toHaveBeenCalled()
  })

  it('watches each app on its own', () => {
    const { watch, logger, at } = watched()
    for (let ms = 0; ms <= 60_000; ms += 5_000) {
      at(ms)
      watch.refused('chat')
      watch.accepted('tasks')
    }

    expect(logger.error).toHaveBeenCalledTimes(1)
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ app: 'chat' }),
      expect.any(String)
    )
  })

  it('watches each broker user of an app on its own, and names it', () => {
    const { watch, logger, at } = watched()
    for (let ms = 0; ms <= 60_000; ms += 5_000) {
      at(ms)
      watch.refused('chat', 'twake-chat-org-acme')
      watch.accepted('chat', 'twake-chat-org-globex')
    }

    expect(logger.error).toHaveBeenCalledTimes(1)
    expect(logger.error).toHaveBeenCalledWith(
      { app: 'chat', user: 'twake-chat-org-acme', refused: 13 },
      expect.any(String)
    )
  })

  it('watches a bounded number of broker users, dropping the oldest', () => {
    let now = 0
    const logger = { error: vi.fn() }
    const watch = refusalWatch({ logger, now: () => now, maxWatched: 2 })
    watch.refused('chat', 'twake-chat-org-acme')
    watch.refused('chat', 'twake-chat-org-globex')
    watch.refused('chat', 'twake-chat-org-initech')
    now = 60_000
    watch.refused('chat', 'twake-chat-org-acme')
    watch.refused('chat', 'twake-chat-org-initech')

    expect(logger.error).toHaveBeenCalledTimes(1)
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ user: 'twake-chat-org-initech' }),
      expect.any(String)
    )
  })

  it('counts the refusals of each app', () => {
    const { watch } = watched()
    watch.refused('chat')
    watch.refused('chat')
    watch.refused('tasks')

    expect(watch.counts.values).toEqual(
      new Map([
        ['chat', 2],
        ['tasks', 1]
      ])
    )
  })
})
