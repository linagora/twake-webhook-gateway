import { describe, expect, it } from 'vitest'
import { taskAssigned } from '../../testing/fixtures.ts'
import { parseCloudEvent, type CloudEvent } from '../../events/envelope.ts'
import { RejectedEventError } from '../../events/errors.ts'
import { checkPublisher, expectedPublisher } from './activity.ts'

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

  describe('with a broker user per organization', () => {
    const chat = {
      chat: {
        source: 'twake://chat',
        user: 'twake-workplace',
        organizations: {
          types: 'com.twake.chat.message.',
          user: 'twake-chat-org-{organization}',
          userWithoutOrganization: 'twake-chat'
        }
      }
    }
    const chatEvent = (type: string, twakeorg?: string) =>
      event({ type, source: 'twake://chat', twakeorg })
    const message = (twakeorg?: string) =>
      chatEvent('com.twake.chat.message.created.v1', twakeorg)
    const provisioned = (twakeorg?: string) =>
      chatEvent('com.twake.chat.space.provisioned.v1', twakeorg)

    it("accepts a message of an organization from that organization's user only", () => {
      expect(checkPublisher(message('acme'), chat, 'twake-chat-org-acme')).toBe(
        'ok'
      )
      for (const userId of [
        'twake-chat-org-globex',
        'twake-workplace',
        'twake-chat',
        'twake-chat-org-acm',
        undefined
      ]) {
        expect(() => checkPublisher(message('acme'), chat, userId)).toThrow(
          /was not published by twake-chat-org-acme/
        )
      }
    })

    it('accepts a message without an organization from its own user only', () => {
      expect(checkPublisher(message(), chat, 'twake-chat')).toBe('ok')
      for (const userId of [
        'twake-chat-org-acme',
        'twake-workplace',
        undefined
      ]) {
        expect(() => checkPublisher(message(), chat, userId)).toThrow(
          RejectedEventError
        )
      }
    })

    it("accepts the app's other types from its user only", () => {
      expect(checkPublisher(provisioned('acme'), chat, 'twake-workplace')).toBe(
        'ok'
      )
      for (const userId of ['twake-chat-org-acme', 'twake-chat', undefined]) {
        expect(() => checkPublisher(provisioned('acme'), chat, userId)).toThrow(
          /was not published by twake-workplace/
        )
      }
    })

    it('reads the organization as a value, never as a pattern', () => {
      expect(() =>
        checkPublisher(message('.*'), chat, 'twake-chat-org-acme')
      ).toThrow(RejectedEventError)
      expect(checkPublisher(message('.*'), chat, 'twake-chat-org-.*')).toBe(
        'ok'
      )
      expect(checkPublisher(message('$&'), chat, 'twake-chat-org-$&')).toBe(
        'ok'
      )
    })

    it('takes the types next to those of the organizations from its user', () => {
      for (const type of [
        'com.twake.chat.messages.created.v1',
        'com.twake.chat.space.message.created.v1'
      ]) {
        expect(
          checkPublisher(chatEvent(type, 'acme'), chat, 'twake-workplace')
        ).toBe('ok')
        expect(() =>
          checkPublisher(chatEvent(type, 'acme'), chat, 'twake-chat-org-acme')
        ).toThrow(RejectedEventError)
      }
    })

    it('keeps the audience of a message in its organization, or in none', () => {
      expect(expectedPublisher(message('acme'), chat)).toEqual({
        user: 'twake-chat-org-acme',
        organization: 'acme'
      })
      expect(expectedPublisher(message(), chat)).toEqual({
        user: 'twake-chat',
        organization: null
      })
      expect(expectedPublisher(provisioned('acme'), chat)).toEqual({
        user: 'twake-workplace'
      })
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
