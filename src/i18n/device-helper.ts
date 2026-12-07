/** Shared-tablet household helper copy. Event, chore and grocery names stay caller-supplied. */
export const deviceHelperEnglish = {
  title: "Household helper",
  question: "Ask about today’s shared plan",
  placeholder: "For example: What’s for dinner?",
  ask: "Show answer",
  unsupported:
    "Try one of the questions below. This helper answers about today’s schedule, dinner, chores and groceries; it cannot make changes.",
  description:
    "Quick answers from this tablet’s board. This helper does not make changes or use AI.",
  schedule: "What’s next today?",
  dinner: "What’s for dinner?",
  chores: "Which chores are left?",
  groceries: "What do we need to buy?",
  empty: "Nothing to show here yet.",
  off: "This section is turned off.",
  saved: "Showing a saved plan. Reconnect to get the latest information.",
  snapshot: "Board updated",
  close: "Close",
  more: "This preview does not show every item.",
  now: "Now",
  dinnerPlanned: "Dinner is planned",
};

export const deviceHelperSpanish: Record<keyof typeof deviceHelperEnglish, string> = {
  title: "Ayuda del hogar",
  question: "Pregunta sobre el plan compartido de hoy",
  placeholder: "Por ejemplo: ¿Qué hay para cenar?",
  ask: "Mostrar respuesta",
  unsupported:
    "Prueba una de las preguntas de abajo. Esta ayuda responde sobre la agenda de hoy, la cena, las tareas y las compras; no puede hacer cambios.",
  description:
    "Respuestas rápidas del tablero de esta tableta. Esta ayuda no hace cambios ni usa IA.",
  schedule: "¿Qué sigue hoy?",
  dinner: "¿Qué hay para cenar?",
  chores: "¿Qué tareas quedan?",
  groceries: "¿Qué necesitamos comprar?",
  empty: "Todavía no hay nada que mostrar aquí.",
  off: "Esta sección está desactivada.",
  saved:
    "Se muestra un plan guardado. Conéctate para obtener la información más reciente.",
  snapshot: "Tablero actualizado",
  close: "Cerrar",
  more: "Esta vista previa no muestra todos los elementos.",
  now: "Ahora",
  dinnerPlanned: "La cena está planificada",
};

export const deviceHelperMessages = { en: deviceHelperEnglish, es: deviceHelperSpanish };
