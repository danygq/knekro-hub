import type { AlpineComponent } from "alpinejs";
import type { CalendarDay, StreamWithActivities } from "../../types/streams.ts";
import { attachDialogLightDismissFallback } from "./dialog-utils.ts";

export interface StreamCalendarDrawerConfig {
  todayDateStr: string;
  initialSelectedDay?: CalendarDay | null;
  initialStreamIndex?: number | "all";
}

export interface StreamCalendarDrawerComponent {
  selectedStreams: StreamWithActivities[];
  activeTab: number | "all";
  selectedDateStr: string;
  formattedDate: string;
  todayDateStr: string;
  drawerOpen: boolean;
  isFuture: boolean;
  readonly selectedStream: StreamWithActivities | null;
  init(): void;
  isFutureDate(dateStr: string): boolean;
  selectDay(
    day: CalendarDay | null,
    preferredStreamIndex?: number | "all",
  ): void;
  visibleStreams(): StreamWithActivities[];
  formatDate(dateStr: string): string;
  close(): void;
  handleDialogClose(): void;
}

/**
 * Alpine `x-data` factory powering the `/streams` calendar and native `<dialog>` detail drawer.
 */
export function createStreamCalendarDrawerData(
  config: StreamCalendarDrawerConfig,
): AlpineComponent<StreamCalendarDrawerComponent> {
  return {
    selectedStreams: [],
    activeTab: "all",
    selectedDateStr: "",
    formattedDate: "",
    todayDateStr: config.todayDateStr,
    drawerOpen: false,
    isFuture: false,
    get selectedStream() {
      return this.selectedStreams && this.selectedStreams.length > 0
        ? this.selectedStreams[0]
        : null;
    },
    init() {
      const dialog = this.$refs?.drawerDialog as HTMLDialogElement | undefined;
      attachDialogLightDismissFallback(dialog);
      if (config.initialSelectedDay) {
        this.selectDay(
          config.initialSelectedDay,
          config.initialStreamIndex ?? "all",
        );
      }
    },
    isFutureDate(dateStr: string) {
      if (!dateStr) return false;
      return dateStr > this.todayDateStr;
    },
    selectDay(day: CalendarDay | null, preferredStreamIndex = "all") {
      if (!day) return;
      this.selectedStreams = day.streams || [];
      this.activeTab = preferredStreamIndex;
      this.selectedDateStr = day.dateStr;
      this.formattedDate = this.formatDate(day.dateStr);
      this.isFuture = Boolean(day.isFuture ?? this.isFutureDate(day.dateStr));
      this.drawerOpen = true;

      if (typeof window !== "undefined") {
        const url = new URL(window.location.href);
        url.searchParams.set("day", day.dateStr);
        url.searchParams.delete("stream");
        const search = url.searchParams.toString();
        window.history.replaceState(
          null,
          "",
          url.pathname + (search ? `?${search}` : "") + url.hash,
        );
      }

      const openDialog = () => {
        const dialog = this.$refs?.drawerDialog as
          HTMLDialogElement | undefined;
        if (dialog && !dialog.open && typeof dialog.showModal === "function") {
          dialog.showModal();
        }
      };

      if (typeof this.$nextTick === "function") {
        void this.$nextTick(openDialog);
      } else {
        openDialog();
      }
    },
    visibleStreams() {
      if (!this.selectedStreams || this.selectedStreams.length === 0) return [];
      if (this.activeTab === "all") return this.selectedStreams;
      const target = this.selectedStreams[this.activeTab];
      return target ? [target] : this.selectedStreams;
    },
    formatDate(dateStr: string) {
      if (!dateStr) return "";
      const parts = dateStr.split("-");
      if (parts.length !== 3) return dateStr;
      const d = new Date(
        Number(parts[0]),
        Number(parts[1]) - 1,
        Number(parts[2]),
      );
      const formatted = d.toLocaleDateString("es-ES", {
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
      });
      return formatted.charAt(0).toUpperCase() + formatted.slice(1);
    },
    close() {
      const dialog = this.$refs?.drawerDialog as HTMLDialogElement | undefined;
      if (dialog?.open && typeof dialog.close === "function") {
        dialog.close();
        return;
      }
      this.handleDialogClose();
    },
    handleDialogClose() {
      this.drawerOpen = false;
      this.selectedDateStr = "";

      if (typeof window !== "undefined") {
        const url = new URL(window.location.href);
        let changed = false;
        if (url.searchParams.has("day")) {
          url.searchParams.delete("day");
          changed = true;
        }
        if (url.searchParams.has("stream")) {
          url.searchParams.delete("stream");
          changed = true;
        }
        if (changed) {
          const search = url.searchParams.toString();
          window.history.replaceState(
            null,
            "",
            url.pathname + (search ? `?${search}` : "") + url.hash,
          );
        }
      }
    },
  };
}
