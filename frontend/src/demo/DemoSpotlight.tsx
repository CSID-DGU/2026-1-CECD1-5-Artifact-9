import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { GuideAction } from "./guideActions";
import { trackTarget, type GuideDock } from "./spotlightTracker";
import "./demoSpotlight.css";

type Props = {
  /** 지금 누르거나 입력할 곳. 없으면 아무것도 그리지 않는다. */
  action: GuideAction | null;
  /** 안내 패널이 지금 서 있는 자리와, 표시를 가릴 때 옮겨 달라고 알리는 통로. */
  dock: GuideDock;
  onDock: (dock: GuideDock) => void;
  /** 표시가 화면에 안 보이면(스크롤해 지나감·다른 창에 가림) 그 할 일의 id 를, 보이면 null 을 알린다. */
  onHidden: (actionId: string | null) => void;
};

/**
 * 데모 체험 가이드가 '지금 누르거나 입력할 곳'에 두르는 테두리와 말풍선.
 *
 * 화면을 덮지도 어둡게 하지도 않는다 — 표시는 클릭을 받지 않아(pointer-events: none) 그 아래 버튼이 그대로 눌리고,
 * 체험자는 표시와 상관없이 무엇이든 누를 수 있다.
 * body 에 따로 그린다: 모달(z-50)과 안내 패널(z-60)보다 위에 떠야 하고, 표시를 옮기는 것이 화면 변화로 잡히지 않아야 한다
 * (guideEngine.ts). 자리 잡기는 spotlightTracker.ts 가 한다.
 */
export default function DemoSpotlight({ action, dock, onDock, onHidden }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const caretRef = useRef<HTMLSpanElement>(null);
  const dockRef = useRef(dock);
  /** 화면 안으로 데려온 마지막 할 일 — 같은 할 일의 요소가 새로 그려져도 다시 끌어오지 않는다. */
  const revealedRef = useRef<string | null>(null);

  useEffect(() => {
    dockRef.current = dock;
  }, [dock]);

  useEffect(() => {
    const box = boxRef.current;
    const ring = ringRef.current;
    if (!action || !box || !ring) return;
    return trackTarget({
      target: action.target,
      box,
      ring,
      label: labelRef.current,
      caret: caretRef.current,
      own: action.own,
      shouldReveal: () => revealedRef.current !== action.id,
      onRevealed: () => {
        revealedRef.current = action.id;
      },
      getDock: () => dockRef.current,
      onDock,
      onShown: (shown) => onHidden(shown ? null : action.id),
    });
  }, [action, onDock, onHidden]);

  if (!action) return null;

  // key: 할 일이 바뀌면 새로 그려 나타나는 움직임이 다시 돈다.
  // 자리(transform·크기)와 놓는 기준(absolute/fixed)은 추적기가 직접 쓴다 — 그 전까지는 감춰 둔다(invisible).
  return createPortal(
    <div
      key={action.id}
      ref={boxRef}
      aria-hidden="true"
      data-demo-id="guide-mark"
      data-kind={action.kind}
      data-for={action.targetId}
      data-for-key={action.targetKey ?? undefined}
      data-example={action.example ?? undefined}
      className="demo-spot pointer-events-none invisible absolute left-0 top-0 z-[70] font-sans"
    >
      <div ref={ringRef} className="demo-spot-ring absolute inset-0 border-2 border-amber-300" />
      {action.bubble && (
        <div
          ref={labelRef}
          className="demo-spot-label absolute left-0 top-0 w-max max-w-[min(280px,calc(100vw-16px))] rounded-md bg-amber-300 px-2.5 py-1.5 text-xs font-bold leading-snug text-gray-900 shadow-lg shadow-black/40"
        >
          <span ref={caretRef} className="absolute h-2.5 w-2.5 rotate-45 bg-amber-300" />
          <span className="relative">{action.label}</span>
        </div>
      )}
    </div>,
    document.body,
  );
}
