/** Parent-only "a connected calendar stopped syncing" notice (Today, Calendar, Settings). */
export const calendarSyncHealthEnglish = {
  title: "A connected calendar is not syncing",
  titleMany: "{count} connected calendars are not syncing",
  reconnectMine:
    "{provider} lost access. Reconnect it to keep the family calendar up to date.",
  reconnectOther: "{name} needs to reconnect {provider}.",
  failing: "{provider} keeps failing to sync. Check it in Settings.",
  stale: "{provider} has not synced in over a week.",
  reconnect: "Reconnect",
  reconnectLabel: "Reconnect {provider}",
  openSettings: "Check calendars",
} as const;
export type CalendarSyncHealthMessage = keyof typeof calendarSyncHealthEnglish;
export const calendarSyncHealthSpanish: Record<CalendarSyncHealthMessage, string> = {
  title: "Un calendario conectado no se está sincronizando",
  titleMany: "{count} calendarios conectados no se están sincronizando",
  reconnectMine:
    "{provider} perdió el acceso. Vuelve a conectarlo para mantener al día el calendario familiar.",
  reconnectOther: "{name} debe volver a conectar {provider}.",
  failing: "{provider} sigue sin poder sincronizarse. Revísalo en Ajustes.",
  stale: "{provider} no se ha sincronizado en más de una semana.",
  reconnect: "Volver a conectar",
  reconnectLabel: "Volver a conectar {provider}",
  openSettings: "Revisar calendarios",
};
export const calendarSyncHealthMessages = {
  en: calendarSyncHealthEnglish,
  es: calendarSyncHealthSpanish,
};
