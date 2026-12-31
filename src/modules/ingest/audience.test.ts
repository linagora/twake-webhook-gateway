import { describe, expect, it } from 'vitest'
import type { Audience } from '../../events/envelope.ts'
import { ACTOR, ASSIGNEE } from '../../testing/fixtures.ts'
import type { Holder } from '../directory/directory.ts'
import { resolveAudience } from './audience.ts'

const BOB = 'bob@acme.example.com'
const ALICE = 'alice@acme.example.com'
const TIME = '2026-11-30T12:00:00Z'

const holder = (overrides: Partial<Holder> = {}): Holder => ({
  uuid: ASSIGNEE,
  organizationId: 'acme123',
  since: new Date('2026-01-01T00:00:00Z'),
  ...overrides
})

const audience = (overrides: Partial<Audience> = {}): Audience => ({
  uuids: [],
  emails: [],
  ...overrides
})

describe('resolveAudience', () => {
  it('keeps the people named by uuid in the organization of the event', () => {
    expect(
      resolveAudience(
        { twakeorg: 'acme123' },
        audience({ uuids: [ACTOR] }),
        new Map()
      )
    ).toEqual({ byOrganization: new Map([['acme123', [ACTOR]]]) })
    expect(
      resolveAudience({}, audience({ uuids: [ACTOR] }), new Map())
    ).toEqual({ byOrganization: new Map([[null, [ACTOR]]]) })
  })

  it('puts the holder of an email in their own organization', () => {
    const resolved = resolveAudience(
      { time: TIME },
      audience({ emails: [ALICE, BOB], actorEmail: ALICE }),
      new Map([
        [ALICE, holder({ uuid: ACTOR, organizationId: null })],
        [BOB, holder()]
      ])
    )
    expect(resolved).toEqual({
      byOrganization: new Map([
        [null, [ACTOR]],
        ['acme123', [ASSIGNEE]]
      ]),
      actorId: ACTOR
    })
  })

  it('keeps everyone in the organization it is given, null for none', () => {
    const holders = new Map([
      [ALICE, holder({ uuid: ACTOR, organizationId: null })],
      [BOB, holder()]
    ])
    const named = audience({ emails: [ALICE, BOB], uuids: [ASSIGNEE] })

    expect(
      resolveAudience({ time: TIME }, named, holders, null).byOrganization
    ).toEqual(new Map([[null, [ASSIGNEE, ACTOR]]]))
    expect(
      resolveAudience(
        { time: TIME, twakeorg: 'acme123' },
        audience({ emails: [ALICE, BOB] }),
        holders,
        'acme123'
      ).byOrganization
    ).toEqual(new Map([['acme123', [ASSIGNEE]]]))
  })

  it('leaves out an email no one holds', () => {
    expect(
      resolveAudience({ time: TIME }, audience({ emails: [BOB] }), new Map())
    ).toEqual({ byOrganization: new Map() })
  })

  it('leaves out who got the email after the event', () => {
    const holders = new Map([
      [BOB, holder({ since: new Date('2026-12-01T00:00:00Z') })]
    ])
    const named = audience({ emails: [BOB] })
    expect(
      resolveAudience({ time: TIME }, named, holders).byOrganization
    ).toEqual(new Map())
    // An event that does not tell when it happened may be an old one.
    expect(resolveAudience({}, named, holders).byOrganization).toEqual(
      new Map()
    )
    expect(
      resolveAudience({ time: '2026-12-02T00:00:00Z' }, named, holders)
        .byOrganization
    ).toEqual(new Map([['acme123', [ASSIGNEE]]]))
  })

  it('allows for the clock of the publisher', () => {
    const holders = new Map([
      [BOB, holder({ since: new Date('2026-11-30T12:00:30.500Z') })]
    ])
    const named = audience({ emails: [BOB] })
    expect(
      resolveAudience({ time: '2026-11-30T12:00:00Z' }, named, holders)
        .byOrganization
    ).toEqual(new Map([['acme123', [ASSIGNEE]]]))
    expect(
      resolveAudience({ time: '2026-11-30T11:58:00Z' }, named, holders)
        .byOrganization
    ).toEqual(new Map())
  })

  it('leaves out a holder who is not in the organization of the event', () => {
    const holders = new Map([[BOB, holder({ organizationId: 'other-org' })]])
    expect(
      resolveAudience(
        { time: TIME, twakeorg: 'acme123' },
        audience({ emails: [BOB] }),
        holders
      ).byOrganization
    ).toEqual(new Map())
  })
})
