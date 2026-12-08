'use client'

import * as React from 'react'
import { getPersonQueue } from '@/lib/person-queue-browser'
import { QueueStorageRecovery } from '@/components/ui/queue-storage-recovery'
import { useHydrated } from '@/components/ui/use-hydrated'

/** Keep the same deliberate recovery available on personal Today/fridge boards. */
export function PersonQueueStorageRecovery({ userId }: { userId: string }) {
  // Browser storage only: none on the server or while hydrating. One queue
  // per person, so this is the same queue every render.
  const hydrated = useHydrated()
  const queue = React.useMemo(() => (hydrated ? getPersonQueue(userId) : null), [hydrated, userId])
  return <QueueStorageRecovery queue={queue} />
}
