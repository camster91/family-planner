"use client";

import { useCoreTranslation } from "@/i18n/core";

/** Copy for connecting AI apps over MCP: the Allow page and Settings → AI apps. */
export const aiAppsMessages = {
  en: {
    expiredTitle: "This link has expired",
    expiredBody: "Go back to your AI app and connect Herewoven again.",
    backHome: "Back to Herewoven",
    parentOnlyTitle: "Ask a parent",
    parentOnlyBody: "Only parents can connect AI apps to the household.",
    goBack: "Go back",
    thisApp: "This AI app",
    allowTitle: "Let {app} use Herewoven?",
    allowBody:
      "{app} will be able to see and change everything you can in Herewoven: chores, calendar, lists, meals, messages, budget and settings.",
    allowEverydayBody:
      "{app} will be able to see and change your household’s chores, calendar, lists, notes and meals.",
    pointNoPrivate:
      "It can’t see messages, money, medicines, addresses you saved or emergency cards.",
    pointActsAsYou: "It acts as you, with the same rules as the app.",
    pointNoAccount: "It can’t delete your account or change your password.",
    pointDisconnect: "You can disconnect it any time in Settings → AI apps.",
    allow: "Allow",
    connecting: "Connecting…",
    cancel: "Cancel",
    genericError: "Something went wrong. Please try again.",
    offlineError:
      "Could not reach Herewoven. Check your connection and try again.",
    stepOpen: "2. Add it to your AI app",
    settingsTitle: "AI apps",
    settingsDescription: "Use Herewoven from Claude, ChatGPT or any AI app",
    stepClaude:
      "Claude: open claude.ai/customize/connectors, press + Add, then Add custom connector.",
    stepChatGpt:
      "ChatGPT: open chatgpt.com/plugins, press +, then Add custom MCP server.",
    stepOther: "Any other AI app: add an MCP server.",
    stepPaste: "3. Paste the address.",
    stepAllow: "Sign in to Herewoven and press Allow. That’s it.",
    addressLabel: "1. Copy this address",
    copy: "Copy",
    copied: "Copied",
    connectedHeading: "Connected",
    loading: "Loading…",
    none: "No AI apps connected yet.",
    connectionDates: "Connected {connected} · last used {used}",
    notUsedYet: "not used yet",
    disconnect: "Disconnect",
    disconnecting: "Disconnecting…",
    disconnectFailed: "Could not disconnect. Please try again.",
  },
  es: {
    expiredTitle: "Este enlace caducó",
    expiredBody: "Vuelve a tu app de IA y conecta Herewoven de nuevo.",
    backHome: "Volver a Herewoven",
    parentOnlyTitle: "Pide ayuda a un padre o madre",
    parentOnlyBody: "Solo los padres pueden conectar apps de IA al hogar.",
    goBack: "Volver",
    thisApp: "Esta app de IA",
    allowTitle: "¿Permitir que {app} use Herewoven?",
    allowBody:
      "{app} podrá ver y cambiar todo lo que tú puedes en Herewoven: tareas, calendario, listas, comidas, mensajes, presupuesto y ajustes.",
    allowEverydayBody:
      "{app} podrá ver y cambiar las tareas, el calendario, las listas, las notas y las comidas de tu hogar.",
    pointNoPrivate:
      "No puede ver mensajes, dinero, medicinas, direcciones guardadas ni fichas de emergencia.",
    pointActsAsYou: "Actúa como tú, con las mismas reglas que la app.",
    pointNoAccount: "No puede borrar tu cuenta ni cambiar tu contraseña.",
    pointDisconnect:
      "Puedes desconectarla cuando quieras en Ajustes → Apps de IA.",
    allow: "Permitir",
    connecting: "Conectando…",
    cancel: "Cancelar",
    genericError: "Algo salió mal. Inténtalo de nuevo.",
    offlineError:
      "No se pudo conectar con Herewoven. Revisa tu conexión e inténtalo de nuevo.",
    stepOpen: "2. Añádela a tu app de IA",
    settingsTitle: "Apps de IA",
    settingsDescription:
      "Usa Herewoven desde Claude, ChatGPT o cualquier app de IA",
    stepClaude:
      "Claude: abre claude.ai/customize/connectors, pulsa + Add y luego Add custom connector.",
    stepChatGpt:
      "ChatGPT: abre chatgpt.com/plugins, pulsa + y luego Add custom MCP server.",
    stepOther: "Otra app de IA: añade un servidor MCP.",
    stepPaste: "3. Pega la dirección.",
    stepAllow: "Inicia sesión en Herewoven y pulsa Permitir. Listo.",
    addressLabel: "1. Copia esta dirección",
    copy: "Copiar",
    copied: "Copiado",
    connectedHeading: "Conectadas",
    loading: "Cargando…",
    none: "Todavía no hay apps de IA conectadas.",
    connectionDates: "Conectada {connected} · último uso {used}",
    notUsedYet: "sin usar todavía",
    disconnect: "Desconectar",
    disconnecting: "Desconectando…",
    disconnectFailed: "No se pudo desconectar. Inténtalo de nuevo.",
  },
} as const;

export type AiAppsMessage = keyof typeof aiAppsMessages.en;

export function useAiAppsText() {
  const { t } = useCoreTranslation();
  return (key: AiAppsMessage, params?: Record<string, string | number>) =>
    t(key, params, aiAppsMessages);
}
