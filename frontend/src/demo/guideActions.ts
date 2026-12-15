import type { VisitStatus } from "../api/visits";

/**
 * 데모 체험 가이드가 '지금 누르거나 입력할 곳' 하나를 고르는 규칙.
 *
 * 안내의 일곱 단계(DemoGuide.tsx)는 한 단계 안에서도 여러 번 눌러야 끝난다(창 열기 → 입력 → 검색 → 고르기 …).
 * 여기서는 단계마다 화면의 지금 상태를 읽어 다음 한 가지를 고른다. 어디까지 했는지 따로 기억하지 않고 매번 화면에서
 * 다시 읽는다 — 체험자가 순서를 건너뛰거나, 다른 것을 먼저 누르거나, 새로 고쳐도 그 자리에서 이어지게 하려는 것이다.
 *
 * 화면 요소는 속성으로 찾는다: data-demo-id(무엇) · data-demo-key(목록의 어느 것) · data-demo-busy(요청 처리 중).
 * 버튼 글자나 CSS 클래스로 찾지 않는다 — 문구·모양을 고쳐도 안내가 끊기지 않는다.
 * 이 속성들은 운영 화면에도 그대로 남지만 읽는 쪽이 이 파일뿐이라 아무 동작도 하지 않는다.
 *
 * 단계가 무엇이고 언제 끝나는지는 DemoGuide.tsx 가 정한다. 여기서는 그 안의 순서만 다룬다.
 */

export type GuideStepKey = "reception" | "kiosk" | "clinic" | "prescribe" | "lookup" | "certificate" | "waiting";

/** 화면에 표시할 '지금 할 일' 하나. */
export type GuideAction = {
  /** 같은 할 일인지 가리는 이름 — 단계·대상·문구가 같으면 같다. 화면이 대상 요소를 새로 그려도 바뀌지 않는다. */
  id: string;
  target: HTMLElement;
  /** 대상의 data-demo-id / data-demo-key. */
  targetId: string;
  targetKey: string | null;
  kind: "click" | "type";
  /** 화면의 말풍선과 안내 패널이 똑같이 쓰는 한 줄. */
  label: string;
  /** 입력하면 되는 값(예시). 문구에도 같은 값이 적혀 있다. */
  example: string | null;
  /** 안내 패널 자신의 버튼인지. 패널은 자기 버튼을 가리지 않으니 비키지 않는다. */
  own: boolean;
  /** 대상 옆에 말풍선을 다는지. 패널의 이동 버튼은 같은 문구가 바로 위에 있어 달지 않는다. */
  bubble: boolean;
};

export type GuideState = {
  action: GuideAction | null;
  /** 누를 곳은 정해졌는데 화면이 요청을 처리하는 중이라 아직 누를 수 없는 상태. */
  waiting: boolean;
};

/** 안내 패널이 넘기는 지금 상황. */
export type GuideInput = {
  step: GuideStepKey;
  /** 지금 단계를 진행하는 화면에 와 있는지. 아니면 패널의 이동 버튼을 누를 차례다. */
  onPage: boolean;
  /** 패널의 이동 버튼 문구. 이동 버튼이 없는 상황이면 null. */
  navLabel: string | null;
  /** 패널이 펼쳐져 있는지(접혀 있으면 이동 버튼이 안 보인다). */
  open: boolean;
  /** 체험자가 접수한 내원과 그 환자. */
  visitId: number | null;
  visitStatus: VisitStatus | null;
  patientId: number | null;
  patientName: string | null;
};

type Draft = { el: HTMLElement; kind: GuideAction["kind"]; label: string; example?: string };
/** "wait" 는 누를 곳은 있는데 잠겨 있다는 뜻, null 은 지금 표시할 곳이 없다는 뜻. */
type Outcome = Draft | "wait" | null;

export const GUIDE_IDLE: GuideState = { action: null, waiting: false };
const GUIDE_WAITING: GuideState = { action: null, waiting: true };

function find<T extends HTMLElement = HTMLElement>(id: string, key?: string | number): T | null {
  return document.querySelector<T>(key === undefined ? `[data-demo-id="${id}"]` : `[data-demo-id="${id}"][data-demo-key="${key}"]`);
}

/** 지금 누르거나 입력할 수 있는지 — 요청을 보내는 동안에는 화면이 버튼을 잠근다. */
const usable = (el: HTMLElement | null): el is HTMLElement => el !== null && !el.matches(":disabled");

/** 목적격 조사 — 받침이 있으면 '을', 없으면 '를'. 한글로 끝나지 않으면 '를'로 둔다. */
function objectParticle(word: string): string {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  return code >= 0 && code <= 11171 && code % 28 !== 0 ? "을" : "를";
}

/** 이름이 적힌 버튼 누르기. 잠겨 있으면 기다린다. */
function press(el: HTMLElement | null, name: string): Outcome {
  if (!el) return null;
  return usable(el) ? { el, kind: "click", label: `'${name}'${objectParticle(name)} 눌러 주세요` } : "wait";
}

