// To-dos, PostgreSQL side. Rules: src/lib/list-tasks.ts; D1 twin: src/lib/cloudflare/list-tasks.ts.
import { eventPersonKey, type EventPerson } from '@/lib/event-participants'
import {
  type ListItemTaskView,
} from '@/lib/list-tasks'

type Row = { item_id: string; user_id: string | null; member_id: string | null; due_day: string | null }
/** The view of stored rows: an owner who has left or been archived no longer shows, as on events. */
export function listTaskViews(rows: Row[], people: Map<string, EventPerson>): Map<string, ListItemTaskView> {
  const out = new Map<string, ListItemTaskView>()
  for (const row of rows) {
    const owner = row.user_id !== null ? people.get(eventPersonKey({ kind: 'account', id: row.user_id }))
      : row.member_id !== null ? people.get(eventPersonKey({ kind: 'profile', id: row.member_id })) : undefined
    if (owner || row.due_day) out.set(row.item_id, { owner: owner ?? null, due: row.due_day })
  }
  return out
}
