/**
 * 데모 체험 가이드의 화면 표시(DemoSpotlight)를 대상 요소에 붙여 두는 부분.
 *
 * 표시는 body 에 따로 그린 고정 위치 상자라서, 대상이 움직이면 자리를 다시 재서 옮겨야 한다.
 * 계속 재지는 않는다. 자리가 바뀔 수 있는 일이 생겼을 때만 깨어나고(스크롤·창 크기·DOM 변경·크기 변경·그림 로딩·전환 끝),
 * 깨어난 뒤에는 자리가 몇 프레임 연속으로 그대로일 때까지만 프레임마다 잰다 — 부드러운 스크롤이나 늦게 끝나는
 * 배치 변화를 놓치지 않으면서, 화면이 가만히 있을 때는 아무 일도 하지 않는다.
 */

type Box = { left: number; top: number; right: number; bottom: number };

/** 대상과 테두리 사이 간격. */
const RING_GAP = 4;
/** 테두리와 말풍선 사이 간격(꼬리 길이 포함). */
const LABEL_GAP = 11;
/** 말풍선이 화면 가장자리에서 띄우는 여백. */
const EDGE = 8;
/** 대상이 이만큼도 안 보이면(스크롤해 지나갔으면) 표시를 감춘다. */
const MIN_SHOWN = 12;
/** 안내 패널이 표시(테두리·말풍선)에서 띄워야 하는 거리. */
const KEEP_OUT = 8;
/** 자리가 이만큼 연속으로 그대로면 재기를 멈춘다. */
const SETTLE_FRAMES = 4;
/** 한 번 깨어나 잴 수 있는 프레임 수(약 4초). 끝없이 움직이는 화면에서 계속 돌지 않게 하는 상한이다. */
const MAX_FRAMES = 240;
/** 화면 안으로 데려올 때 대상 둘레에 남기는 여유. 창은 말풍선이 들어갈 만큼, 안쪽 스크롤 상자는 조금만 둔다. */
const REVEAL_PAD_WINDOW = 64;
const REVEAL_PAD_INNER = 16;

/**
 * 안내 패널이 설 수 있는 네 자리. 평소에는 왼쪽 아래(bl)에 있고, 표시한 곳을 가리게 되면 다른 자리로 비킨다.
 * 위쪽 자리는 상단 메뉴(40px) 아래에 둔다. className 과 margin·top 은 같은 값이어야 한다(bottom-3 = 12px, top-12 = 48px).
 */
export type GuideDock = "bl" | "tl" | "br" | "tr";
const DOCK_MARGIN = 12;
const DOCK_TOP = 48;
const DOCK_ORDER: GuideDock[] = ["bl", "tl", "br", "tr"];
export const DOCKS: Record<GuideDock, { className: string; top: boolean; left: boolean }> = {
  bl: { className: "bottom-3 left-3", top: false, left: true },
  tl: { className: "top-12 left-3", top: true, left: true },
  // 오른쪽에 설 때는 접힌 버튼도 오른쪽 끝에 붙인다.
  br: { className: "bottom-3 right-3 flex flex-col items-end", top: false, left: false },
  tr: { className: "top-12 right-3 flex flex-col items-end", top: true, left: false },
};

const intersect = (a: Box, b: Box): Box => ({
  left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom),
});
const inflate = (a: Box, by: number): Box => ({ left: a.left - by, top: a.top - by, right: a.right + by, bottom: a.bottom + by });
const union = (a: Box, b: Box): Box => ({
  left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom),
});
const overlapArea = (a: Box, b: Box): number => {
  const c = intersect(a, b);
  return Math.max(0, c.right - c.left) * Math.max(0, c.bottom - c.top);
};
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** 화면에서 실제로 보이는 영역(스크롤 막대 제외). 고정 위치 요소는 이 영역을 기준으로 놓인다. */
const viewport = (): Box => ({ left: 0, top: 0, right: document.documentElement.clientWidth, bottom: document.documentElement.clientHeight });

/** 요소의 테두리 안쪽 상자 — 넘치는 내용이 잘리는 범위다. */
function clientBox(el: HTMLElement): Box {
  const rect = el.getBoundingClientRect();
  const left = rect.left + el.clientLeft;
  const top = rect.top + el.clientTop;
  return { left, top, right: left + el.clientWidth, bottom: top + el.clientHeight };
}

