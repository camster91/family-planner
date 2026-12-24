// Beta support contact (#146).
//
// The same address the Terms page gives. The Help page (/dashboard/help) reads
// it. The owner's page can save another one, which wins (currentSupportEmail).
// If both were empty, Help would show SUPPORT_EMAIL_PENDING_TEXT instead.
export const SUPPORT_EMAIL: string = 'support@ashbi.ca'

export const SUPPORT_EMAIL_PENDING_TEXT = 'Support email coming soon'

/**
 * The address in use now: the one the owner saved on their page, else the
 * constant above. Server only.
 */
export const currentSupportEmail = (): string => process.env.SUPPORT_EMAIL || SUPPORT_EMAIL

/** The support address, or null while it is not set. */
export function supportEmail(value: string = SUPPORT_EMAIL): string | null {
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}
