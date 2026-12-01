import { describe, expect, it } from 'vitest'
import { personOf } from './oidc.ts'

const userinfo = {
  sub: 'alice',
  uuid: '6F1C1B5E-0000-4000-8000-000000000003',
  org_id: 'acme123'
}
const person = {
  sub: 'alice',
  userId: '6f1c1b5e-0000-4000-8000-000000000003',
  organizationId: 'acme123'
}

describe('personOf', () => {
  it('identifies a person whose userinfo gives no usable email', () => {
    for (const email of [undefined, null, 42, 'alice']) {
      expect(personOf({ ...userinfo, email })).toEqual({
        ...person,
        email: null
      })
    }
    expect(personOf(userinfo)).toEqual({ ...person, email: null })
  })

  it('reads the email in lower case', () => {
    expect(personOf({ ...userinfo, email: 'Alice@Acme.example.com' })).toEqual({
      ...person,
      email: 'alice@acme.example.com'
    })
  })

  it('identifies no one without a uuid', () => {
    expect(personOf({ sub: 'alice', email: 'alice@acme.example.com' })).toBe(
      null
    )
  })

  it('has no organization for a B2C user', () => {
    expect(personOf({ sub: 'alice', uuid: userinfo.uuid })).toEqual({
      ...person,
      organizationId: null,
      email: null
    })
  })
})
