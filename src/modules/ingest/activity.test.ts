import { describe, expect, it } from 'vitest'
import { taskAssigned } from '../../testing/fixtures.ts'
import { parseCloudEvent, type CloudEvent } from '../../events/envelope.ts'
import { RejectedEventError } from '../../events/errors.ts'
import { checkPublisher } from './activity.ts'

const event = (overrides: object = {}): CloudEvent => {
  const parsed = parseCloudEvent({ ...taskAssigned, ...overrides })
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.event
}

describe('checkPublisher', () => {
  const publishers = {
    tasks: { source: 'twake://tasks' },
    drive: { source: 'twake://drive' }
  }

  it("accepts an app's own event", () => {
    expect(checkPublisher(event(), publishers)).toBe('ok')
  })

  it('refuses an event with the source of another app', () => {
    expect(() =>
      checkPublisher(event({ source: 'twake://drive' }), publishers)
    ).toThrow(RejectedEventError)
  })

  describe('with the broker user of an app', () => {
    const checked = {
      tasks: { source: 'twake://tasks', user: 'twake-tasks' },
      drive: { source: 'twake://drive' }
    }

    it('accepts an event that user published', () => {
      expect(checkPublisher(event(), checked, 'twake-tasks')).toBe('ok')
    })

    it('refuses an event another user published, or no known user', () => {
      expect(() => checkPublisher(event(), checked, 'twake-drive')).toThrow(
        RejectedEventError
      )
      expect(() => checkPublisher(event(), checked)).toThrow(RejectedEventError)
    })

    it('trusts an app without one on its source', () => {
      const driveEvent = event({
        type: 'com.twake.drive.file.created.v1',
        source: 'twake://drive'
      })
      expect(checkPublisher(driveEvent, checked, 'anyone')).toBe('ok')
      expect(checkPublisher(driveEvent, checked)).toBe('ok')
    })
  })

  it('ignores the events of an app it does not forward', () => {
    expect(
      checkPublisher(
        event({ type: 'com.twake.space.member.added.v1' }),
        publishers
      )
    ).toBe('unknown_app')
    expect(
      checkPublisher(event({ type: 'com.twake.constructor.x.v1' }), publishers)
    ).toBe('unknown_app')
  })
})
