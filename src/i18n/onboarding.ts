"use client";

import { useCallback } from "react";
import { useCoreTranslation } from "@/i18n/core";
import type { Locale } from "./types";

export const onboardingEnglish = {
  welcomeDescription:
    "Create a shared place for your household. You can add people now or come back later.",
  createTitle: "Create your family",
  createDescription:
    "Choose a name for your household. Next, you can add everyone who shares it.",
  familyNameLabel: "Family name",
  familyNamePlaceholder: "e.g. The Smith Family",
  createFamily: "Create family",
  creatingFamily: "Creating family…",
  progressLabel: "Onboarding progress",
  joinPrompt: "Already have a family code or invite?",
  joinExisting: "Join an existing family",
  addEveryoneTitle: "Add everyone in your family",
  addEveryoneDescription:
    "Choose how each person will use Herewoven. You can invite an account, add a shared-screen profile when supported, or do it later from Family.",
  accountOptionTitle: "Their own account or phone",
  accountOptionDescription:
    "Send an email invite for a login, or use the in-person code on another phone. Choose a parent, teen, or child role.",
  addAccount: "Invite an account",
  openFullInvitePage: "Open the full invite page",
  profileOptionTitle: "Shared household screen",
  profileOptionDescription:
    "For someone without an email or personal device. This creates a name-only presentation profile with no login or invitation; it never grants parent access.",
  profileUnavailable:
    "Shared-screen profiles are unavailable on this server. Use an account invite instead.",
  profileChecking: "Checking shared-screen support…",
  checkAgain: "Check again",
  peopleAddedOne: "{count} household person added",
  peopleAddedMany: "{count} household people added",
  accountInviteTitle: "Invite someone with an account",
  accountInviteDescription:
    "They will receive a one-time link and create their own login. This sends an email.",
  emailLabel: "Email",
  emailPlaceholder: "alex@example.com",
  roleLabel: "Role",
  roleChild: "Child",
  roleTeen: "Teen",
  roleParent: "Parent",
  sendInvite: "Send invite",
  sendingInvite: "Sending invite…",
  inviteSent: "Invite sent. You can add another person.",
  inviteError: "Could not send the invite. Your entry is still here.",
  rosterRefreshing: "Refreshing the household roster…",
  rosterStale: "Saved. The roster is not current yet; your changes are safe.",
  retryRoster: "Refresh roster",
  close: "Close",
  createError: "Could not create your family. Please try again.",
  invalidResponse: "The server returned an unexpected family response.",
  reconcileFound: "Your family was created. Continue adding people below.",
  reconcileUnknown:
    "We could not confirm whether your family was created. Your name is still here; try again when ready.",
  next: "Next",
  skipForNow: "Skip for now",
  choresTitle: "Add three chores",
  choresDescription:
    "Start with three things that happen every day. Each one repeats daily from today; you can change them or add more in Chores.",
  choreTitleLabel: "Chore {number}",
  choreWhoLabel: "Who does chore {number}",
  choreRemove: "Remove chore {number}",
  choreAddRow: "Add another chore",
  choreIdeas: "Ideas",
  choreSaveOne: "Add 1 chore",
  choreSaveMany: "Add {count} chores",
  choreSaving: "Adding chores…",
  choreAdded: "Added",
  choreFailed: "This chore was not added. It is still here; try again.",
  choreUncertain:
    "Not confirmed yet. Try again to check; it will not be added twice.",
  choresPeopleLoading: "Loading your household…",
  choresPeopleError: "Could not load your household. Check your connection and try again.",
  choresEmpty: "Type a chore or pick an idea.",
  retry: "Try again",
  suggestion_makeBed: "Make your bed",
  suggestion_tidyRoom: "Tidy your room",
  suggestion_setTable: "Set the table",
  suggestion_feedPet: "Feed the pet",
  suggestion_dishes: "Unload the dishwasher",
  suggestion_trash: "Take out the trash",
  suggestion_laundry: "Put laundry away",
  suggestion_homework: "Do homework",
  calendarTitle: "Bring in your calendar",
  calendarDescription:
    "See school, work and activities on Today, next to the chores.",
  calendarLinkTitle: "Paste a calendar link",
  calendarLinkHint:
    "Works with iCloud, Google and Outlook: copy the calendar's public or ICS link (it often starts with webcal:// or ends in .ics). Herewoven reads it; changes stay in the original calendar.",
  calendarLinkLabel: "Calendar link",
  calendarLinkPlaceholder: "webcal://…",
  calendarNameLabel: "Name on Herewoven",
  calendarDefaultName: "Family calendar",
  calendarAdd: "Add calendar",
  calendarAdding: "Adding calendar…",
  calendarAdded: "Calendar added. Its events appear on Today within a few minutes.",
  calendarError: "Could not add this calendar. Check the link and try again.",
  calendarConnectTitle: "Or connect an account",
  calendarConnectHint:
    "Two-way sync: events you add in Herewoven also go to that calendar. You pick which calendar in Settings.",
  calendarConnect: "Connect {provider}",
  calendarConnecting: "Opening {provider}…",
  calendarConnectError: "Could not start connecting. Try again, or paste a link instead.",
  goToToday: "Go to Today",
} as const;

