import { describe, expect, it, vi } from 'vitest'
import { configuredSources } from './sources.ts'

describe('configuredSources', () => {
  it('gives the activity handler the broker user that published', async () => {
    const activity = vi.fn(() => Promise.resolve('queued' as const))
    const [source] = configuredSources(
      {
        AMQP_EXCHANGE: 'activity',
        AUTH_EXCHANGE: undefined,
        B2B_EXCHANGE: undefined
      },
      { activity, account: vi.fn() }
    )
    const body = { id: 'evt-1' }

    await source.handle(body, {
      exchange: 'activity',
      routingKey: 'com.twake.tasks.task.created.v1',
      headers: {},
      userId: 'twake-tasks'
    })

    expect(activity).toHaveBeenCalledWith(body, 'twake-tasks')
  })
})