/* ---------------------------------------------------------------- 안내 패널이 비켜 설 자리 */

function dockBox(dock: GuideDock, width: number, height: number): Box {
  const view = viewport();
  const left = DOCKS[dock].left ? DOCK_MARGIN : view.right - DOCK_MARGIN - width;
  const top = DOCKS[dock].top ? DOCK_TOP : view.bottom - DOCK_MARGIN - height;
  return { left, top, right: left + width, bottom: top + height };
}

/** 표시를 가리지 않는 자리를 고른다. 어디에 두어도 겹치면 가장 덜 겹치는 자리. */
function chooseDock(keep: Box, width: number, height: number): GuideDock {
  let best: GuideDock = "bl";
  let bestArea = Infinity;
  for (const dock of DOCK_ORDER) {
    const area = overlapArea(keep, dockBox(dock, width, height));
    if (area === 0) return dock;
    if (area < bestArea) {
      best = dock;
      bestArea = area;
    }
  }
  return best;
}

/* ---------------------------------------------------------------- 말풍선을 둘 쪽 */

type Side = "above" | "below" | "right" | "left";
const SIDES: Side[] = ["above", "below", "right", "left"];

/** 말풍선을 대상의 그쪽에 붙였을 때의 자리. 화면 안에 다 들어가지 않으면 null. */
function labelSpot(side: Side, ring: Box, width: number, height: number, view: Box): Box | null {
  if (side === "above" || side === "below") {
    const top = side === "above" ? ring.top - LABEL_GAP - height : ring.bottom + LABEL_GAP;
    if (top < EDGE || top + height > view.bottom - EDGE) return null;
    // 좌우는 화면 안으로 밀어 넣는다 — 꼬리만 대상 가운데를 가리킨다.
    const left = clamp((ring.left + ring.right) / 2 - width / 2, EDGE, Math.max(EDGE, view.right - EDGE - width));
    return { left, top, right: left + width, bottom: top + height };
  }
  const left = side === "right" ? ring.right + LABEL_GAP : ring.left - LABEL_GAP - width;
  if (left < EDGE || left + width > view.right - EDGE) return null;
  const top = clamp((ring.top + ring.bottom) / 2 - height / 2, EDGE, Math.max(EDGE, view.bottom - EDGE - height));
  return { left, top, right: left + width, bottom: top + height };
}

/** 누르거나 입력하는 것 — 가리면 그 기능이 있는 줄 모르게 된다. 안내 패널도 여기에 든다. */
const CONTROLS = 'button, a, input, select, textarea, label, [role="button"], [role="radio"], [data-demo-id="guide"]';
const PICTURES = "img, svg, canvas, video";

/** 그 요소를 가리는 것이 얼마나 나쁜지: 버튼·입력 칸 3, 그림 2, 글자 1, 빈 바탕 0. */
function coverCost(el: Element): number {
  if (el.closest(CONTROLS)) return 3;
  if (el.closest(PICTURES)) return 2;
  // 글자를 직접 담은 요소(문단·표 칸 등). 자식 요소만 담은 틀은 빈 바탕으로 본다.
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) return 1;
  }
  return 0;
}

/** 말풍선이 그 자리에서 가리게 되는 것의 무게 — 자리 안의 몇 군데를 찍어 더한다. 표시 자신은 클릭을 받지 않아 찍히지 않는다. */
function spotCost(spot: Box): number {
  let cost = 0;
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 5; col++) {
      const x = spot.left + 2 + ((spot.right - spot.left - 4) * col) / 4;
      const y = spot.top + 2 + ((spot.bottom - spot.top - 4) * row) / 2;
      const hit = document.elementFromPoint(x, y);
      if (hit) cost += coverCost(hit);
    }
  }
  return cost;
}

/**
 * 말풍선을 둘 쪽을 고른다 — 가장 덜 가리는 쪽. 대상 바로 위의 질문이나 옆 버튼을 덮지 않게 하려는 것이다.
 * 같은 값이면 지금 쪽을 그대로 두고(이리저리 튀지 않게), 그다음은 위 → 아래 → 오른쪽 → 왼쪽 순이다.
 */
