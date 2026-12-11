/** @jest-environment jsdom */
import * as React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import RegisterPage from '../page'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
}))
jest.mock('@/i18n', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, string | number>, scoped?: { en: Record<string, string> }) => {
      const text = scoped?.en[key] ?? key
      return params ? text.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? `{${name}}`)) : text
    },
  }),
}))

const response = (body: unknown, ok = true) => ({ ok, json: async () => body })

beforeEach(() => {
  window.history.replaceState({}, '', '/register')
  global.fetch = jest.fn().mockResolvedValue(response({}))
})

function fill(container: HTMLElement, values: Record<string, string>) {
  for (const [id, value] of Object.entries(values)) {
    fireEvent.change(container.querySelector(`#${id}`)!, { target: { value } })
  }
}

test('one switch shows and hides both password fields', () => {
  const { container } = render(<RegisterPage />)
  const password = container.querySelector('#password')!
  const confirm = container.querySelector('#confirmPassword')!
  expect(password).toHaveAttribute('type', 'password')
  expect(confirm).toHaveAttribute('type', 'password')

  fireEvent.click(screen.getByRole('button', { name: 'Show password' }))
  expect(password).toHaveAttribute('type', 'text')
  expect(confirm).toHaveAttribute('type', 'text')

  fireEvent.click(screen.getByRole('button', { name: 'Hide password' }))
  expect(password).toHaveAttribute('type', 'password')
  expect(confirm).toHaveAttribute('type', 'password')
})

test('the check-email step names the address and lets a typo be fixed', async () => {
  const { container } = render(<RegisterPage />)
  fill(container, { name: 'Parent', email: 'parnet@example.test', password: 'long-enough-1', confirmPassword: 'long-enough-1' })
  fireEvent.click(container.querySelector('#terms')!)
  fireEvent.submit(container.querySelector('form')!)

  await screen.findByText('Check Your Email')
  expect(screen.getByTestId('register-sent-to')).toHaveTextContent('We sent it to parnet@example.test.')

  fireEvent.click(screen.getByRole('button', { name: 'Wrong email? Sign up again' }))
  expect(container.querySelector('#email')).toHaveValue('parnet@example.test')
  expect(screen.getByRole('button', { name: /Create/i })).toBeEnabled()
})
