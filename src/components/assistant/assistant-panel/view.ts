import type { AssistantPanelController } from "./use-assistant-panel-controller";
import type { createChatActions } from "./chat-actions";
import type { createReviewActions } from "./review-actions";
import type { AssistantError } from "./helpers";

/** Everything AssistantPanel derives per render, for the extracted pieces. */
export type AssistantPanelView = AssistantPanelController &
  ReturnType<typeof createChatActions> &
  ReturnType<typeof createReviewActions> & {
    displayedError: AssistantError | null;
  };
