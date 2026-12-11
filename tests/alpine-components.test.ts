import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  attachDialogLightDismissFallback,
  isPointerOutsideDialog,
} from "../src/lib/alpine/dialog-utils.ts";
import { createStreamCalendarDrawerData } from "../src/lib/alpine/stream-calendar-drawer.ts";
import { createVoteOverlayData } from "../src/lib/alpine/vote-overlay.ts";
import { VOTE_THANK_YOU_MESSAGES } from "../src/lib/vote-messages.ts";
import type {
  CalendarDay,
  StreamWithActivities,
} from "../src/types/streams.ts";

function makeStream(id: number, startTimeText: string): StreamWithActivities {
  return {
    id,
    started_at: `2026-12-05 ${startTimeText}:00`,
    ended_at: "2026-12-05 22:00:00",
    twitch_id: `tw-${id}`,
    vod_id: `vod-${id}`,
    vod_available: true,
    twitch_url: `https://twitch.tv/videos/${id}`,
    start_time_text: startTimeText,
    end_time_text: "22:00",
    spans_next_day: false,
    total_duration_text: "3h 00m",
    is_live: false,
    segments: [],
  };
}

describe("createVoteOverlayData", () => {
  it("handles vote casting, non-repeating thank-you messages, and retraction", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });

    const dispatched: string[] = [];
    const attrs = new Map<string, string>();
    const fakeEl = {
      setAttribute(name: string, value: string) {
        attrs.set(name, value);
      },
    } as unknown as HTMLElement;

    const component = createVoteOverlayData(null) as ReturnType<
      typeof createVoteOverlayData
    > & {
      $dispatch: (event: string) => void;
    };
    component.$dispatch = (event: string) => {
      dispatched.push(event);
    };

    component.handleVoteClick(8, fakeEl);
    assert.equal(component.currentVote, 8);
    assert.equal(component.thankVote, 8);
    assert.equal(component.isRetracting, false);
    assert.equal(component.isThanking, true);
    assert.equal(component.burstingVote, 8);
    assert.equal(attrs.get("hx-swap"), "outerHTML swap:1s");
    assert.ok(
      VOTE_THANK_YOU_MESSAGES.includes(
        component.thankMessage as (typeof VOTE_THANK_YOU_MESSAGES)[number],
      ),
    );

    const firstMessage = component.thankMessage;
    t.mock.timers.tick(500);
    assert.equal(component.burstingVote, null);

    // Voting a different score picks a non-repeating message
    component.handleVoteClick(9, fakeEl);
    assert.equal(component.currentVote, 9);
    assert.equal(component.thankVote, 9);
    assert.notEqual(component.thankMessage, firstMessage);

    // Clicking the active score retracts the vote and closes the overlay
    component.handleVoteClick(9, fakeEl);
    assert.equal(component.currentVote, null);
    assert.equal(component.isRetracting, true);
    assert.equal(component.isThanking, false);
    assert.equal(attrs.get("hx-swap"), "outerHTML swap:400ms");

    t.mock.timers.tick(400);
    assert.deepEqual(dispatched, ["vote-overlay-close"]);

    component.isThanking = true;
    component.resetOverlay();
    assert.equal(component.isThanking, false);
  });
});

describe("createStreamCalendarDrawerData", () => {
  it("opens the native dialog, syncs ?day= URL state, filters streams, and clears state on close", () => {
    const prevWindow = globalThis.window;
    let currentHref =
      "https://knekro.vercel.app/streams?month=2026-12&stream=2";
    const historyCalls: string[] = [];

    globalThis.window = {
      get location() {
        return new URL(currentHref);
      },
      history: {
        replaceState(_state: unknown, _title: string, url: string) {
          currentHref = new URL(url, "https://knekro.vercel.app").toString();
          historyCalls.push(url);
        },
      },
    } as unknown as Window & typeof globalThis;

    try {
      let showModalCount = 0;
      let closeCount = 0;
      let handleCloseRef: (() => void) | null = null;
      const dialogState = {
        open: false,
        showModal() {
          dialogState.open = true;
          showModalCount += 1;
        },
        close() {
          dialogState.open = false;
          closeCount += 1;
          handleCloseRef?.();
        },
      };
      const fakeDialog = dialogState as unknown as HTMLDialogElement;

      const day: CalendarDay = {
        dateStr: "2026-12-05",
        dayNumber: 5,
        isCurrentMonth: true,
        isToday: false,
        isFuture: false,
        streams: [makeStream(1, "17:00"), makeStream(2, "21:00")],
      };

      const component = createStreamCalendarDrawerData({
        todayDateStr: "2026-12-10",
        initialSelectedDay: day,
        initialStreamIndex: 1,
      }) as ReturnType<typeof createStreamCalendarDrawerData> & {
        $refs: Record<string, HTMLElement>;
        $nextTick: (cb?: () => void) => Promise<void>;
      };

      handleCloseRef = () => component.handleDialogClose();
      component.$refs = { drawerDialog: fakeDialog };
      component.$nextTick = (cb?: () => void) => {
        cb?.();
        return Promise.resolve();
      };

      component.init();

      assert.equal(showModalCount, 1);
      assert.equal(fakeDialog.open, true);
      assert.equal(component.drawerOpen, true);
      assert.equal(component.selectedDateStr, "2026-12-05");
      assert.equal(component.activeTab, 1);
      assert.equal(component.visibleStreams().length, 1);
      assert.equal(component.visibleStreams()[0].id, 2);
      assert.equal(component.selectedStream?.id, 1);
      assert.ok(component.formattedDate.length > 0);
      assert.equal(
        component.formattedDate[0],
        component.formattedDate[0].toUpperCase(),
      );
      assert.equal(
        historyCalls.at(-1),
        "/streams?month=2026-12&day=2026-12-05",
      );

      component.activeTab = "all";
      assert.equal(component.visibleStreams().length, 2);
      assert.equal(component.isFutureDate("2026-12-11"), true);
      assert.equal(component.isFutureDate("2026-12-10"), false);

      component.close();
      assert.equal(closeCount, 1);
      assert.equal(fakeDialog.open, false);
      assert.equal(component.drawerOpen, false);
      assert.equal(component.selectedDateStr, "");
      assert.equal(historyCalls.at(-1), "/streams?month=2026-12");
    } finally {
      globalThis.window = prevWindow;
    }
  });
});

