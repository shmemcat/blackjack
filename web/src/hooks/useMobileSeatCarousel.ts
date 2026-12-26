import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";

export const MOBILE_TABLE_QUERY = "(max-width: 768px)";

function matchesMobileQuery(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia(MOBILE_TABLE_QUERY).matches;
}

// Shortest circular distance around the table; ties move clockwise.
export function seatOffset(seat: number, viewed: number, count: number): number {
  if (count <= 0) return 0;
  const forward = (seat - viewed + count) % count;
  return forward > count / 2 ? forward - count : forward;
}

export function useMobileSeatCarousel(count: number, target: number) {
  const [mobile, setMobile] = useState<boolean>(matchesMobileQuery);
  const [following, setFollowing] = useState<boolean>(true);
  const [browsedSeat, setBrowsedSeat] = useState<number>(0);
  const gesture = useRef<{ x: number; y: number; id: number } | null>(null);
  const suppressClick = useRef(false);

  const cycled = mobile && count >= 4;
  const safeTarget = count > 0 ? Math.min(Math.max(target, 0), count - 1) : 0;
  const safeBrowsed =
    count > 0 ? Math.min(Math.max(browsedSeat, 0), count - 1) : 0;
  const viewedSeat = following ? safeTarget : safeBrowsed;

  useEffect(() => {
    if (count > 0 && browsedSeat >= count) {
      setBrowsedSeat(count - 1);
    }
  }, [count, browsedSeat]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const media = window.matchMedia(MOBILE_TABLE_QUERY);
    const onChange = () => setMobile(media.matches);
    onChange();
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    }
    media.addListener(onChange);
    return () => media.removeListener(onChange);
  }, []);

  const view = (seat: number) => {
    if (count <= 0) return;
    setBrowsedSeat(((seat % count) + count) % count);
    setFollowing(false);
  };

  const move = (direction: number) => view(viewedSeat + direction);

  const toggleFollowing = () => {
    setBrowsedSeat(viewedSeat);
    setFollowing((value) => !value);
  };

  return {
    mobile,
    cycled,
    following,
    viewedSeat,
    view,
    move,
    toggleFollowing,
    swipe: {
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        if (event.button !== 0 || !event.isPrimary) return;
        suppressClick.current = false;
        gesture.current = {
          x: event.clientX,
          y: event.clientY,
          id: event.pointerId,
        };
      },
      onPointerMove(event: PointerEvent<HTMLDivElement>) {
        const start = gesture.current;
        if (!start || start.id !== event.pointerId) return;
        const dx = event.clientX - start.x;
        if (
          Math.abs(dx) > 12 &&
          Math.abs(dx) > Math.abs(event.clientY - start.y) * 1.5
        ) {
          event.currentTarget.setPointerCapture?.(event.pointerId);
          suppressClick.current = true;
        }
      },
      onPointerUp(event: PointerEvent<HTMLDivElement>) {
        const start = gesture.current;
        gesture.current = null;
        if (!start || start.id !== event.pointerId) return;
        const dx = event.clientX - start.x;
        if (
          Math.abs(dx) >= 48 &&
          Math.abs(dx) > Math.abs(event.clientY - start.y) * 1.5
        ) {
          suppressClick.current = true;
          move(dx < 0 ? 1 : -1);
        }
      },
      onPointerCancel() {
        gesture.current = null;
      },
      onClickCapture(event: MouseEvent<HTMLDivElement>) {
        if (suppressClick.current) {
          event.preventDefault();
          event.stopPropagation();
          suppressClick.current = false;
        }
      },
      onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        move(event.key === "ArrowRight" ? 1 : -1);
      },
    },
  };
}
