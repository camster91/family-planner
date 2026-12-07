/**
 * @jest-environment jsdom
 */
// A feature that is off tells a parent where to turn it on. A teen or child
// cannot open Features, so they are told to ask a parent and get no button.
import * as React from 'react'
import { render, screen } from '@testing-library/react'
import { FeatureGate, FeatureOffState } from '../feature-gate'
import { FeaturesProvider } from '@/components/providers/features-provider'
import { defaultFeatures } from '@/lib/features'
import { I18nProvider } from '@/i18n'

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: any) => (
    <a href={String(href)} {...rest}>
      {children}
    </a>
  ),
}))

describe('FeatureOffState', () => {
  it('gives a parent the Open Features link', () => {
    render(<FeatureOffState featureKey="budget" />)
    expect(screen.getByRole('link', { name: /Open Features/ }).getAttribute('href')).toBe('/dashboard/features')
    expect(screen.getByText(/You can turn it on in Features settings/)).toBeTruthy()
  })

  it('tells a child to ask a parent, with no button', () => {
    render(<FeatureOffState featureKey="budget" canManage={false} />)
    expect(screen.queryByRole('link', { name: /Open Features/ })).toBeNull()
    expect(screen.getByText(/A parent can turn it on in Family settings/)).toBeTruthy()
  })

  it('uses the effective provider locale for a direct server-page caller', () => {
    render(
      <I18nProvider locale="es">
        <FeatureOffState featureKey="budget" />
      </I18nProvider>,
    )
    expect(screen.getByRole('heading', { name: 'Función desactivada: Presupuesto' })).toBeTruthy()
    expect(screen.getByRole('link', { name: /Abrir funciones/ })).toBeTruthy()
  })

  it('accepts route-owned localized copy and heading metadata without changing defaults', () => {
    render(
      <FeatureOffState
        featureKey="notes"
        canManage
        headingLevel={1}
        testId="notes-feature-off"
        copy={{
          title: 'Pinned notes is off',
          description: 'Pinned notes are off for this family.',
          askParent: 'Ask a parent to turn on pinned notes.',
          openFeatures: 'Open feature settings',
        }}
      />
    )
    expect(screen.getByTestId('notes-feature-off').querySelector('h1')?.textContent).toBe('Pinned notes is off')
    expect(screen.getByText('Pinned notes are off for this family.')).toBeTruthy()
    expect(screen.getByRole('link', { name: /Open feature settings/ })).toBeTruthy()
  })

  it('FeatureGate reads the role from the features provider', () => {
    const off = { ...defaultFeatures(), budget: false }
    render(
      <FeaturesProvider initial={off} canManage={false}>
        <FeatureGate featureKey="budget">
          <p>budget page</p>
        </FeatureGate>
      </FeaturesProvider>
    )
    expect(screen.queryByText('budget page')).toBeNull()
    expect(screen.queryByRole('link', { name: /Open Features/ })).toBeNull()
  })

  it('localizes default off-state copy while preserving the parent affordance', () => {
    const off = { ...defaultFeatures(), budget: false }
    render(
      <I18nProvider locale="es">
        <FeaturesProvider initial={off} canManage>
          <FeatureGate featureKey="budget">
            <p>budget page</p>
          </FeatureGate>
        </FeaturesProvider>
      </I18nProvider>,
    )
    expect(screen.getByRole('heading', { name: 'Función desactivada: Presupuesto' })).toBeTruthy()
    expect(screen.getByText(/La función «Presupuesto» está desactivada/)).toBeTruthy()
    expect(screen.getByRole('link', { name: /Abrir funciones/ }).getAttribute('href')).toBe('/dashboard/features')
  })
})