describe("dialog-utils light-dismiss fallback", () => {
  it("detects pointer coordinates outside dialog bounds", () => {
    const dialog = {
      getBoundingClientRect: () => ({
        left: 100,
        right: 300,
        top: 50,
        bottom: 250,
      }),
    } as Pick<HTMLDialogElement, "getBoundingClientRect">;

    assert.equal(
      isPointerOutsideDialog({ clientX: 200, clientY: 150 }, dialog),
      false,
    );
    assert.equal(
      isPointerOutsideDialog({ clientX: 99, clientY: 150 }, dialog),
      true,
    );
    assert.equal(
      isPointerOutsideDialog({ clientX: 301, clientY: 150 }, dialog),
      true,
    );
    assert.equal(
      isPointerOutsideDialog({ clientX: 200, clientY: 49 }, dialog),
      true,
    );
    assert.equal(
      isPointerOutsideDialog({ clientX: 200, clientY: 251 }, dialog),
      true,
    );
  });

  it("closes only when both pointerdown and pointerup happen outside on browsers without closedBy", () => {
    const prevWindow = globalThis.window;
    const prevDialogCtor = globalThis.HTMLDialogElement;

    class MockDialogElement {}
    globalThis.window = {} as Window & typeof globalThis;
    globalThis.HTMLDialogElement =
      MockDialogElement as unknown as typeof HTMLDialogElement;

    try {
      const listeners = new Map<string, (e: PointerEvent) => void>();
      let closeCalls = 0;
      const dialog = {
        open: true,
        getBoundingClientRect: () => ({
          left: 100,
          right: 300,
          top: 50,
          bottom: 250,
        }),
        addEventListener(type: string, cb: (e: PointerEvent) => void) {
          listeners.set(type, cb);
        },
        close() {
          closeCalls += 1;
        },
      } as unknown as HTMLDialogElement;

      attachDialogLightDismissFallback(dialog);
      assert.equal(listeners.has("pointerdown"), true);
      assert.equal(listeners.has("pointerup"), true);

      // Drag from inside to outside must not dismiss
      listeners.get("pointerdown")?.({
        clientX: 150,
        clientY: 100,
      } as PointerEvent);
      listeners.get("pointerup")?.({
        clientX: 20,
        clientY: 100,
      } as PointerEvent);
      assert.equal(closeCalls, 0);

      // Press and release outside must dismiss
      listeners.get("pointerdown")?.({
        clientX: 20,
        clientY: 100,
      } as PointerEvent);
      listeners.get("pointerup")?.({
        clientX: 25,
        clientY: 110,
      } as PointerEvent);
      assert.equal(closeCalls, 1);

      // Native closedBy support skips attaching fallback
      (
        MockDialogElement.prototype as unknown as { closedBy: string }
      ).closedBy = "any";
      const nativeListeners = new Map<string, EventListener>();
      const nativeDialog = {
        open: true,
        addEventListener(type: string, cb: EventListener) {
          nativeListeners.set(type, cb);
        },
      } as unknown as HTMLDialogElement;
      attachDialogLightDismissFallback(nativeDialog);
      assert.equal(nativeListeners.size, 0);
    } finally {
      globalThis.window = prevWindow;
      globalThis.HTMLDialogElement = prevDialogCtor;
    }
  });
});
