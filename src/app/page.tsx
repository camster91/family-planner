import { landingStructuredDataJson } from '@/lib/landing-structured-data'
import LandingPage from './landing-page'

/** Server wrapper: adds the landing page's structured data, then the client page. */
export default function Home() {
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: landingStructuredDataJson() }} />
      <LandingPage />
    </>
  )
}