function chooseSide(ring: Box, width: number, height: number, view: Box, current: Side | null): { side: Side; spot: Box } {
  const order = current ? [current, ...SIDES.filter((side) => side !== current)] : SIDES;
  let best: { side: Side; spot: Box } | null = null;
  let bestCost = Infinity;
  for (const side of order) {
    const spot = labelSpot(side, ring, width, height, view);
    if (!spot) continue;
    const cost = spotCost(spot);
    if (cost < bestCost) {
      best = { side, spot };
      bestCost = cost;
    }
    if (cost === 0) break;
  }
  if (best) return best;
  // 어느 쪽에도 다 들어가지 않는다(아주 작은 창) — 위에 두되 화면 안으로 민다.
  const left = clamp((ring.left + ring.right) / 2 - width / 2, EDGE, Math.max(EDGE, view.right - EDGE - width));
  const top = Math.max(EDGE, ring.top - LABEL_GAP - height);
  return { side: "above", spot: { left, top, right: left + width, bottom: top + height } };
}

/* ---------------------------------------------------------------- 화면 안으로 데려오기 */

const canScroll = (overflow: string) => overflow === "auto" || overflow === "scroll" || overflow === "overlay";

/**
 * 구간 [start, end]가 [boxStart, boxEnd] 안에 여유(pad)를 두고 다 들어오려면 얼마나 스크롤해야 하는지. 이미 들어와 있으면 0.
 * 필요한 만큼만 움직인다 — 늘 가운데로 끌어오면 보고 있던 곳이 크게 밀려난다.
 */
function scrollNeed(start: number, end: number, boxStart: number, boxEnd: number, pad: number): number {
  // 여유까지 넣으면 상자보다 크다 — 가운데에 맞춘다.
  if (end - start + pad * 2 > boxEnd - boxStart) return (start + end) / 2 - (boxStart + boxEnd) / 2;
  if (start < boxStart + pad) return start - boxStart - pad;
  if (end > boxEnd - pad) return end - boxEnd + pad;
  return 0;
}

/**
 * 대상을 화면 안으로 스크롤한다. 표시 대상이 바뀐 직후 한 번, 그리고 체험자가 패널의 '지금 할 일'을 눌렀을 때 부른다.
 *
 * element.scrollIntoView 를 쓰지 않는 이유: 그것은 overflow: hidden 인 조상까지 스크롤한다. 이 앱의 화면 틀이 그런
 * 상자라서, 한 번 밀리면 체험자가 손으로 되돌릴 방법이 없다. 여기서는 사람이 스크롤할 수 있는 상자(auto·scroll)와 창만 움직인다.
 */
export function revealTarget(target: HTMLElement): void {
  if (!target.isConnected) return;
  const behavior: ScrollBehavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  const rect = target.getBoundingClientRect();
  // 안쪽 상자부터 차례로 맞춘다. 안쪽을 스크롤하면 대상이 그만큼 움직이므로, 바깥을 맞출 때는 움직인 뒤의 자리를 쓴다.
  let top = rect.top;
  let bottom = rect.bottom;
  let left = rect.left;
  let right = rect.right;

  for (let node = target.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
    const style = getComputedStyle(node);
    const box = clientBox(node);
    if (canScroll(style.overflowY) && node.scrollHeight > node.clientHeight + 1) {
      const need = scrollNeed(top, bottom, box.top, box.bottom, REVEAL_PAD_INNER);
      const dy = clamp(need, -node.scrollTop, node.scrollHeight - node.clientHeight - node.scrollTop);
      if (Math.abs(dy) >= 1) {
        node.scrollBy({ top: dy, behavior });
        top -= dy;
        bottom -= dy;
      }
    }
    if (canScroll(style.overflowX) && node.scrollWidth > node.clientWidth + 1) {
      const need = scrollNeed(left, right, box.left, box.right, REVEAL_PAD_INNER);
      const dx = clamp(need, -node.scrollLeft, node.scrollWidth - node.clientWidth - node.scrollLeft);
      if (Math.abs(dx) >= 1) {
        node.scrollBy({ left: dx, behavior });
        left -= dx;
        right -= dx;
      }
    }
    // 창(모달)처럼 화면에 고정된 상자 안에 있으면 문서를 스크롤해도 움직이지 않는다.
    if (style.position === "fixed") return;
  }

  const view = viewport();
  const scroller = document.scrollingElement ?? document.documentElement;
  const dy = clamp(
    scrollNeed(top, bottom, view.top, view.bottom, REVEAL_PAD_WINDOW),
    -scroller.scrollTop, scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
  );
  const dx = clamp(
    scrollNeed(left, right, view.left, view.right, EDGE),
    -scroller.scrollLeft, scroller.scrollWidth - scroller.clientWidth - scroller.scrollLeft,
  );
  if (Math.abs(dy) >= 1 || Math.abs(dx) >= 1) window.scrollBy({ top: dy, left: dx, behavior });
}

