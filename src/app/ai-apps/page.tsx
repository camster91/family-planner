import type { Metadata } from 'next'
import Link from 'next/link'
import { LegalPage, type LegalSection } from '@/components/legal/LegalPage'
import { PRODUCT_BRAND } from '@/lib/brand'

const NAME = PRODUCT_BRAND.name

export const metadata: Metadata = {
  title: `Use ${NAME} with Claude or ChatGPT`,
  description: `Connect ${NAME} to the AI app you already use.`,
}

const link = 'text-primary underline underline-offset-2'

/** The public guide that Claude's and ChatGPT's app directories link to. */
const sections: LegalSection[] = [
  {
    id: 'connect',
    title: 'Connect',
    body: (
      <ol className="list-decimal space-y-2 pl-6">
        <li>
          In {NAME}, open Settings, AI apps and copy the address.
        </li>
        <li>
          Claude: open claude.ai/customize/connectors, press + Add, then Add custom connector. ChatGPT: open
          chatgpt.com/plugins, press +, then Add custom MCP server.
        </li>
        <li>Paste the address, sign in to {NAME} and press Allow.</li>
      </ol>
    ),
  },
  {
    id: 'ask',
    title: 'Things to ask',
    body: (
      <ul className="list-disc space-y-2 pl-6">
        <li>What is on our calendar this week?</li>
        <li>Add milk and eggs to the grocery list.</li>
        <li>Give Leo a chore to feed the cat every day.</li>
        <li>Plan tacos for dinner on Thursday.</li>
      </ul>
    ),
  },
  {
    id: 'access',
    title: 'What it can do',
    body: (
      <p>
        Only a parent can connect an AI app, and it acts as that parent. The Allow page says what it will be able to
        see and change. It can&apos;t delete your account or change your password. What is shared is in the{' '}
        <Link href="/privacy" className={link}>
          Privacy Policy
        </Link>
        .
      </p>
    ),
  },
  {
    id: 'disconnect',
    title: 'Disconnect',
    body: <p>Open Settings, AI apps and press Disconnect. It stops working right away.</p>,
  },
]

export default function AiAppsPage() {
  return (
    <LegalPage
      current="ai-apps"
      title={`Use ${NAME} with Claude or ChatGPT`}
      updated="December 2026"
      summary={[
        <>Ask the AI app you already use to check the calendar, add chores, fill the grocery list or plan dinner.</>,
        <>A parent connects it once, and can disconnect it at any time.</>,
      ]}
      sections={sections}
    />
  )
}
