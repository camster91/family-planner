// Tablet pairing is switched off on the live site (/device/pair says so), so the
// landing page may not promise a paired wall tablet. It must also give a way to
// reach support without signing in; Help needs an account.
import fs from 'fs'
import path from 'path'

const read = (rel: string) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8')

describe('landing page shared-screen and contact copy', () => {
  it('does not promise shared-device mode', () => {
    const catalogue = read('i18n/index.tsx')
    expect(catalogue).not.toMatch(/Shared-device views|A shared tablet keeps|on the wall/i)
    expect(catalogue).not.toMatch(/dispositivo compartido|En la pared de casa/i)
  })

  it('links the support address in the footer', () => {
    expect(read('app/landing-page.tsx')).toContain('href={`mailto:${SUPPORT_EMAIL}`}')
  })
})
