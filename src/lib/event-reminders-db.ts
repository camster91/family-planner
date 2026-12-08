// In-app event reminders, PostgreSQL side. Called from the inbox read; see
// src/lib/event-reminders.ts for the rules and src/lib/cloudflare/event-reminders.ts
// for the D1 twin.
export type ReminderActor = { userId: string; generation: number }
