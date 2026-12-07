import type { Locale } from './types'
import { useTranslation } from './index'

/**
 * Presentation copy for the child and teen home. Household-provided names,
 * chore text, notes and server-owned error details stay outside this dictionary.
 */
export const kidHomeEnglish = {
  today: 'Today',
  tomorrow: 'Tomorrow',
  yesterday: 'yesterday',
  wasDue: 'Was due {date}',
  markDoneError: "Couldn't mark it done",
  tryAgain: 'Please try again.',
  connectionError: 'Check your connection and try again.',
  signedOut: 'Sign in again, then try.',
  notYourChore: 'Only the person it is for, or a parent, can tick this one.',
  choreGone: 'This chore is not here any more. Ask a parent.',
  choreChanged: 'This chore just changed. Refresh to see it.',
  done: 'Done',
  doneToast: '“{title}” done',
  parentWillCheck: 'A parent will check it.',
  undoError: "Couldn't undo",
  haveAnotherGo: 'Have another go',
  didIt: 'You did it!',
  greeting: 'Hi, {name}!',
  greetingFallback: 'there',
  limitedWork:
    'Showing a limited set of your chores. A parent can help you find any others.',
  todayMissions: "Today's Missions",
  stillToDo: 'Still to do',
  routineCatchup: 'Routine catch-up',
  catchupDescription: 'Earlier steps to finish when you can.',
  showLess: 'Show less',
  showMore: 'Show more ({count})',
  todayChores: "Today's chores",
  close: 'Close',
  allDoneForToday: 'All done for today!',
  allDoneToday: 'All done for today.',
  enjoyDay: 'Enjoy your day, superstar!',
  nothingNewToday: 'Nothing new today!',
  finishAbove: 'Finish the ones above when you can.',
  level: 'Level {level}',
  pointsToGo: '{count} points to go!',
  more: '+{count} more',
  comingUp: 'Coming up',
  allDay: 'All day',
  allDone: 'All done',
  progressDone: '{done} of {total} done',
  progressLabel: '{name} progress',
  stepOf: 'step {step} of {total}',
  next: 'Next',
  doneWaiting: 'done, waiting for a parent to check',
  doneChecked: 'done, checked by a parent',
  waitingForParent: 'Waiting for a parent',
  checkedByParent: 'Checked by a parent',
  readAloud: 'Read aloud',
  referencePhoto: 'Picture from a parent',
  waitingHeading: 'Finished',
  waitingRow: "Waiting for a parent's check",
  waitingPoints: '{count} points when checked',
  claimedHeading: 'Claimed rewards',
  claimedWaiting: 'Claimed — waiting for a parent',
  teenTodo: 'To do',
  teenDone: 'Done',
  teenAllDoneForToday: 'All done for today',
  teenAllDoneToday: 'All done for today.',
  teenEnjoyDay: 'Nothing else is due today.',
  teenNothingNewToday: 'Nothing new today',
  teenOverdue: 'Overdue',
  teenPoints: '{count} pts',
  teenWaitingPoints: '{count} pts when checked',
  teenPointsToGo: '{count} pts to the next level',
  teenLevel: 'Level {level} · {points} pts',
  savedWillSync: 'Saved, will sync',
  savedOffline: "Saved on this device. It will sync when you're back online.",
  syncRefusedTitle: '“{title}” was not marked done',
  syncRefusedChanged: 'It changed while you were offline. Check it and tap again.',
  syncRefusedGone: 'It was removed while you were offline.',
  syncRefusedFailed: 'It could not be saved. Tap it again.',
} as const

