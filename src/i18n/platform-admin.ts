"use client";

import { useCoreTranslation } from "@/i18n/core";

/** Copy for the owner's page (Settings → Herewoven owner). */
export const platformAdminMessages = {
  en: {
    title: "Herewoven owner",
    linkDescription: "Service keys and app directories",
    intro: "Only you can see this page. Paste a key and Herewoven sets up the rest.",
    servicesHeading: "Services",
    on: "On",
    onCloudflare: "On, set in Cloudflare",
    off: "Off",
    save: "Save",
    replace: "Replace",
    remove: "Turn off",
    working: "Working…",
    loading: "Loading…",
    copy: "Copy",
    copied: "Copied",
    mailgunTitle: "Email (Mailgun)",
    mailgunHelp: "Sends sign-up, password and invite emails. Use an API key from Mailgun → API security.",
    mailgunKey: "API key",
    mailgunChoose: "Send from which domain?",
    anthropicTitle: "AI helpers (Claude)",
    anthropicHelp:
      "Turns on event import, fridge photo scan, and Smart helpers for families that opt in. You pay Anthropic for what they use.",
    anthropicKey: "Claude API key",
    googleTitle: "Google Calendar",
    googleHelp: "Lets parents connect their Google Calendar. Add this redirect address in Google Cloud first:",
    microsoftTitle: "Outlook calendar",
    microsoftHelp: "Lets parents connect their Outlook calendar. Add this redirect address in Microsoft Entra first:",
    clientId: "Client ID",
    clientSecret: "Client secret",
    supportTitle: "Support email",
    supportHelp: "Shown on the Help page. Both app directories ask for one.",
    supportEmail: "Email",
    chatgptTitle: "ChatGPT domain code",
    chatgptHelp: "OpenAI shows this code when you submit Herewoven. Paste it here and Herewoven shows it to them.",
    chatgptCode: "Code",
    sampleHeading: "Sample family for app reviewers",
    sampleHelp:
      "Claude’s and ChatGPT’s reviewers sign in to this. The family is made up and can’t see anyone else’s.",
    sampleUntil: "On until {date}.",
    sampleMake: "Make sample family",
    sampleAgain: "Make a new password",
    sampleOff: "Turn off",
    sampleEmail: "Email",
    samplePassword: "Password",
    sampleOnce: "Copy the password now. It is shown only this once.",
    errorBAD_VALUE: "That doesn’t look right. Check it and paste it again.",
    errorKEY_REFUSED: "The service didn’t accept that key.",
    errorNO_DOMAIN: "Mailgun has no verified domain yet. Add your domain in Mailgun first.",
    errorNO_ANSWER: "The service didn’t answer. Try again in a minute.",
    errorSAVE_FAILED: "That didn’t work. Please try again.",
  },
  es: {
    title: "Propietario de Herewoven",
    linkDescription: "Claves de servicios y directorios de apps",
    intro: "Solo tú ves esta página. Pega una clave y Herewoven configura el resto.",
    servicesHeading: "Servicios",
    on: "Activado",
    onCloudflare: "Activado desde Cloudflare",
    off: "Desactivado",
    save: "Guardar",
    replace: "Cambiar",
    remove: "Desactivar",
    working: "Un momento…",
    loading: "Cargando…",
    copy: "Copiar",
    copied: "Copiado",
    mailgunTitle: "Correo (Mailgun)",
    mailgunHelp:
      "Envía los correos de registro, contraseña e invitación. Usa una clave de API de Mailgun → API security.",
    mailgunKey: "Clave de API",
    mailgunChoose: "¿Desde qué dominio se envía?",
    anthropicTitle: "Ayudas de IA (Claude)",
    anthropicHelp:
      "Activa la importación de eventos, el escaneo de la nevera y las ayudas inteligentes para las familias que las elijan. Pagas a Anthropic lo que usen.",
    anthropicKey: "Clave de API de Claude",
    googleTitle: "Google Calendar",
    googleHelp:
      "Permite a los padres conectar su Google Calendar. Añade antes esta dirección de redirección en Google Cloud:",
    microsoftTitle: "Calendario de Outlook",
    microsoftHelp:
      "Permite a los padres conectar su calendario de Outlook. Añade antes esta dirección de redirección en Microsoft Entra:",
    clientId: "ID de cliente",
    clientSecret: "Secreto de cliente",
    supportTitle: "Correo de ayuda",
    supportHelp: "Aparece en la página de Ayuda. Los dos directorios de apps lo piden.",
    supportEmail: "Correo",
    chatgptTitle: "Código de dominio de ChatGPT",
    chatgptHelp:
      "OpenAI muestra este código cuando envías Herewoven. Pégalo aquí y Herewoven se lo enseña.",
    chatgptCode: "Código",
    sampleHeading: "Familia de ejemplo para revisores",
    sampleHelp:
      "Los revisores de Claude y ChatGPT entran con esta cuenta. La familia es inventada y no ve la de nadie más.",
    sampleUntil: "Activa hasta el {date}.",
    sampleMake: "Crear familia de ejemplo",
    sampleAgain: "Crear otra contraseña",
    sampleOff: "Desactivar",
    sampleEmail: "Correo",
    samplePassword: "Contraseña",
    sampleOnce: "Copia la contraseña ahora. Solo se muestra esta vez.",
    errorBAD_VALUE: "No parece correcto. Revísalo y pégalo otra vez.",
    errorKEY_REFUSED: "El servicio no aceptó esa clave.",
    errorNO_DOMAIN: "Mailgun aún no tiene un dominio verificado. Añade antes tu dominio en Mailgun.",
    errorNO_ANSWER: "El servicio no respondió. Prueba otra vez en un minuto.",
    errorSAVE_FAILED: "No funcionó. Inténtalo de nuevo.",
  },
} as const;

export type PlatformAdminMessage = keyof typeof platformAdminMessages.en;

export function usePlatformAdminText() {
  const { t } = useCoreTranslation();
  return (key: PlatformAdminMessage, params?: Record<string, string | number>) =>
    t(key, params, platformAdminMessages);
}
