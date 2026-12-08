'use client'

import { useState, useEffect, useRef } from 'react'
import { notifyCalendarChanged } from '@/lib/calendar-planning/changes'
import { useDraftAwareRouter as useRouter } from "@/components/layout/owned-draft-navigation";
import { ArrowLeft, Calendar as CalendarIcon } from 'lucide-react'
import Link from 'next/link'
import { useTranslation } from '@/i18n'
import { calendarFormMessages, type CalendarFormMessage, type CalendarFormError } from '@/i18n/calendar-forms'
import { EventFormDetails } from '@/components/calendar/EventFormDetails'
import { EventDuration } from '@/components/calendar/EventDuration'
import { EventAllDaySwitch } from '@/components/calendar/EventAllDaySwitch'
import { EventPeoplePicker } from '@/components/calendar/EventPeoplePicker'
import type { EventPersonRef } from '@/lib/event-participants'
import { EventRepeatField, NO_REPEAT, repeatRequest, type EventRepeatValue } from '@/components/calendar/EventRepeatField'
import { eventFormRange, parseDateOnly, toDateOnlyLocal } from '@/lib/dates'
import { usePendingFormNavigation, usePendingFormNavigationController } from '@/components/layout/pending-form-navigation'
import { useClientValue } from '@/components/ui/use-hydrated'

/** The ?date= the person came from when it is a real day, else today. */
function suggestedStartDate(): string {
  const requested = new URLSearchParams(window.location.search).get('date')
  return requested && parseDateOnly(requested) ? requested : toDateOnlyLocal(new Date())
}

