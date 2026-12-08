export type MemberRemovalCode = 'NOT_A_PARENT' | 'CANNOT_REMOVE_SELF' | 'MEMBER_NOT_FOUND' | 'LAST_PARENT' | 'IDENTITY_CONFLICT'

export class MemberRemovalError extends Error {
  constructor(
    public readonly code: MemberRemovalCode,
    public readonly status: number,
    message: string
  ) {
    super(message)
    this.name = 'MemberRemovalError'
  }
}

export interface MemberRemovalResult {
  removedId: string
  /** Tablets revoked because the removed member paired or confirmed them. */
  tabletsRevoked: number
}