export const kidHomeSpanish: Record<keyof typeof kidHomeEnglish, string> = {
  today: 'Hoy',
  tomorrow: 'Mañana',
  yesterday: 'ayer',
  wasDue: 'Era para {date}',
  markDoneError: 'No se pudo marcar como hecha',
  tryAgain: 'Inténtalo de nuevo.',
  connectionError: 'Revisa tu conexión e inténtalo de nuevo.',
  signedOut: 'Vuelve a iniciar sesión e inténtalo.',
  notYourChore: 'Solo la persona a la que le toca, o un padre, puede marcar esta.',
  choreGone: 'Esta tarea ya no está. Pregunta a un padre.',
  choreChanged: 'Esta tarea acaba de cambiar. Actualiza para verla.',
  done: 'Hecha',
  doneToast: '«{title}» hecha',
  parentWillCheck: 'Un padre o madre la revisará.',
  undoError: 'No se pudo deshacer',
  haveAnotherGo: 'Inténtalo de nuevo',
  didIt: '¡Lo lograste!',
  greeting: '¡Hola, {name}!',
  greetingFallback: 'ahí',
  limitedWork:
    'Se muestra una parte de tus tareas. Un padre o madre puede ayudarte a encontrar las demás.',
  todayMissions: 'Misiones de hoy',
  stillToDo: 'Pendientes',
  routineCatchup: 'Rutinas pendientes',
  catchupDescription: 'Termina estos pasos anteriores cuando puedas.',
  showLess: 'Mostrar menos',
  showMore: 'Mostrar más ({count})',
  todayChores: 'Tareas de hoy',
  close: 'Cerrar',
  allDoneForToday: '¡Todo listo por hoy!',
  allDoneToday: 'Todo listo por hoy.',
  enjoyDay: '¡Disfruta tu día, campeón!',
  nothingNewToday: '¡Nada nuevo hoy!',
  finishAbove: 'Termina las tareas de arriba cuando puedas.',
  level: 'Nivel {level}',
  pointsToGo: '¡Te faltan {count} puntos!',
  more: '+{count} más',
  comingUp: 'Próximamente',
  allDay: 'Todo el día',
  allDone: 'Todo listo',
  progressDone: '{done} de {total} hechas',
  progressLabel: 'Progreso de {name}',
  stepOf: 'paso {step} de {total}',
  next: 'Siguiente',
  doneWaiting: 'hecha, esperando que un padre o madre la revise',
  doneChecked: 'hecha, revisada por un padre o madre',
  waitingForParent: 'Esperando que un padre o madre la revise',
  checkedByParent: 'Revisada por un padre o madre',
  readAloud: 'Leer en voz alta',
  referencePhoto: 'Foto de un padre o madre',
  waitingHeading: 'Terminadas',
  waitingRow: 'Esperando la revisión de un padre o madre',
  waitingPoints: '{count} puntos cuando la revisen',
  claimedHeading: 'Premios canjeados',
  claimedWaiting: 'Canjeado: esperando a un padre o madre',
  teenTodo: 'Por hacer',
  teenDone: 'Hecha',
  teenAllDoneForToday: 'Todo listo por hoy',
  teenAllDoneToday: 'Todo listo por hoy.',
  teenEnjoyDay: 'No tienes nada más para hoy.',
  teenNothingNewToday: 'Nada nuevo hoy',
  teenOverdue: 'Atrasadas',
  teenPoints: '{count} pts',
  teenWaitingPoints: '{count} pts cuando la revisen',
  teenPointsToGo: '{count} pts para el siguiente nivel',
  teenLevel: 'Nivel {level} · {points} pts',
  savedWillSync: 'Guardada, se sincronizará',
  savedOffline: 'Guardada en este dispositivo. Se sincronizará cuando vuelvas a tener conexión.',
  syncRefusedTitle: '“{title}” no se marcó como hecha',
  syncRefusedChanged: 'Cambió mientras no tenías conexión. Revísala y tócala otra vez.',
  syncRefusedGone: 'Se quitó mientras no tenías conexión.',
  syncRefusedFailed: 'No se pudo guardar. Tócala otra vez.',
}

export const kidHomeMessages: Record<
  Locale,
  Record<keyof typeof kidHomeEnglish, string>
> = {
  en: kidHomeEnglish,
  es: kidHomeSpanish,
}

export type KidHomeMessage = keyof typeof kidHomeEnglish

/**
 * What a child sees when marking a chore done fails, by HTTP status. Never the
 * server's own text: it is English, may be technical, and may be an object.
 */
export function kidMarkDoneMessage(status: number): KidHomeMessage {
  if (status === 401) return 'signedOut'
  if (status === 403) return 'notYourChore'
  if (status === 404) return 'choreGone'
  if (status === 409) return 'choreChanged'
  return 'tryAgain'
}

/** Why a queued tick was put back (machine code from the offline queue). */
export function kidSyncRefusedMessage(code: string | undefined): KidHomeMessage {
  if (code === 'NOT_FOUND') return 'syncRefusedGone'
  if (code === 'CHORE_REASSIGNED' || code === 'CHORE_CHANGED_SINCE_QUEUED' || code === 'CONFLICT' || code === 'FORBIDDEN')
    return 'syncRefusedChanged'
  return 'syncRefusedFailed'
}

export function useKidHomeText() {
  const { t: translate } = useTranslation()
  return (key: KidHomeMessage, params?: Record<string, string | number>) =>
    translate(key, params, kidHomeMessages)
}
