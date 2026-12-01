import { describe, expect, it } from 'vitest'
import {
  ACTOR,
  ASSIGNEE,
  calendarEventCreated,
  DELEGATE_EMAIL,
  OWNER_EMAIL,
  taskAssigned
} from '../testing/fixtures.ts'
import { audienceOf, deliveryBody, parseCloudEvent } from './envelope.ts'

const parsed = (body: unknown) => {
  const result = parseCloudEvent(body)
  if (!result.ok) throw new Error(result.error)
  return result.event
}

describe('parseCloudEvent', () => {
  it('refuses what is not a CloudEvent', () => {
    expect(parseCloudEvent({ id: '1' }).ok).toBe(false)
    expect(parseCloudEvent({ ...taskAssigned, specversion: '0.3' }).ok).toBe(
      false
    )
  })
})

describe('audienceOf', () => {
  it('is the actor and the recipients, by uuid', () => {
    expect(audienceOf(parsed(taskAssigned))).toEqual({
      uuids: [ACTOR, ASSIGNEE],
      emails: []
    })
  })

  it('reads no email of a person the event gives a uuid of', () => {
    const event = parsed({
      ...taskAssigned,
      twakeactorid: 'alice',
      data: {
        ...taskAssigned.data,
        recipients: [{ uuid: 'bob', email: OWNER_EMAIL }, 'bob', { id: 1 }]
      }
    })
    expect(audienceOf(event)).toEqual({ uuids: [], emails: [] })
    expect(
      audienceOf(parsed({ ...taskAssigned, twakeactor: DELEGATE_EMAIL }))
    ).toEqual({ uuids: [ACTOR, ASSIGNEE], emails: [] })
  })

  it('names by email the people an event gives no uuid of', () => {
    expect(audienceOf(parsed(calendarEventCreated))).toEqual({
      uuids: [],
      emails: [DELEGATE_EMAIL, OWNER_EMAIL],
      actorEmail: DELEGATE_EMAIL
    })
    const event = parsed({
      ...taskAssigned,
      data: {
        recipients: [
          { email: 'Bob@Acme.Example.com' },
          { uuid: null, email: DELEGATE_EMAIL },
          { email: 'x' }
        ]
      }
    })
    expect(audienceOf(event)).toEqual({
      uuids: [ACTOR],
      emails: [OWNER_EMAIL, DELEGATE_EMAIL]
    })
  })
})

describe('deliveryBody', () => {
  it('carries the ids only', () => {
    expect(JSON.parse(deliveryBody(parsed(taskAssigned)))).toEqual({
      specversion: '1.0',
      id: taskAssigned.id,
      type: 'com.twake.tasks.task.assigned.v1',
      source: 'twake://tasks',
      time: '2026-11-23T10:30:00Z',
      twakeorg: 'acme123',
      twakeactorid: ACTOR,
      data: {
        object: { type: 'task', id: 'task-1', board: { id: 'board-1' } },
        container: { kind: 'project', id: 'project-1' },
        assignee: { id: 'member-2' }
      }
    })
  })

  it('keeps no name of what the object points to', () => {
    const body = deliveryBody(
      parsed({
        ...taskAssigned,
        data: {
          object: {
            type: 'task',
            id: 'task-1',
            board: { id: 'board-1', name: 'Secret board' },
            owner: { email: 'bob@acme.example.com' },
            'bad key': { id: 'x' }
          },
          container: { kind: 'project', id: 'project-1', name: 'Secret' },
          assignee: { id: 'member-2', name: 'Secret person' },
          changes: { title: { from: 'Secret', to: 'Secret plan' } },
          recipients: [{ uuid: ASSIGNEE, email: 'bob@acme.example.com' }]
        }
      })
    )
    expect(body).not.toMatch(/Secret|bob@|bad key|recipients/)
    expect(JSON.parse(body)).toMatchObject({
      data: { assignee: { id: 'member-2' } }
    })
  })

  it('forwards the subject as its app wrote it', () => {
    const subject = 'calendars/64b0f1e2a1b2c3d4e5f60718/abc123@google.com.ics'
    const body = deliveryBody(parsed({ ...calendarEventCreated, subject }))
    expect(JSON.parse(body)).toMatchObject({ subject })
  })

  it('leaves out a subject it cannot forward, without refusing the event', () => {
    for (const subject of ['', 'x'.repeat(1025), 42, null]) {
      const body = deliveryBody(parsed({ ...calendarEventCreated, subject }))
      expect(body).not.toContain('subject')
    }
  })

  it('carries the subject, and the uuid resolved for an actor named by email', () => {
    const body = deliveryBody(parsed(calendarEventCreated), ACTOR)
    expect(body).not.toMatch(/@|twakedomain|twakeresourceowner/)
    expect(JSON.parse(body)).toEqual({
      specversion: '1.0',
      id: calendarEventCreated.id,
      type: 'com.twake.calendar.event.created.v1',
      source: 'twake://calendar',
      time: '2026-11-30T12:00:00Z',
      subject: calendarEventCreated.subject,
      twakeactorid: ACTOR,
      data: {}
    })
  })

  it('leaves out the organization of a B2C event', () => {
    const { twakeorg: _, ...b2c } = taskAssigned
    expect(JSON.parse(deliveryBody(parsed(b2c)))).not.toHaveProperty('twakeorg')
  })
})