export default function CreateEventForm({ inSheet = false, onBusyChange, peopleSupported = false, repeatSupported = false }: { inSheet?: boolean; onBusyChange?: (busy: boolean) => void; peopleSupported?: boolean; repeatSupported?: boolean } = {}) {
  const { t } = useTranslation()
  const message = (key: CalendarFormMessage, params?: Record<string, string | number>) => t(key, params, calendarFormMessages)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const optionalDetailsRef = useRef<HTMLDetailsElement>(null)
  const [startDate, setStartDate] = useState('')
  const [startTime, setStartTime] = useState('')
  const [endDate, setEndDate] = useState('')
  const [endTime, setEndTime] = useState('')
  const [duration, setDuration] = useState('')
  // All day: no time of day. The time and duration fields are hidden and the
  // event runs from 00:00 of its day to 23:59 of its last day (src/lib/all-day.ts).
  const [allDay, setAllDay] = useState(false)
  const [location, setLocation] = useState('')
  const [people, setPeople] = useState<EventPersonRef[]>([])
  const [peopleAvailable, setPeopleAvailable] = useState(false)
  const [repeat, setRepeat] = useState<EventRepeatValue>(NO_REPEAT)
  const submitHint = !title.trim() && !startDate ? message('requiredBoth') : !title.trim() ? message('requiredTitle') : !startDate ? message('requiredStart') : null
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<CalendarFormError | null>(null)
  const router = useRouter()
  const directNavigation = usePendingFormNavigationController(loading && !inSheet)
  const sheetNavigation = usePendingFormNavigation()
  const navigation = inSheet ? sheetNavigation : directNavigation
  useEffect(() => { onBusyChange?.(loading) }, [loading, onBusyChange])
  // Start on the day the person came from (?date=YYYY-MM-DD) or today, so a
  // new event needs only a title (#499). Read on the client only to keep SSR
  // stable, and filled in once (an emptied field stays empty).
  const suggestedStart = useClientValue(suggestedStartDate, null)
  const [startSuggested, setStartSuggested] = useState(false)
  if (suggestedStart !== null && !startSuggested) {
    setStartSuggested(true)
    setStartDate((current) => current || suggestedStart)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    setError(null)

    try {
      // Form values are local wall-clock time; send real ISO instants (with offset)
      // An end time without an end date is on the start day (src/lib/dates.ts).
      const range = allDay
        ? eventFormRange({ startDate, startTime: '00:00', endDate: endDate || startDate, endTime: '23:59' })
        : eventFormRange({ startDate, startTime, endDate, endTime }, undefined, duration === '' ? undefined : Number(duration))
      const startDateTime = range?.start
      const endDateTime = range?.end

      if (!startDateTime || !endDateTime) {
        if (optionalDetailsRef.current) optionalDetailsRef.current.open = true
        setError({ key: 'invalidTime' })
        setLoading(false)
        return
      }

      if (new Date(endDateTime) < new Date(startDateTime)) {
        if (optionalDetailsRef.current) optionalDetailsRef.current.open = true
        setError({ key: allDay ? 'lastDayBefore' : 'endBeforeStart' })
        setLoading(false)
        return
      }

      const res = await fetch('/api/events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          description: description || null,
          start_time: startDateTime,
          end_time: endDateTime,
          location: location || null,
          // Sent only when on, so a timed event is the same request as before.
          ...(allDay ? { all_day: true } : {}),
          // Sent only when the server offered the picker and someone is chosen.
          ...(peopleAvailable && people.length ? { participants: people } : {}),
          ...(repeatSupported && repeatRequest(repeat) ? { repeat: repeatRequest(repeat) } : {}),
        }),
      })
      const data = await res.json()

      if (!res.ok) {
        setError(data.error ? { raw: data.error } : { key: 'createFailed' })
        return
      }

      notifyCalendarChanged()
      if ((await navigation?.releaseBeforeNavigation()) === false) return
      if (inSheet) router.back()
      else router.push('/dashboard/calendar')
      router.refresh()
    } catch (err) {
      setError({ key: 'unexpected' })
      console.error(err)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className={inSheet ? "" : "max-w-xl mx-auto pb-20"}>
      {!inSheet && <>
      {/* Back nav */}
      <div className="px-4 pt-4">
        {loading ? (
          <span aria-disabled="true" data-testid="calendar-create-back-busy" className="btn-plain text-base py-2 min-h-[44px]">
            <ArrowLeft className="w-5 h-5" />
            <span>{message('calendar')}</span>
          </span>
        ) : (
          <Link href="/dashboard/calendar" className="btn-plain text-base py-2 min-h-[44px]">
            <ArrowLeft className="w-5 h-5" />
            <span>{message('calendar')}</span>
          </Link>
        )}
      </div>

      <div className="px-4 pt-4">
        <h1 className="text-large-title font-display">{message('newEvent')}</h1>
        <p className="text-subhead text-label-secondary mt-1">{message('createDescription')}</p>
      </div>

      </>}
      <form onSubmit={handleSubmit} className={inSheet ? "space-y-5" : "mt-6 space-y-5 px-4"}>

        {error && (
          <div className="card-apple p-4 border border-[var(--danger)]">
            <p role="alert" className="text-body text-[var(--danger-text)]">{'key' in error ? message(error.key) : error.raw}</p>
          </div>
        )}

        {/* Title */}
        <div>
          <label className="label-apple" htmlFor="title">{message('title')}</label>
          <input
            id="title"
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="input-apple"
            placeholder={message('titlePlaceholder')}
          />
        </div>

        {/* Who it is for comes straight after the title, before date and time. */}
        {peopleSupported && <EventPeoplePicker value={people} onChange={setPeople} onAvailability={setPeopleAvailable} disabled={loading} />}

        <EventAllDaySwitch on={allDay} onChange={(next) => {
          // A last day chosen for an all-day event is not an end time.
          if (!next) setEndDate('')
          setAllDay(next)
        }} disabled={loading} />

        {/* Start */}
        <div>
          <label className="label-apple" htmlFor="startDate">{message(allDay ? 'startDay' : 'start')}</label>
          <div className={allDay ? "grid grid-cols-1 gap-3" : "grid grid-cols-2 gap-3"}>
            <input
              id="startDate"
              type="date"
              required
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="input-apple"
              min={toDateOnlyLocal(new Date())}
            />
            {!allDay && <input
              id="startTime"
              aria-label={message('startTime')}
              type="time"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              className="input-apple"
            />}
          </div>
        </div>

        {allDay && (
          <div>
            <label className="label-apple" htmlFor="lastDay">{message('lastDay')}</label>
            <input
              id="lastDay"
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="input-apple"
              min={startDate || toDateOnlyLocal(new Date())}
              aria-describedby="lastDayHint"
            />
            <p id="lastDayHint" className="text-footnote text-label-secondary mt-2">{message('lastDayHint')}</p>
          </div>
        )}

        {!allDay && <EventDuration value={duration} onChange={next => {
          if (next === '' && optionalDetailsRef.current) optionalDetailsRef.current.open = true
          if (next === '' && duration !== '') {
            const range = eventFormRange({ startDate, startTime, endDate, endTime }, undefined, Number(duration))
            if (range) {
              const end = new Date(range.end)
              setEndDate(`${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, '0')}-${String(end.getDate()).padStart(2, '0')}`)
              setEndTime(`${String(end.getHours()).padStart(2, '0')}:${String(end.getMinutes()).padStart(2, '0')}`)
            }
          }
          setDuration(next)
        }} end={duration === '' ? undefined : eventFormRange({ startDate, startTime, endDate, endTime }, undefined, Number(duration))?.end} />}

        {repeatSupported && <EventRepeatField value={repeat} onChange={setRepeat} startDate={startDate} disabled={loading} />}

        {/* End */}
        <EventFormDetails
          sectionRef={optionalDetailsRef}
          description={description}
          location={location}
          end={!allDay && duration === '' ? eventFormRange({ startDate, startTime, endDate, endTime }, undefined)?.end : undefined}
        >
          <div hidden={allDay || duration !== ''}>
            <label className="label-apple" htmlFor="endDate">{message('end')}</label>
            <div className="grid grid-cols-2 gap-3">
              <input
                id="endDate"
                disabled={allDay || duration !== ''}
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="input-apple"
                min={startDate || toDateOnlyLocal(new Date())}
              />
              <input
                id="endTime"
                disabled={allDay || duration !== ''}
                aria-label={message('endTime')}
                type="time"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="input-apple"
              />
            </div>
          </div>

          {/* Location */}
          <div>
            <label className="label-apple" htmlFor="location">{message('location')}</label>
            <input
              id="location"
              type="text"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              className="input-apple"
              placeholder={message('createLocationPlaceholder')}
            />
          </div>

          {/* Description */}
          <div>
            <label className="label-apple" htmlFor="description">{message('description')}</label>
            <textarea
              id="description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="input-apple min-h-[80px] resize-none"
              placeholder={message('descriptionPlaceholder')}
              rows={3}
            />
          </div>

        </EventFormDetails>

        {/* Submit */}
        <div className={inSheet ? "sticky bottom-0 bg-[var(--surface-elevated)] pt-3 pb-1" : "pt-2"}>
          <button
            type="submit"
            disabled={loading || submitHint !== null}
            aria-describedby={submitHint ? 'create-event-hint' : undefined}
            className="btn-filled w-full"
          >
            {loading ? message('creating') : message('create')}
          </button>
          {submitHint && (
            <p id="create-event-hint" className="text-footnote text-label-secondary mt-2 text-center">
              {submitHint}
            </p>
          )}
        </div>
      </form>
    </div>
  )
}