/** 목록에서 하나 고르기처럼 버튼 이름으로 부르기 어려운 것 누르기. */
function choose(el: HTMLElement | null, label: string): Outcome {
  if (!el) return null;
  return usable(el) ? { el, kind: "click", label } : "wait";
}

/** 입력 칸 채우기. example 은 넣으면 되는 값이다 — 문구에도 같은 값을 적는다. */
function fill(el: HTMLElement | null, label: string, example?: string): Outcome {
  if (!el) return null;
  return usable(el) ? { el, kind: "type", label, example } : "wait";
}

/** 검색 창 종류별 문구. 예시는 안내 문장(DemoGuide 의 hint)과 같은 것 — 데모 자료에서 결과가 나오는 검색어다. */
const SEARCH_TEXT = {
  kcd: { input: "상병명을 입력해 주세요 (예: 여드름)", again: "다른 상병명을 입력해 주세요 (예: 여드름)", pick: "상병을 하나 골라 주세요", example: "여드름" },
  drug: { input: "약품명을 입력해 주세요 (예: 아다팔렌)", again: "다른 약품명을 입력해 주세요 (예: 아다팔렌)", pick: "약품을 하나 골라 주세요", example: "아다팔렌" },
};

/** 접수 화면 — 이름을 넣고 접수한다. */
function receptionPage(): Outcome {
  const name = find<HTMLInputElement>("reception-name");
  if (!name) return null;
  // 기존 환자를 검색해 고르면 성명 칸이 채워진 채 잠긴다 — 그때는 바로 접수 버튼으로 간다.
  if (!name.value.trim()) return fill(name, "성명 칸에 이름을 입력해 주세요");
  const submit = find("reception-submit");
  return press(submit, submit?.dataset.demoKey === "existing" ? "기존 환자 접수" : "신규 환자 접수");
}

/** 키오스크 — 본인 확인 → 사진 고르기 → 분석하기. 촬영 대상은 기본값(얼굴 피부)으로 두어도 된다. */
function kioskPage(): Outcome {
  const confirm = find("kiosk-confirm");
  if (confirm) return press(confirm, "예, 시작하기");
  const preset = find("picker-preset");
  if (preset) return choose(preset, "사진을 하나 골라 주세요");
  // 사진을 고른 뒤에는 '분석하기'만 본다. 사진을 확인하는 잠깐 동안 버튼이 잠기는데, 그때 '파일 선택'으로 되돌아가지 않게 한다.
  if (find("kiosk-file-picked")) return press(find("kiosk-analyze"), "분석하기");
  return press(find("kiosk-pick-file"), "파일 선택");
}

/** 증명서 화면 — 환자 → 내원 → 진단서 → AI 초안 → 발급. */
function certificatePage(input: GuideInput): Outcome {
  const page = find("certificate");
  if (!page || input.visitId === null || input.patientId === null) return null;
  if (page.hasAttribute("data-demo-busy")) return "wait";
  const name = input.patientName ?? "";

  // 체험자가 진료한 내원을 아직 고르지 않았다 — 보이는 데까지 왔으면 그것을 누르고, 아니면 이름으로 찾는다.
  if (page.dataset.demoKey !== String(input.visitId)) {
    const visit = find("cert-visit", input.visitId);
    if (visit) return choose(visit, "방금 진료한 내원을 눌러 주세요");
    const patient = find("cert-patient", input.patientId);
    if (patient) return choose(patient, `${name} 님을 눌러 주세요`);
    const box = find<HTMLInputElement>("cert-search-input");
    if (!box) return null;
    // 다른 이름을 넣고 찾았으면 목록에 그 환자가 없다 — 이름이 맞을 때만 검색 버튼으로 넘어간다.
    if (box.value.trim() !== name) return fill(box, `환자 이름 '${name}'${objectParticle(name)} 입력해 주세요`, name);
    return press(find("cert-search-submit"), "검색");
  }

  const issue = find("cert-issue");
  if (!issue) return press(find("cert-type", "DIAGNOSIS"), "진단서");
  // 서술 항목이 있는 서류는 AI 초안을 먼저 받아 본다. 초안을 받았으면 안내문(cert-draft-note)이 떠 있다.
  const draft = find("cert-draft");
  if (draft && !find("cert-draft-note")) return press(draft, "AI 초안");
  return press(issue, "발급");
}

/** 안내 패널 자신 — 다른 화면에 있을 때는 패널의 이동 버튼이, 패널이 접혀 있으면 패널을 펼치는 것이 다음 할 일이다. */
function guidePanel(input: GuideInput): Outcome {
  if (!input.navLabel) return null;
  if (!input.open) return choose(find("guide-pill"), "'데모 가이드'를 눌러 펼쳐 주세요");
  return press(find("guide-action"), input.navLabel);
}

/**
 * 화면을 읽어 지금 할 일을 고르는 함수를 만든다.
 * 기억하는 것은 하나뿐이다: 검색 결과가 없었던 검색어(같은 검색어로 '검색'을 다시 누르게 하지 않으려고).
 */
