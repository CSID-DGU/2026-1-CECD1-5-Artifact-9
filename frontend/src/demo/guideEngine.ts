import { useEffect, useState, useSyncExternalStore } from "react";
import { isDemoActive } from "./demoMode";
import { createGuideResolver, GUIDE_IDLE, type GuideAction, type GuideInput, type GuideState } from "./guideActions";

/**
 * 화면이 바뀔 때마다 '지금 할 일'(guideActions.ts)을 다시 고르는 작은 저장소.
 *
 * 화면이 바뀌는 것은 타이머로 묻지 않고 MutationObserver 로 듣는다 — 버튼이 잠기고 풀리는 것, 창이 뜨고 닫히는 것,
 * 목록에 줄이 생기는 것이 모두 DOM 변경이다. 입력 칸의 값은 DOM 변경이 아니라서 input 이벤트로 따로 듣는다.
 * 한 프레임에 여러 번 바뀌어도 다음 프레임에 한 번만 다시 고른다.
 *
 * 듣는 대상은 앱이 그려지는 #root 다. 화면 표시(DemoSpotlight)는 그 바깥(body)에 그려서, 표시를 옮기는 것이
 * 다시 '화면이 바뀜'으로 들리지 않게 한다.
 *
 * 안내 패널이 화면에 있을 때만 듣는다. 패널이 내려가거나 데모가 끝나면 옵저버와 리스너를 모두 푼다.
 */
function createGuideEngine() {
  const resolve = createGuideResolver();
  const listeners = new Set<() => void>();
  let input: GuideInput | null = null;
  let state: GuideState = GUIDE_IDLE;
  let observer: MutationObserver | null = null;
  let frame = 0;

  const publish = (next: GuideState) => {
    if (sameState(state, next)) return;
    state = next;
    listeners.forEach((listener) => listener());
  };

  const stop = () => {
    observer?.disconnect();
    observer = null;
    document.removeEventListener("input", schedule, true);
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };

  const tick = () => {
    frame = 0;
    if (!observer) return;
    // 로그아웃·실제 로그인으로 데모가 끝났으면 더 지켜보지 않는다(패널은 그대로 떠 있어도 아무것도 그리지 않는다).
    if (!input || !isDemoActive()) {
      stop();
      publish(GUIDE_IDLE);
      return;
    }
    publish(resolve(input));
  };

  function schedule() {
    if (observer && !frame) frame = requestAnimationFrame(tick);
  }

  const start = () => {
    observer = new MutationObserver(schedule);
    observer.observe(document.getElementById("root") ?? document.body, { subtree: true, childList: true, attributes: true });
    document.addEventListener("input", schedule, true);
  };

  /** 듣는 쪽(패널)과 상황(input)이 둘 다 있을 때만 켠다. */
  const sync = () => {
    const wanted = listeners.size > 0 && input !== null;
    if (wanted && !observer) start();
    if (!wanted && observer) stop();
    if (wanted) schedule();
    else publish(GUIDE_IDLE);
  };

  return {
    setInput(next: GuideInput | null) {
      if (sameInput(input, next)) return;
      input = next;
      sync();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      sync();
      return () => {
        listeners.delete(listener);
        sync();
      };
    },
    getState: () => state,
  };
}

function sameInput(a: GuideInput | null, b: GuideInput | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (Object.keys(a) as Array<keyof GuideInput>).every((key) => a[key] === b[key]);
}

function sameAction(a: GuideAction | null, b: GuideAction | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  // 문구·예시·종류는 id 에 들어 있거나 대상에 따라 정해진다 — 같은 할 일이 같은 요소를 가리키면 같은 것으로 본다.
  return a.id === b.id && a.target === b.target && a.kind === b.kind && a.example === b.example;
}

function sameState(a: GuideState, b: GuideState): boolean {
  return a.waiting === b.waiting && sameAction(a.action, b.action);
}

/**
 * 안내 패널이 쓰는 훅 — 지금 상황을 넘기면 지금 할 일을 돌려준다. null 을 넘기면(단계가 다 끝났거나 데모가 아니면) 쉬고 있는다.
 * 화면 변화에 맞춰 값이 바뀌면 패널이 다시 그려진다.
 */
export function useGuideState(input: GuideInput | null): GuideState {
  const [engine] = useState(createGuideEngine);
  useEffect(() => {
    engine.setInput(input);
  }, [engine, input]);
  return useSyncExternalStore(engine.subscribe, engine.getState);
}
