const attachedDialogs = new WeakSet<HTMLDialogElement>();

/**
 * Returns true when a pointer event occurred outside the bounding box of `dialog`.
 */
export function isPointerOutsideDialog(
  event: Pick<PointerEvent, "clientX" | "clientY">,
  dialog: Pick<HTMLDialogElement, "getBoundingClientRect">,
): boolean {
  const rect = dialog.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

/**
 * Attaches a Safari-compatible light-dismiss fallback to a `<dialog closedby="any">`
 * when `HTMLDialogElement.prototype.closedBy` is not natively supported.
 * Requires both `pointerdown` and `pointerup` outside the dialog box so text-selection
 * drags ending on the backdrop do not accidentally dismiss the modal.
 */
export function attachDialogLightDismissFallback(
  dialog: HTMLDialogElement | null | undefined,
): void {
  if (
    typeof window === "undefined" ||
    typeof HTMLDialogElement === "undefined" ||
    !dialog ||
    "closedBy" in HTMLDialogElement.prototype ||
    attachedDialogs.has(dialog)
  ) {
    return;
  }

  attachedDialogs.add(dialog);
  let pressedOutside = false;

  dialog.addEventListener("pointerdown", (event: PointerEvent) => {
    pressedOutside = dialog.open && isPointerOutsideDialog(event, dialog);
  });

  dialog.addEventListener("pointerup", (event: PointerEvent) => {
    const shouldClose =
      pressedOutside && dialog.open && isPointerOutsideDialog(event, dialog);
    pressedOutside = false;
    if (shouldClose) {
      dialog.close();
    }
  });

  dialog.addEventListener("pointercancel", () => {
    pressedOutside = false;
  });
}

/**
 * Initializes light-dismiss fallbacks for all `<dialog closedby="any">` elements
 * within `root` on browsers without native `closedBy` support.
 */
export function initDialogLightDismissFallbacks(
  root: ParentNode = document,
): void {
  if (typeof document === "undefined") return;
  const dialogs = root.querySelectorAll<HTMLDialogElement>(
    'dialog[closedby="any"]',
  );
  dialogs.forEach((dialog) => {
    attachDialogLightDismissFallback(dialog);
  });
}
