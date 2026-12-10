import type { AlpineComponent } from "alpinejs";
import { getRandomVoteThankYouMessage } from "../vote-messages.ts";

export interface VoteOverlayComponent {
  currentVote: number | null;
  burstingVote: number | null;
  isRetracting: boolean;
  isThanking: boolean;
  thankVote: number | null;
  thankMessage: string;
  lastMessage: string;
  resetOverlay(): void;
  handleVoteClick(vote: number, el?: HTMLElement | null): void;
}

/**
 * Alpine `x-data` factory powering per-card voting overlays on `/games`.
 */
export function createVoteOverlayData(
  initialVote: number | null = null,
): AlpineComponent<VoteOverlayComponent> {
  return {
    currentVote: initialVote,
    burstingVote: null,
    isRetracting: false,
    isThanking: false,
    thankVote: null,
    thankMessage: "",
    lastMessage: "",
    resetOverlay() {
      this.isThanking = false;
    },
    handleVoteClick(vote: number, el?: HTMLElement | null) {
      const retracting = this.currentVote === vote;
      this.isRetracting = retracting;
      this.burstingVote = vote;

      if (el) {
        el.setAttribute(
          "hx-swap",
          retracting ? "outerHTML swap:400ms" : "outerHTML swap:1s",
        );
      }

      setTimeout(() => {
        this.burstingVote = null;
      }, 480);

      if (retracting) {
        this.currentVote = null;
        this.isThanking = false;
        setTimeout(() => {
          if (typeof this.$dispatch === "function") {
            this.$dispatch("vote-overlay-close");
          }
        }, 400);
        return;
      }

      this.currentVote = vote;
      this.thankVote = vote;
      this.thankMessage = getRandomVoteThankYouMessage(this.lastMessage);
      this.lastMessage = this.thankMessage;
      this.isThanking = true;
    },
  };
}