export const onboardingSpanish = {
  welcomeDescription:
    "Crea un lugar compartido para tu hogar. Puedes añadir personas ahora o volver más tarde.",
  createTitle: "Crea tu familia",
  createDescription:
    "Elige un nombre para tu hogar. Después podrás añadir a todas las personas que lo comparten.",
  familyNameLabel: "Nombre de la familia",
  familyNamePlaceholder: "p. ej., La familia García",
  createFamily: "Crear familia",
  creatingFamily: "Creando familia…",
  progressLabel: "Progreso de incorporación",
  joinPrompt: "¿Ya tienes un código o una invitación?",
  joinExisting: "Unirse a una familia existente",
  addEveryoneTitle: "Añade a todas las personas de tu familia",
  addEveryoneDescription:
    "Elige cómo usará Herewoven cada persona. Puedes invitar una cuenta, añadir un perfil para una pantalla compartida cuando esté disponible o hacerlo más tarde desde Familia.",
  accountOptionTitle: "Su propia cuenta o teléfono",
  accountOptionDescription:
    "Envía una invitación por correo para crear un inicio de sesión o usa el código en otro teléfono. Elige el rol de padre o madre, adolescente o niño o niña.",
  addAccount: "Invitar una cuenta",
  openFullInvitePage: "Abrir la página completa de invitaciones",
  profileOptionTitle: "Pantalla compartida del hogar",
  profileOptionDescription:
    "Para alguien sin correo electrónico o dispositivo personal. Crea un perfil de presentación con solo nombre, sin inicio de sesión ni invitación; nunca concede acceso de padre o madre.",
  profileUnavailable:
    "Los perfiles para pantallas compartidas no están disponibles en este servidor. Usa una invitación con cuenta.",
  profileChecking: "Comprobando la compatibilidad con pantallas compartidas…",
  checkAgain: "Comprobar de nuevo",
  peopleAddedOne: "{count} persona del hogar añadida",
  peopleAddedMany: "{count} personas del hogar añadidas",
  accountInviteTitle: "Invita a alguien con una cuenta",
  accountInviteDescription:
    "Recibirá un enlace de un solo uso y creará su propio inicio de sesión. Esto envía un correo electrónico.",
  emailLabel: "Correo electrónico",
  emailPlaceholder: "alex@example.com",
  roleLabel: "Rol",
  roleChild: "Niño o niña",
  roleTeen: "Adolescente",
  roleParent: "Padre o madre",
  sendInvite: "Enviar invitación",
  sendingInvite: "Enviando invitación…",
  inviteSent: "Invitación enviada. Puedes añadir a otra persona.",
  inviteError: "No se pudo enviar la invitación. Tus datos siguen aquí.",
  rosterRefreshing: "Actualizando la lista del hogar…",
  rosterStale: "Guardado. La lista aún no está actualizada; tus cambios están a salvo.",
  retryRoster: "Actualizar la lista",
  close: "Cerrar",
  createError: "No se pudo crear la familia. Inténtalo de nuevo.",
  invalidResponse: "El servidor devolvió una respuesta de familia inesperada.",
  reconcileFound: "Tu familia se creó. Sigue añadiendo personas abajo.",
  reconcileUnknown:
    "No pudimos confirmar si se creó tu familia. El nombre sigue aquí; inténtalo de nuevo cuando quieras.",
  next: "Siguiente",
  skipForNow: "Omitir por ahora",
  choresTitle: "Añade tres tareas",
  choresDescription:
    "Empieza con tres cosas que se hacen cada día. Cada una se repite a diario desde hoy; puedes cambiarlas o añadir más en Tareas.",
  choreTitleLabel: "Tarea {number}",
  choreWhoLabel: "Quién hace la tarea {number}",
  choreRemove: "Quitar la tarea {number}",
  choreAddRow: "Añadir otra tarea",
  choreIdeas: "Ideas",
  choreSaveOne: "Añadir 1 tarea",
  choreSaveMany: "Añadir {count} tareas",
  choreSaving: "Añadiendo tareas…",
  choreAdded: "Añadida",
  choreFailed: "Esta tarea no se añadió. Sigue aquí; inténtalo de nuevo.",
  choreUncertain:
    "Aún no está confirmada. Inténtalo de nuevo para comprobarlo; no se añadirá dos veces.",
  choresPeopleLoading: "Cargando tu hogar…",
  choresPeopleError: "No se pudo cargar tu hogar. Revisa la conexión e inténtalo de nuevo.",
  choresEmpty: "Escribe una tarea o elige una idea.",
  retry: "Reintentar",
  suggestion_makeBed: "Hacer la cama",
  suggestion_tidyRoom: "Ordenar el cuarto",
  suggestion_setTable: "Poner la mesa",
  suggestion_feedPet: "Dar de comer a la mascota",
  suggestion_dishes: "Vaciar el lavavajillas",
  suggestion_trash: "Sacar la basura",
  suggestion_laundry: "Guardar la ropa",
  suggestion_homework: "Hacer los deberes",
  calendarTitle: "Trae tu calendario",
  calendarDescription:
    "Ve el colegio, el trabajo y las actividades en Hoy, junto a las tareas.",
  calendarLinkTitle: "Pega el enlace de un calendario",
  calendarLinkHint:
    "Funciona con iCloud, Google y Outlook: copia el enlace público o ICS del calendario (suele empezar por webcal:// o terminar en .ics). Herewoven lo lee; los cambios se hacen en el calendario original.",
  calendarLinkLabel: "Enlace del calendario",
  calendarLinkPlaceholder: "webcal://…",
  calendarNameLabel: "Nombre en Herewoven",
  calendarDefaultName: "Calendario familiar",
  calendarAdd: "Añadir calendario",
  calendarAdding: "Añadiendo calendario…",
  calendarAdded: "Calendario añadido. Sus eventos aparecen en Hoy en unos minutos.",
  calendarError: "No se pudo añadir este calendario. Revisa el enlace e inténtalo de nuevo.",
  calendarConnectTitle: "O conecta una cuenta",
  calendarConnectHint:
    "Sincronización en ambos sentidos: los eventos que añadas en Herewoven también van a ese calendario. Eliges el calendario en Ajustes.",
  calendarConnect: "Conectar {provider}",
  calendarConnecting: "Abriendo {provider}…",
  calendarConnectError: "No se pudo empezar a conectar. Inténtalo de nuevo o pega un enlace.",
  goToToday: "Ir a Hoy",
} as const;

export type OnboardingMessage = keyof typeof onboardingEnglish;
export const onboardingMessages: Record<
  Locale,
  Record<OnboardingMessage, string>
> = {
  en: onboardingEnglish,
  es: onboardingSpanish,
};

export function useOnboardingText() {
  const { t } = useCoreTranslation();
  return useCallback((key: OnboardingMessage, params?: Record<string, string | number>) =>
    t(key, params, onboardingMessages), [t]);
}
