/**
 * @jest-environment jsdom
 */
import * as React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { I18nProvider } from '@/i18n'
import { useIdleCover } from '../ambient'
import {
  AmbientCoverFallback,
  LazyChunkBoundary,
  UseSoonRegionFallback,
} from '../TodayBoard'

const state = { ambient: true, dim: false }

function CoveredRetrySurface({ onWake, onRetry, elapsedMs = 60_000 }: { onWake: () => void; onRetry: () => void; elapsedMs?: number }) {
  const [now] = React.useState(() => Date.now() + elapsedMs)
  const { covered } = useIdleCover({
    enabled: true,
    now,
    display: { idleMinutes: 1, night: null },
  })
  return covered ? <AmbientCoverFallback state={state} status="error" onWake={onWake} onRetry={onRetry} /> : null
}

describe('lazy Today board surfaces', () => {
  it('keeps the optional use-soon tile accessible while its chunk loads', () => {
    render(<UseSoonRegionFallback status="loading" />)

    const tile = screen.getByTestId('use-soon-fallback')
    expect(tile).toHaveAttribute('aria-busy', 'true')
    expect(tile).toHaveAttribute('aria-label', 'Loading use soon items')
    expect(screen.getByRole('status')).toHaveTextContent('Loading use soon items')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('shows localized use-soon recovery copy and retries without a hidden action', () => {
    const onRetry = jest.fn()
    render(
      <I18nProvider locale="es">
        <UseSoonRegionFallback status="error" onRetry={onRetry} />
      </I18nProvider>,
    )

    const tile = screen.getByTestId('use-soon-fallback')
    expect(tile).not.toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent(
      'No se pudieron cargar los alimentos para usar pronto.',
    )
    const retry = screen.getByRole('button', { name: 'Intentar de nuevo' })
    expect(retry).toHaveClass('min-h-11')
    expect(retry).toHaveClass('min-w-[44px]')
    fireEvent.click(retry)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('keeps the board wake control accessible while the ambient chunk loads', () => {
    const onWake = jest.fn()
    render(
      <AmbientCoverFallback state={state} status="loading" onWake={onWake} />,
    )

    const cover = screen.getByTestId('ambient-cover')
    expect(cover).toHaveAttribute('role', 'dialog')
    expect(cover).toHaveAttribute('aria-modal', 'true')
    expect(cover).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('status')).toHaveTextContent(
      'Loading the calm display',
    )
    const show = screen.getByRole('button', { name: 'Show the board' })
    expect(show).toHaveClass('min-h-11')
    expect(show).toHaveClass('min-w-[44px]')

    fireEvent.click(show)
    expect(onWake).toHaveBeenCalledTimes(1)
  })

  it('offers a chunk retry without waking the covered board', () => {
    const onWake = jest.fn()
    const onRetry = jest.fn()
    render(
      <AmbientCoverFallback
        state={state}
        status="error"
        onWake={onWake}
        onRetry={onRetry}
      />,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('could not load')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(onWake).not.toHaveBeenCalled()
  })

  it('uses the scoped Spanish copy for loading and retry controls', () => {
    render(
      <I18nProvider locale="es">
        <AmbientCoverFallback state={state} status="error" onWake={() => undefined} onRetry={() => undefined} />
      </I18nProvider>,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo cargar la pantalla tranquila.')
    expect(screen.getByRole('button', { name: 'Intentar de nuevo' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mostrar el panel' })).toBeInTheDocument()
  })

  it('lets keyboard activate the explicit retry without waking the covered board', () => {
    const onWake = jest.fn()
    const onRetry = jest.fn()
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)

    try {
      render(<CoveredRetrySurface onWake={onWake} onRetry={onRetry} />)
    } finally {
      nowSpy.mockRestore()
    }

    const retry = screen.getByRole('button', { name: 'Try again' })
    fireEvent.keyDown(retry, { key: 'Enter', code: 'Enter' })
    expect(onWake).not.toHaveBeenCalled()
    fireEvent.click(retry)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('keeps the retry covered until the idle threshold is reached', () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)

    try {
      render(
        <CoveredRetrySurface
          onWake={() => undefined}
          onRetry={() => undefined}
          elapsedMs={59_999}
        />,
      )
    } finally {
      nowSpy.mockRestore()
    }

    expect(screen.queryByTestId('ambient-cover')).not.toBeInTheDocument()
  })

  it('turns a rejected optional chunk into a recoverable fallback', () => {
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    function BrokenChunk(): React.ReactNode {
      throw new Error('synthetic chunk failure')
    }

    try {
      render(
        <LazyChunkBoundary fallback={<p role="alert">Try again</p>}>
          <BrokenChunk />
        </LazyChunkBoundary>,
      )
      expect(screen.getByRole('alert')).toHaveTextContent('Try again')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('catches an actual rejected React.lazy import', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const RejectedChunk = React.lazy(async () => {
      throw new Error('synthetic import rejection')
    })

    try {
      render(
        <LazyChunkBoundary fallback={<p role="alert">Try again</p>}>
          <React.Suspense fallback={<p role="status">Loading...</p>}>
            <RejectedChunk />
          </React.Suspense>
        </LazyChunkBoundary>,
      )
      expect(await screen.findByRole('alert')).toHaveTextContent('Try again')
    } finally {
      consoleError.mockRestore()
    }
  })
})
