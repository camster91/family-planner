import type { AssistantSourceGuard } from "./assistant-source-proof";
export type PersonListItemActor = { familyId: string; addedBy: string; role: string; generation: number };
export type PersonListItemAuthorityRefusal = { status: 401 | 403 | 404; body: { error: string } };
export type PersonListItemOptions = { groceryOnly?: boolean; sourceGuard?: AssistantSourceGuard; requireListCreation?: boolean };
