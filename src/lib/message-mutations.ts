import { authorizeMessageActorInTx, messageError, type MessageActor } from '@/lib/message-authority'
export const MESSAGE_SENDER_SELECT = {
  id: true,
  family_id: true,
  name: true,
  avatar_url: true,
  role: true,
} as const

export const MESSAGE_PICKUP_SELECT = {
  id: true,
  family_id: true,
  title: true,
  pickup_time: true,
  completed: true,
  assignee: { select: { id: true, name: true, family_id: true } },
} as const

export const MESSAGE_INCLUDE = {
  sender: { select: MESSAGE_SENDER_SELECT },
  pickup: { select: MESSAGE_PICKUP_SELECT },
} as const

export type MessageWriteBody = {
  issued_at?: string
  content: string
  type: 'text' | 'image' | 'voice' | 'announcement'
  pickup_id?: string | null
  attachment_ids: string[]
  expected_user_id?: string
  expected_family_id?: string
  expected_generation?: number
}

export { authorizeMessageActorInTx, messageError, type MessageActor } from '@/lib/message-authority'

function safePickup(pickup: any, familyId: string | null | undefined) {
  if (!pickup || pickup.family_id !== familyId) return null
  const assignee =
    pickup.assignee && pickup.assignee.family_id === familyId
      ? { id: pickup.assignee.id, name: pickup.assignee.name }
      : null
  return {
    id: pickup.id,
    title: pickup.title,
    pickup_time:
      pickup.pickup_time instanceof Date
        ? pickup.pickup_time.toISOString()
        : pickup.pickup_time,
    completed: pickup.completed,
    assignee,
  }
}

function safeSender(sender: any, familyId: string | null | undefined) {
  if (!sender || sender.family_id !== familyId) return null
  const { family_id: _familyId, ...publicSender } = sender
  return publicSender
}

/** Keep the legacy message fields and add only the safe pickup projection. */
export function toMessageResponse(message: any): any {
  return {
    ...message,
    // The same object is stored in IdempotencyRecord.response_body. Convert
    // Prisma Date values before that JSON write so first-send and replay use
    // the same wire representation as NextResponse.json.
    created_at:
      message.created_at instanceof Date
        ? message.created_at.toISOString()
        : message.created_at,
    sender: safeSender(message.sender, message.family_id),
    pickup: safePickup(message.pickup, message.family_id),
  }
}
