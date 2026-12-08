import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  messageAttachmentFilePath,
  messageAttachmentFilename,
  messageAttachmentPath,
  pruneUnboundMessageAttachments,
  storeMessageAttachment,
} from '@/lib/message-attachments'
import { toMessageResponse } from '@/lib/message-mutations'

describe('message response and attachment contracts', () => {
  it('serializes message dates and keeps pickup context free of private pickup fields', () => {
    const response = toMessageResponse({
      id: 'message-1',
      family_id: 'family-1',
      sender: {
        id: 'parent-1',
        family_id: 'family-1',
        name: 'Parent',
        role: 'parent',
      },
      content: 'On my way',
      created_at: new Date('2026-10-18T12:00:00.000Z'),
      pickup: {
        id: 'pickup-1',
        family_id: 'family-1',
        title: 'School',
        pickup_time: new Date('2026-10-18T15:00:00.000Z'),
        completed: false,
        location: 'Private address',
        notes: 'Private instructions',
        assignee: { id: 'child-1', name: 'Child', family_id: 'family-1' },
      },
    })

    expect(response).toMatchObject({
      id: 'message-1',
      created_at: '2026-10-18T12:00:00.000Z',
      pickup: {
        id: 'pickup-1',
        title: 'School',
        pickup_time: '2026-10-18T15:00:00.000Z',
        completed: false,
        assignee: { id: 'child-1', name: 'Child' },
      },
    })
    expect(response.pickup).not.toHaveProperty('location')
    expect(response.pickup).not.toHaveProperty('notes')
    expect(
      toMessageResponse({
        family_id: 'family-1',
        pickup: {
          id: 'pickup-2',
          family_id: 'family-1',
          assignee: { id: 'foreign-child', family_id: 'family-2', name: 'Foreign' },
        },
      }).pickup?.assignee,
    ).toBeNull()
    expect(response.sender).toEqual({
      id: 'parent-1',
      name: 'Parent',
      role: 'parent',
    })
    expect(
      toMessageResponse({
        family_id: 'family-1',
        pickup: { id: 'foreign', family_id: 'family-2' },
      }).pickup,
    ).toBeNull()
    expect(
      toMessageResponse({
        family_id: 'family-1',
        sender: { id: 'foreign', family_id: 'family-2', name: 'Foreign' },
      }).sender,
    ).toBeNull()
  })

  it('uses a private message namespace and rejects unsafe filenames', () => {
    const bytes = new Uint8Array([1, 2, 3])
    const filename = messageAttachmentFilename('family-a', bytes, 'png')
    expect(filename).toMatch(/^[a-f0-9]{32}\.png$/)
    expect(messageAttachmentPath('attachment-1')).toBe(
      '/api/messages/attachments/attachment-1',
    )
    expect(messageAttachmentFilePath(filename, '/tmp/messages-test')).toBe(
      `/tmp/messages-test/messages/${filename}`,
    )
    expect(() =>
      messageAttachmentFilePath('../secret.jpg', '/tmp/messages-test'),
    ).toThrow('Invalid message attachment filename')
  })
})
