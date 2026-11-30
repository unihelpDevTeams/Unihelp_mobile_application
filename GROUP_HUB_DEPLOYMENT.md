# Group Hub deployment notes

The mobile client persists Group Hub content beneath the existing group document:

- `groups/{groupId}/schedules`
- `groups/{groupId}/hubAnnouncements`
- `groups/{groupId}/hubPermissions`
- `groups/{groupId}/hubAuditLogs`

Deploy the updated Firestore rules before releasing the app. Existing groups and chat records require no migration.

## Reminder delivery

The app intentionally does not use device-local alarms for class reminders. Reliable 30-minute and start-time notifications need a trusted backend worker. Implement this in the notification backend by:

1. Creating persistent reminder jobs whenever a schedule is created or changed.
2. Cancelling/replacing jobs when `status` becomes `cancelled` or a start time changes.
3. Looking up current group membership at send time and dispatching through the existing `/api/notifications/send-user` service.
4. Using an idempotency key of `scheduleId + reminderMinute + scheduledStartAt` so retries cannot duplicate notifications.

The worker needs privileged Firebase Admin credentials already used by the backend; no new mobile environment variable is required. The scheduled worker/queue configuration is deployment-specific and is deliberately not faked in the client.
