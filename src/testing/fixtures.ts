export const ACTOR = '6f1c1b5e-0000-4000-8000-000000000001'
export const ASSIGNEE = '6f1c1b5e-0000-4000-8000-000000000002'

// As Twake Tasks publishes it (docs/events.md of twake-tasks).
export const taskAssigned = {
  specversion: '1.0',
  id: '0192f0c2-7c1e-7000-8000-4b1f2a3c5d6e',
  source: 'twake://tasks',
  type: 'com.twake.tasks.task.assigned.v1',
  time: '2026-11-23T10:30:00Z',
  twakeorg: 'acme123',
  twakeactorid: ACTOR,
  twakeactor: 'alice@acme.example.com',
  twakecorrelationid: 'req-1',
  data: {
    object: {
      type: 'task',
      id: 'task-1',
      key: 'ACME-12',
      title: 'Secret plan',
      board: { id: 'board-1', name: 'Board' },
      container: { kind: 'project', id: 'project-1' }
    },
    assignee: { id: 'member-2' },
    recipients: [
      { uuid: ASSIGNEE, email: 'bob@acme.example.com', reason: 'assigned' }
    ]
  }
}

export const OWNER_EMAIL = 'bob@acme.example.com'
export const DELEGATE_EMAIL = 'alice@acme.example.com'

// As the Twake Calendar side service publishes it
// (docs/configuration/twake-activity.md of twake-calendar-side-service): the
// people are emails, and there is no organization.
export const calendarEventCreated = {
  specversion: '1.0',
  id: '5b1f0c2e-8d3a-3c4e-9a51-2f6e7d8c9b10',
  source: 'twake://calendar',
  type: 'com.twake.calendar.event.created.v1',
  time: '2026-11-30T12:00:00Z',
  subject:
    'calendars/64b0f1e2a1b2c3d4e5f60718/64b0f1e2a1b2c3d4e5f60718/3e5a.ics',
  twakeactor: DELEGATE_EMAIL,
  twakedomain: 'acme.example.com',
  twakeresourceowner: OWNER_EMAIL,
  data: {
    path: 'calendars/64b0f1e2a1b2c3d4e5f60718/64b0f1e2a1b2c3d4e5f60718/3e5a.ics',
    calendar: 'calendars/64b0f1e2a1b2c3d4e5f60718/64b0f1e2a1b2c3d4e5f60718'
  }
}