/* ---------------------------------------------------------------- 대상 따라다니기 */

export type TrackerOptions = {
  target: HTMLElement;
  /** 테두리와 말풍선을 담는 고정 위치 상자. 테두리 자리와 크기를 이 상자에 준다. */
  box: HTMLElement;
  ring: HTMLElement;
  /** 말풍선과 그 꼬리. 말풍선을 달지 않는 대상이면 null. */
  label: HTMLElement | null;
  caret: HTMLElement | null;
  /** 안내 패널 자신의 버튼이면 패널을 비키지 않고 제자리(왼쪽 아래)로 돌려보낸다. */
  own: boolean;
  /** 이 대상을 화면 안으로 데려와야 하는지 — 같은 할 일로 이미 데려왔으면 false 를 돌려준다. */
  shouldReveal: () => boolean;
  onRevealed: () => void;
  getDock: () => GuideDock;
  onDock: (dock: GuideDock) => void;
  /** 표시가 화면에 보이는지 알린다(스크롤해 지나갔거나 다른 창에 가렸으면 false). */
  onShown: (shown: boolean) => void;
};

/** 표시를 대상에 붙여 둔다. 돌려주는 함수를 부르면 옵저버와 리스너를 모두 풀고 멈춘다. */
export function trackTarget(opts: TrackerOptions): () => void {
  const { target, box, ring, label, caret } = opts;
  const root = document.getElementById("root") ?? document.body;
  let frame = 0;
  let stable = 0;
  let budget = 0;
  let stopped = false;
  /** 대상을 자르는 조상 상자들, 대상의 모서리 둥글기, 대상이 화면에 고정된 상자 안에 있는지 — DOM 이 바뀌었을 때만 다시 읽는다. */
  let clips: HTMLElement[] = [];
  let radius = 0;
  let pinned = false;
  let structureStale = true;
  let lastRect = "";
  let lastStyle = "";
  let shown: boolean | null = null;
  /** 말풍선을 둔 쪽. 화면이 바뀌거나 스크롤이 멎으면 그쪽이 여전히 비어 있는지 다시 본다. */
  let side: Side | null = null;
  let sideStale = true;
  let movedSinceSide = false;
  /** 패널이 피해야 하는 영역(테두리 + 말풍선). 표시가 안 보이면 null. */
  let keep: Box | null = null;
  let needsReveal = false;
  let revealChecked = false;
  let homeChecked = false;

  const readStructure = () => {
    const own = getComputedStyle(target);
    clips = [];
    pinned = own.position === "fixed";
    for (let node = target.parentElement; !pinned && node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflowX !== "visible" || style.overflowY !== "visible") clips.push(node);
      // 화면에 고정된 상자(모달·안내 패널)는 그 바깥 조상에게 잘리지 않고, 문서를 스크롤해도 움직이지 않는다.
      if (style.position === "fixed") pinned = true;
    }
    radius = parseFloat(own.borderTopLeftRadius) || 0;
    // 문서와 함께 스크롤되는 대상이면 표시도 문서에 놓는다(absolute) — 창을 스크롤할 때 브라우저가 둘을 같이 움직여,
    // 스크립트로 뒤따라 옮기느라 한 박자 늦는 일이 없다. 화면에 고정된 상자 안의 대상은 표시도 화면에 고정한다(fixed).
    box.style.position = pinned ? "fixed" : "absolute";
  };

  /**
   * 그 요소가 대상을 눈에 보이게 덮는지 — 대상과 갈라지는 데까지 올라가며 바탕색·바탕 그림·그림 요소가 있는지 본다.
   * 투명한 상자가 겹친 것은 가린 것이 아니다(좁은 화면에서 옆 칸의 라벨 상자가 입력 칸 위로 겹치는 경우가 있다).
   */
  const paintsOver = (hit: Element): boolean => {
    for (let node: Element | null = hit; node && !node.contains(target); node = node.parentElement) {
      if (node.matches(PICTURES)) return true;
      const style = getComputedStyle(node);
      const color = style.backgroundColor;
      const clear = color === "transparent" || color === "rgba(0, 0, 0, 0)" || /\/\s*0\)$/.test(color);
      if (!clear || style.backgroundImage !== "none") return true;
    }
    return false;
  };

  /** 그 점에 대상이 그대로 드러나 있는지. 안내 패널이 덮은 것은 드러난 것으로 친다 — 패널이 비킬 것이다. */
  const exposedAt = (x: number, y: number): boolean => {
    const hit = document.elementFromPoint(x, y);
    if (!hit || target.contains(hit) || hit.contains(target) || hit.closest('[data-demo-id="guide"]') !== null) return true;
    return !paintsOver(hit);
  };

  /** 가장자리(edge)가 덮여 있으면 가운데(center) 쪽으로 드러나기 시작하는 곳을 찾는다. inset 은 가장자리 바로 안쪽을 찍기 위한 1px. */
  const exposedEdge = (edge: number, inset: number, center: number, probe: (at: number) => boolean): number => {
    if (probe(edge + inset)) return edge;
    let hidden = edge;
    let open = center;
    for (let i = 0; i < 6; i++) {
      const mid = (hidden + open) / 2;
      if (probe(mid)) open = mid;
      else hidden = mid;
    }
    return open;
  };

  /**
   * 보이는 부분에서 다른 것에 덮인 쪽을 잘라 낸다 — 목록의 고정 머리글 밑으로 들어간 줄처럼 일부만 덮인 경우다.
   * 가운데가 덮였으면(모달이 떠서 뒤 화면이 가려진 경우) null — 표시를 감춘다.
   */
  const uncovered = (part: Box): Box | null => {
    const cx = (part.left + part.right) / 2;
    const cy = (part.top + part.bottom) / 2;
    if (!exposedAt(cx, cy)) return null;
    return {
      left: exposedEdge(part.left, 1, cx, (x) => exposedAt(x, cy)),
      right: exposedEdge(part.right, -1, cx, (x) => exposedAt(x, cy)),
      top: exposedEdge(part.top, 1, cy, (y) => exposedAt(cx, y)),
      bottom: exposedEdge(part.bottom, -1, cy, (y) => exposedAt(cx, y)),
    };
  };

  const setShown = (next: boolean) => {
    if (shown === next) return;
    shown = next;
    box.style.visibility = next ? "visible" : "";
    box.dataset.shown = String(next);
    opts.onShown(next);
  };

  /** 안내 패널에서 실제로 보이는 부분(펼친 패널 또는 접힌 버튼)의 자리. 틀은 접혀 있어도 280px 이라 그대로 재면 빈 데까지 가린 것으로 친다. */
  const guideFace = (): DOMRect | null => {
    const guide = document.querySelector('[data-demo-id="guide"]');
    return guide ? (guide.firstElementChild ?? guide).getBoundingClientRect() : null;
  };

  /** 안내 패널이 표시를 가리면 비키게 한다. */
  const dodge = () => {
    const dock = opts.getDock();
    if (opts.own) {
      if (dock !== "bl") opts.onDock("bl");
      return;
    }
    const face = guideFace();
    if (!face || !keep || overlapArea(keep, face) === 0) return;
    const next = chooseDock(keep, face.width, face.height);
    if (next !== dock) opts.onDock(next);
  };

  /** 표시가 자리를 잡은 뒤 한 번 — 제자리(왼쪽 아래)가 비어 있으면 패널을 돌려보낸다. 스크롤하는 동안 오락가락하지 않게 한 번만 본다. */
  const returnHome = () => {
    const face = guideFace();
    if (opts.own || opts.getDock() === "bl" || !keep || !face) return;
    if (overlapArea(keep, dockBox("bl", face.width, face.height)) === 0) opts.onDock("bl");
  };

  /** 말풍선을 놓고 그 자리를 돌려준다. */
  const placeLabel = (el: HTMLElement, ringBox: Box, originX: number, originY: number): Box => {
    const view = viewport();
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    // 스크롤만 하는 동안에는 쪽을 바꾸지 않는다(이리저리 튀지 않게). 그쪽에 더 들어가지 않을 때만 다시 고른다.
    let spot = side ? labelSpot(side, ringBox, width, height, view) : null;
    if (!spot || sideStale) {
      const chosen = chooseSide(ringBox, width, height, view, spot ? side : null);
      side = chosen.side;
      spot = chosen.spot;
      sideStale = false;
      movedSinceSide = false;
    }
    const where: Side = side ?? "above";
    const x = Math.round(spot.left);
    const y = Math.round(spot.top);
    // 꼬리는 대상 가운데를 가리키되 말풍선 모서리를 벗어나지 않는다.
    const tailX = Math.round(clamp((ringBox.left + ringBox.right) / 2 - x, 14, Math.max(14, width - 14)));
    const tailY = Math.round(clamp((ringBox.top + ringBox.bottom) / 2 - y, 10, Math.max(10, height - 10)));
    const at = `${where},${x - originX},${y - originY},${tailX},${tailY}`;
    if (at !== el.dataset.at) {
      el.dataset.at = at;
      el.style.transform = `translate(${x - originX}px, ${y - originY}px)`;
      if (caret) {
        // 꼬리는 말풍선에서 대상 쪽 변에 붙는다.
        const along = where === "above" || where === "below";
        caret.style.left = along ? `${tailX - 5}px` : where === "right" ? "-5px" : "calc(100% - 5px)";
        caret.style.top = along ? (where === "above" ? "calc(100% - 5px)" : "-5px") : `${tailY - 5}px`;
      }
    }
    return { left: x, top: y, right: x + width, bottom: y + height };
  };

  /** 자리를 재서 표시를 옮긴다. 지난번과 달라졌으면 true. */
  const place = (): boolean => {
    if (structureStale) {
      readStructure();
      structureStale = false;
    }
    const rect = target.isConnected ? target.getBoundingClientRect() : null;
    const rectKey = rect ? `${rect.left},${rect.top},${rect.width},${rect.height}` : "";
    const moved = rectKey !== lastRect;
    lastRect = rectKey;
    if (moved) movedSinceSide = true;

    // 보이는 범위: 화면과, 대상을 자르는 조상 상자(스크롤 영역)들의 겹친 부분.
    let bounds = viewport();
    for (const clip of clips) bounds = intersect(bounds, clientBox(clip));
    let ringBox: Box | null = null;
    needsReveal = false;
    if (rect && rect.width >= 1 && rect.height >= 1) {
      const part = intersect(rect, bounds);
      // 스크롤 영역이나 화면 밖으로 넘어간 부분이 있으면 데려올 일이 있다(다른 것에 덮인 것은 스크롤로 풀리지 않는다).
      needsReveal = part.right - part.left < rect.width - 1 || part.bottom - part.top < rect.height - 1;
      const open = part.right > part.left && part.bottom > part.top ? uncovered(part) : null;
      if (open && open.right - open.left >= Math.min(MIN_SHOWN, rect.width) && open.bottom - open.top >= Math.min(MIN_SHOWN, rect.height)) {
        // 테두리는 대상보다 조금 크게 두르되 보이는 범위 밖으로는 나가지 않는다(스크롤 영역 밖 다른 내용 위에 그려지지 않게).
        // 다른 것에 덮인 쪽은 드러난 데까지만 두른다.
        const loose = intersect(inflate(rect, RING_GAP), bounds);
        ringBox = {
          left: open.left > part.left ? open.left : loose.left,
          top: open.top > part.top ? open.top : loose.top,
          right: open.right < part.right ? open.right : loose.right,
          bottom: open.bottom < part.bottom ? open.bottom : loose.bottom,
        };
      }
    }

    if (!ringBox) {
      keep = null;
      setShown(false);
      // 감춘 상자를 문서 맨 앞으로 접어 둔다 — 감춰도 자리는 차지해서, 문서가 짧아진 뒤 옛 자리에 남으면 스크롤 길이를 늘린다.
      if (lastStyle !== "") {
        lastStyle = "";
        box.style.transform = "";
        box.style.width = "0px";
        box.style.height = "0px";
        if (label) {
          label.style.transform = "";
          delete label.dataset.at;
        }
      }
      return moved;
    }

    // 화면 기준 자리(x, y). 문서에 놓는 표시는 여기에 스크롤한 만큼을 더해 문서 기준 자리로 쓴다.
    const x = Math.round(ringBox.left);
    const y = Math.round(ringBox.top);
    const width = Math.round(ringBox.right - ringBox.left);
    const height = Math.round(ringBox.bottom - ringBox.top);
    keep = inflate(label ? union(ringBox, placeLabel(label, ringBox, x, y)) : ringBox, KEEP_OUT);

    const pageX = pinned ? x : Math.round(ringBox.left + window.scrollX);
    const pageY = pinned ? y : Math.round(ringBox.top + window.scrollY);
    const style = `${pageX},${pageY},${width},${height},${radius}`;
    if (style !== lastStyle) {
      lastStyle = style;
      box.style.transform = `translate(${pageX}px, ${pageY}px)`;
      box.style.width = `${width}px`;
      box.style.height = `${height}px`;
      ring.style.borderRadius = `${Math.min(radius + RING_GAP, height / 2)}px`;
    }
    setShown(true);
    dodge();
    return moved;
  };

  const step = () => {
    frame = 0;
    if (stopped) return;
    stable = place() ? 0 : stable + 1;
    budget -= 1;
    // 자리가 잡히면(두 프레임 그대로) 화면 밖에 있는 대상을 한 번만 데려온다. 그 뒤로는 체험자가 스크롤해도 다시 끌어오지 않는다.
    if (stable >= 2 && !revealChecked) {
      revealChecked = true;
      if (opts.shouldReveal()) {
        opts.onRevealed();
        if (needsReveal) revealTarget(target);
      }
    }
    if (stable >= SETTLE_FRAMES) {
      // 움직임이 멎었다 — 옮겨 온 자리에서 말풍선 쪽이 여전히 비어 있는지, 패널이 제자리로 돌아가도 되는지 본다.
      if (label && movedSinceSide) {
        sideStale = true;
        place();
      }
      if (!homeChecked && keep) {
        homeChecked = true;
        returnHome();
      }
      return;
    }
    if (budget > 0) frame = requestAnimationFrame(step);
  };

  const wake = () => {
    stable = 0;
    budget = MAX_FRAMES;
    if (!frame && !stopped) frame = requestAnimationFrame(step);
  };
  const wakeStructure = () => {
    structureStale = true;
    sideStale = true;
    wake();
  };

  // 자리가 바뀔 수 있는 일들. 스크롤·그림 로딩은 위로 전파되지 않아 캡처 단계에서 듣는다.
  const mutations = new MutationObserver(wakeStructure);
  mutations.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
  const sizes = new ResizeObserver(wake);
  sizes.observe(target);
  sizes.observe(document.documentElement);
  if (label) sizes.observe(label);
  window.addEventListener("scroll", wake, { capture: true, passive: true });
  window.addEventListener("resize", wake);
  document.addEventListener("load", wake, true);
  document.addEventListener("transitionend", wake, true);
  document.addEventListener("animationend", wake, true);
  document.fonts.addEventListener("loadingdone", wake);
  wake();

  return () => {
    stopped = true;
    if (frame) cancelAnimationFrame(frame);
    mutations.disconnect();
    sizes.disconnect();
    window.removeEventListener("scroll", wake, { capture: true });
    window.removeEventListener("resize", wake);
    document.removeEventListener("load", wake, true);
    document.removeEventListener("transitionend", wake, true);
    document.removeEventListener("animationend", wake, true);
    document.fonts.removeEventListener("loadingdone", wake);
  };
}
