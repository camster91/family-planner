"use client";
/** Simple mode card copy (Household settings). Feature titles come from feature-display. */
import { useTranslation } from "@/i18n";

const en = {
  title: "Simple mode",
  on: "On",
  off: "Off",
  onBody:
    "Your family sees Today, Calendar, Chores, Lists and Meals. Everything else stays hidden until you turn it on.",
  offBody: "Your family also sees: {list}.",
  offMissing: "Simple mode also needs: {list}.",
  howTo:
    "To turn a section on, open Features and switch it on. It shows up for everyone right away.",
  showMore: "Show more features",
  useSimple: "Switch to simple mode",
  previewTitle: "Switch to simple mode?",
  previewHides: "These will be hidden:",
  previewShows: "These will be turned on:",
  previewKeeps:
    "Nothing is deleted. Turn any of them back on in Features whenever you like.",
  confirm: "Use simple mode",
  confirming: "Switching…",
  cancel: "Cancel",
  applied: "Simple mode is on.",
  undo: "Undo",
  undone: "Your sections are back how they were.",
  failed: "Could not switch to simple mode. Nothing was changed.",
  undoFailed: "Could not undo. Your sections were not changed.",
} as const;

export type SimpleModeMessage = keyof typeof en;

const es: Record<SimpleModeMessage, string> = {
  title: "Modo sencillo",
  on: "Activado",
  off: "Desactivado",
  onBody:
    "Tu familia ve Hoy, Calendario, Tareas, Listas y Comidas. Lo demás queda oculto hasta que lo actives.",
  offBody: "Tu familia también ve: {list}.",
  offMissing: "El modo sencillo también necesita: {list}.",
  howTo:
    "Para activar una sección, abre Funciones y actívala. Aparece para todos al momento.",
  showMore: "Mostrar más funciones",
  useSimple: "Cambiar al modo sencillo",
  previewTitle: "¿Cambiar al modo sencillo?",
  previewHides: "Se ocultarán:",
  previewShows: "Se activarán:",
  previewKeeps:
    "No se borra nada. Vuelve a activar cualquiera en Funciones cuando quieras.",
  confirm: "Usar el modo sencillo",
  confirming: "Cambiando…",
  cancel: "Cancelar",
  applied: "El modo sencillo está activado.",
  undo: "Deshacer",
  undone: "Tus secciones volvieron a como estaban.",
  failed: "No se pudo cambiar al modo sencillo. No se cambió nada.",
  undoFailed: "No se pudo deshacer. Tus secciones no cambiaron.",
};

export const simpleModeMessages = { en, es } as const;

export function useSimpleModeText() {
  const { locale } = useTranslation();
  return (key: SimpleModeMessage, params?: Record<string, string>) => {
    let value: string = (locale === "es" ? es : en)[key];
    for (const [name, replacement] of Object.entries(params ?? {}))
      value = value.replace(`{${name}}`, replacement);
    return value;
  };
}
