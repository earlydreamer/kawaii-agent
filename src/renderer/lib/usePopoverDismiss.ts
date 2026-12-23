import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

const POPOVER_EVENT = "kawaii:popover-open";
const VIEWPORT_PAD = 12;

export function usePopoverDismiss({
  open,
  onClose,
  containerRef,
  popoverRef,
  id,
}: {
  open: boolean;
  onClose: () => void;
  containerRef: RefObject<HTMLElement | null>;
  popoverRef?: RefObject<HTMLElement | null>;
  id: string;
}) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    window.dispatchEvent(new CustomEvent(POPOVER_EVENT, { detail: { id } }));

    function onOtherOpen(event: Event) {
      const detail = (event as CustomEvent<{ id?: string }>).detail;
      if (detail?.id !== id) onCloseRef.current();
    }
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (target && containerRef.current?.contains(target)) return;
      onCloseRef.current();
    }
    function onVisibilityChange() {
      if (document.visibilityState === "hidden") onCloseRef.current();
    }

    window.addEventListener(POPOVER_EVENT, onOtherOpen);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener(POPOVER_EVENT, onOtherOpen);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [open, id, containerRef]);

  useLayoutEffect(() => {
    if (!open || !popoverRef) return;

    function clamp() {
      const popover = popoverRef?.current;
      if (!popover) return;
      popover.style.translate = "";
      const rect = popover.getBoundingClientRect();
      if (rect.width === 0) return;
      let dx = 0;
      if (rect.left < VIEWPORT_PAD) dx = VIEWPORT_PAD - rect.left;
      else if (rect.right > window.innerWidth - VIEWPORT_PAD) {
        dx = window.innerWidth - VIEWPORT_PAD - rect.right;
      }
      if (dx !== 0) popover.style.translate = `${dx}px 0`;
    }

    clamp();
    window.addEventListener("resize", clamp);
    return () => window.removeEventListener("resize", clamp);
  }, [open, popoverRef]);
}
