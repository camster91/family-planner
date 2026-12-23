export const dynamic = 'force-dynamic'

/** The code OpenAI reads to check that we own this domain. The owner pastes it on their page. */
export function GET() {
  const code = process.env.OPENAI_APPS_DOMAIN_CODE
  return new Response(code ?? 'Not found', {
    status: code ? 200 : 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}
