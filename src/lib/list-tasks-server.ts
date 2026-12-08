import type { ListItemTaskView } from '@/lib/list-tasks'

/** Owner and due date for the items on one list page, from whichever store is in use. */
export async function readListItemTasksForPage(familyId: string, itemIds: string[]): Promise<Map<string, ListItemTaskView>> {
  const { readD1ListItemTasks } = await import('@/lib/cloudflare/list-tasks')
  return readD1ListItemTasks(familyId, itemIds)
}