export function createGuideResolver(): (input: GuideInput) => GuideState {
  let emptyQuery: string | null = null;

  /** 상병·약품 검색 창 — 검색어 입력 → 검색 → 결과에서 고르기. */
  function searchModal(modal: HTMLElement): Outcome {
    const text = modal.dataset.demoKey === "drug" ? SEARCH_TEXT.drug : SEARCH_TEXT.kcd;
    const row = find("search-row");
    if (row) return choose(row, text.pick);
    const box = find<HTMLInputElement>("search-input");
    if (!box) return null;
    const query = box.value.trim();
    // '검색 결과가 없습니다'가 뜬 순간의 검색어를 적어 둔다. 그 검색어 그대로면 다른 검색어를 넣게 하고, 고쳤으면 검색 버튼으로 간다.
    if (!find("search-empty")) emptyQuery = null;
    else if (emptyQuery === null) emptyQuery = query;
    if (!query) return fill(box, text.input, text.example);
    if (query === emptyQuery) return fill(box, text.again, text.example);
    return press(find("search-submit"), "검색");
  }

  /**
   * 진료 화면 — '진료 · AI 분석' 단계(사진 올려 분석)와 '진단 · 처방 · 진료 완료' 단계(상병 → 약품 → 용법 → AI 코멘트 → 저장 → 완료).
   * 두 단계가 한 화면에서 이어져 한 함수로 둔다.
   */
  function clinicPage(input: GuideInput): Outcome {
    const page = find("clinic");
    if (!page || input.visitId === null) return null;

    // 사진 선택 창·검색 창이 떠 있으면 그 안에서 이어 간다(뒤 화면은 가려져 있다).
    const preset = find("picker-preset");
    if (preset) return choose(preset, "사진을 하나 골라 주세요");
    const modal = find("search-modal");
    if (modal) return searchModal(modal);
    if (page.hasAttribute("data-demo-busy")) return "wait";

    // 체험자가 접수한 내원을 아직 열지 않았다 — 진료 현황에서 그 줄을 누른다.
    if (page.dataset.demoKey !== String(input.visitId)) {
      const row = find("clinic-visit-row", input.visitId);
      if (row) return choose(row, `진료 현황에서 ${input.patientName ?? "방금 접수한 환자"} 님을 눌러 주세요`);
      // 그 줄이 다른 탭에 있다 — 처방을 저장한 내원은 '진료완료' 탭으로 넘어간다.
      const tab = input.visitStatus === "PRESCRIBED" || input.visitStatus === "COMPLETED" ? "done" : "waiting";
      // 탭은 맞는데 줄이 없으면 목록을 읽는 중이거나 삭제할 줄을 고르는 중이다 — 표시하지 않는다.
      if (find("clinic-tabs")?.dataset.demoKey === tab) return null;
      return press(find("clinic-tab", tab), tab === "done" ? "진료완료" : "진료대기");
    }

    const start = find("clinic-start");
    if (start) return press(start, "진료 시작");

    if (input.step === "clinic") {
      if (find("clinic-file-picked")) return press(find("clinic-upload"), "업로드");
      const analyze = find("clinic-analyze");
      if (usable(analyze)) return press(analyze, "AI 분석");
      const file = find("clinic-pick-file");
      if (usable(file)) return press(file, "파일 선택");
      // 사진을 올릴 수 없는 상태다(분석 없이 처방부터 저장한 경우) — 아래 처방 순서로 이어 간다.
    }

    const complete = find("clinic-complete");
    if (complete) return press(complete, "진료 완료");
    const save = find("clinic-save");
    if (!save) return null;
    if (!find("clinic-kcd-row")) return press(find("clinic-kcd-open"), "상병코드 검색");
    // 용법 칸은 약품을 골라야 생긴다.
    const dosage = find<HTMLInputElement>("clinic-drug-dosage");
    if (!dosage) return press(find("clinic-drug-open"), "약품 검색");
    if (!dosage.value.trim()) return fill(dosage, "용법을 입력해 주세요 (예: 1일 2회 도포)", "1일 2회 도포");
    if (!find("clinic-comment-box")) return press(find("clinic-comment"), "AI 처방 코멘트 생성");
    return press(save, "처방 저장");
  }

  function pick(input: GuideInput): Outcome {
    if (!input.onPage) return guidePanel(input);
    switch (input.step) {
      case "reception": return receptionPage();
      case "kiosk": return kioskPage();
      case "clinic":
      case "prescribe": return clinicPage(input);
      case "certificate": return certificatePage(input);
      // 조회 화면과 대기실 현황판은 열어 보는 것으로 단계가 끝난다 — 화면 안에서 따로 표시할 곳이 없다.
      default: return null;
    }
  }

  return (input) => {
    const outcome = pick(input);
    if (outcome === "wait") return GUIDE_WAITING;
    if (!outcome) return GUIDE_IDLE;
    const { el, kind, label, example } = outcome;
    const targetId = el.dataset.demoId ?? "";
    const targetKey = el.dataset.demoKey ?? null;
    return {
      waiting: false,
      action: {
        id: [input.step, targetId, targetKey ?? "", label].join("|"),
        target: el, targetId, targetKey, kind, label,
        example: example ?? null,
        own: el.closest('[data-demo-id="guide"]') !== null,
        bubble: targetId !== "guide-action",
      },
    };
  };
}
