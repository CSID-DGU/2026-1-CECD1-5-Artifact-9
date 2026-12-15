import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ANALYSIS_TYPE_LABELS, getLatestAnalysis, requestAnalysis, type AnalysisResponse, type AnalysisType } from "../api/analysis";
import { getErrorMessage } from "../api/errors";
import { getPreliminaryAnalysis, type PreliminaryAnalysis } from "../api/kiosk";
import { listVisitImages, uploadVisitImage, type VisitImage } from "../api/images";
import { getPatient, type Patient } from "../api/patients";
import { printVisitSummary } from "../api/print";
import { getAiPrescriptionComment, getPrescription, savePrescription, type PrescriptionResponse } from "../api/prescription";
import { AuthedImage } from "../components/AuthedImage";
import { FramedImage } from "../components/FramedImage";
import { useAuth } from "../auth/AuthContext";
import { hasAtLeast } from "../auth/roles";
import { searchDrugs, searchKcdDiseases } from "../api/reference";
import { cancelVisit, completeVisit, getVisit, listVisits, startVisit, type Visit, type VisitStatus } from "../api/visits";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { ClinicPatientLookupPanel } from "../components/ClinicPatientLookupPanel";
import { AuthedHeatmapWithBoxes, CropBoxes, CropGallery, HeatmapLegend } from "../components/HeatmapCrops";
import { LowConfidenceBanner } from "../components/LowConfidenceBanner";
import { SearchModal, type SearchItem } from "../components/SearchModal";
import { Table } from "../components/Table";
import { formatConfidence } from "../utils/confidence";
import { isDemoActive } from "../demo/demoMode";

// 데모(로그인 없이 체험)에서만 쓰는 사진 선택 창 — 업로드 대신 미리 골라 둔 사진을 고른다.
const DemoImagePicker = lazy(() => import("../demo/DemoImagePicker"));

// 모델 병명 코드 → KCD 선입력 코드. 상병명 검색이 빗나갔을 때의 예비 경로다(handleToggleAnalysisCandidate).
// 여기 없는 코드는 fallbackCode 가 undefined 로 떨어져 "직접 추가해 달라"는 안내로 끝나므로, 빠진 코드가 있어도 깨지지 않는다.
const DISEASE_TO_KCD_CODE: Record<string, string> = {
  // skin_lesion — HAM10000 7종 + SCIN 염증성 1종
  nv:    'D22',
  mel:   'C43',
  bkl:   'L82',
  bcc:   'C44',
  akiec: 'L570',
  df:    'D23',
  vasc:  'D18',
  inflammatory: 'L309',
  // facial — AI허브 71863 (docs/aihub-datasets-plan.md §3-1 표의 KCD 열).
  // normal(정상 피부)은 대응하는 KCD 가 없어 일부러 뺀다 — 정상을 상병코드로 선입력하면 안 된다.
  acne:      'L70',
  atopic:    'L20',
  psoriasis: 'L40',
  rosacea:   'L71',
  seb_derm:  'L21',
};

const STATUS_LABELS: Record<VisitStatus, string> = {
  RECEIVED: "접수",
  IN_PROGRESS: "진료중",
  ANALYZING: "분석중",
  ANALYZED: "분석완료",
  DIAGNOSED: "진단완료",
  PRESCRIBED: "처방완료",
  COMPLETED: "진료완료",
  CANCELLED: "취소",
};

const STATUS_COLORS: Record<VisitStatus, string> = {
  RECEIVED: "bg-orange-500/20 text-orange-300",
  IN_PROGRESS: "bg-blue-500/20 text-blue-300",
  ANALYZING: "bg-yellow-500/20 text-yellow-300",
  ANALYZED: "bg-purple-500/20 text-purple-300",
  DIAGNOSED: "bg-indigo-500/20 text-indigo-300",
  PRESCRIBED: "bg-green-500/20 text-green-300",
  COMPLETED: "bg-gray-500/20 text-gray-400",
  CANCELLED: "bg-red-500/20 text-red-300",
};

// AI 분석 이미지 표시 크기
const MAIN_FRAME_W = 300;
const MAIN_FRAME_H = 400;
const THUMB_SIZE = 150;
const THUMBS_PER_PAGE = 4;

// 대기 탭: 처방 전 / 완료 탭: 처방완료(PRESCRIBED) 이후
/** 진료 전 접수를 열어 둔 동안 키오스크 예비분석을 다시 받는 간격. */
const PRELIMINARY_POLL_MS = 10_000;

const WAITING_STATUSES: VisitStatus[] = ["RECEIVED", "IN_PROGRESS", "ANALYZING", "ANALYZED", "DIAGNOSED"];
const COMPLETED_STATUSES: VisitStatus[] = ["PRESCRIBED", "COMPLETED"];

function formatDateTime(value?: string) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function formatGender(gender?: Patient["gender"] | null) {
  if (gender === "M" || gender === "MALE") return "남";
  if (gender === "F" || gender === "FEMALE") return "여";
  if (gender === "OTHER") return "기타";
  return "-";
}

function calculateAge(birthDate?: string | null) {
  if (!birthDate) return "-";
  const birth = new Date(birthDate);
  if (Number.isNaN(birth.getTime())) return "-";
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const passed = today.getMonth() > birth.getMonth() ||
    (today.getMonth() === birth.getMonth() && today.getDate() >= birth.getDate());
  if (!passed) age -= 1;
  return `${age}세`;
}

export default function Clinic() {
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState<"대기" | "완료">("대기");
  // 진료 현황 [삭제] — 진료대기 목록에서 골라 접수를 취소한다. 진료를 시작한 접수도 처방 저장 전이면 된다(서버 규칙: Visit.cancel).
  const [isDeleteMode, setIsDeleteMode] = useState(false);
  const [demoPickerOpen, setDemoPickerOpen] = useState(false);
  const [deleteIds, setDeleteIds] = useState<Set<number>>(new Set());
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);
  const [waitingVisits, setWaiting] = useState<Visit[]>([]);
  const [completedVisits, setCompleted] = useState<Visit[]>([]);
  const [patientNameMap, setNameMap] = useState<Map<number, string>>(new Map());
  const [selectedVisit, setSelectedVisit] = useState<Visit | null>(null);
  const [selectedPatient, setSelectedPatient] = useState<Patient | null>(null);
  const [images, setImages] = useState<VisitImage[]>([]);
  const [selectedImageIds, setSelectedImageIds] = useState<number[]>([]);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisResponse | null>(null);
  // 어느 모델로 분석할지. 진료를 바꿔도 마지막 선택을 유지하되, 불러온 최근 분석에 analysisType 이 있으면 그쪽으로 맞춘다(loadVisitDetail).
  const [analysisType, setAnalysisType] = useState<AnalysisType>("skin_lesion");
  const [preliminaryAnalysis, setPreliminaryAnalysis] = useState<PreliminaryAnalysis | null>(null);
  const [prescription, setPrescription] = useState<PrescriptionResponse | null>(null);

  // 분석 결과 상세 토글
  const [expandedReason, setExpandedReason] = useState<number | null>(null);
  // 이미지 뷰 모드: none → original → heatmap → original ...
  const [imageViewMode, setImageViewMode] = useState<"none" | "original" | "heatmap">("none");
    // 대표 이미지 옆 썸네일 그리드의 현재 페이지(0부터)
  const [thumbPage, setThumbPage] = useState(0);
  // 확대 히트맵 칸에 올린 번호 — 전체 이미지의 같은 번호 상자를 노랗게 표시한다.
  const [activeCropRank, setActiveCropRank] = useState<number | null>(null);
  // 다 받아진 이미지의 주소. 상자는 이미지 크기에 대한 비율이라, 이미지가 뜨기 전(높이 0)에 그리면
  // 상자가 납작하게 아래 범례 위로 겹친다. 받아진 주소가 지금 주소와 같을 때만 상자를 그린다.
  const [loadedImageUrl, setLoadedImageUrl] = useState<string | null>(null);
  // 같은 역할이지만 대기 중 예비분석 카드 몫이다. 두 카드의 번호는 서로 다른 분석의 것이라 섞지 않는다.
  // 그 카드의 "받아짐" 표시는 AuthedHeatmapWithBoxes 가 들고 있다.
  const [activePrelimCropRank, setActivePrelimCropRank] = useState<number | null>(null);

  // 처방 폼
  type AnalysisCandidate = AnalysisResponse["top5"][number];
  type SelectedKcd = { id: number; code: string; nameKr: string; isPrimary: boolean; sourceDiseaseCode?: string };
  const [selectedKcds, setSelectedKcds] = useState<SelectedKcd[]>([]);
  const [selectedDrug, setSelectedDrug] = useState<SearchItem | null>(null);
  const [drugDosage, setDrugDosage] = useState("");
  const [drugDays, setDrugDays] = useState("");
  const [doctorNotes, setDoctorNotes] = useState("");
  const [selectedAnalysisCandidateCodes, setSelectedAnalysisCandidateCodes] = useState<string[]>([]);
  const [resolvingCandidateCode, setResolvingCandidateCode] = useState<string | null>(null);

  // 모달
  const [isKcdModalOpen, setKcdModalOpen] = useState(false);
  const [isDrugModalOpen, setDrugModalOpen] = useState(false);

  // AI 처방 코멘트 (line1·line2 + 메타)
  const [aiComment, setAiComment] = useState<{
    line1: string;
    line2: string;
    model: string;
    generatedAt: string; // ISO 8601 — 프론트 수신 시점
    edited: boolean;     // 의사가 저장 전 수정했으면 true
  } | null>(null);
  const [isCommentLoading, setIsCommentLoading] = useState(false);
  // 코멘트를 못 받았을 때의 사유. 코멘트 칸과 따로 둔다 — 사유가 코멘트로 저장되면 처방 기록이 오염된다.
  const [aiCommentError, setAiCommentError] = useState<string | null>(null);
  // 코멘트 요청 번호. 대체 경로까지 돌면 응답이 수십 초 늦게 올 수 있다. 그사이 다른 진료로 옮겼거나
  // 다시 요청했으면 늦게 온 응답을 버린다 — 앞 환자의 코멘트가 지금 환자의 처방에 섞여 저장되면 안 된다.
  const commentRequestSeq = useRef(0);

  // 로딩 / 메시지
  const [isLoading, setIsLoading] = useState(false);
  const [isActionLoading, setIsActionLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const canUploadImage = selectedVisit?.status === "IN_PROGRESS" || selectedVisit?.status === "ANALYZED";
  const canAnalyze = selectedVisit?.status === "IN_PROGRESS" || selectedVisit?.status === "ANALYZED";

  // 간호사도 이 화면에 들어와 이미지 업로드와 AI 분석까지 한다. 하지만 처방 저장·진료 완료는
  // 의사의 법적 행위라 서버가 403으로 막는다(@DoctorAccess). 눌러도 실패할 UI를 미리 감춰,
  // 간호사가 처방 폼을 다 채우고 마지막에 막히는 일을 없앤다. 차단 자체는 서버가 한다.
  const isDoctor = hasAtLeast(user?.role, "DOCTOR");

  // 처방 폼: 의사이면서, 진료중(IN_PROGRESS) 이후 상태일 때 표시
  const canPrescribe = isDoctor
    && (selectedVisit?.status === "IN_PROGRESS" || selectedVisit?.status === "ANALYZED" || selectedVisit?.status === "DIAGNOSED");

  // ── 목록 로드 ────────────────────────────────────────────────────
  async function loadVisitLists() {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const allGroups = await Promise.all([
        ...WAITING_STATUSES.map((s) => listVisits(s)),
        ...COMPLETED_STATUSES.map((s) => listVisits(s)),
      ]);
      const waiting = allGroups.slice(0, WAITING_STATUSES.length).flat();
      const completed = allGroups.slice(WAITING_STATUSES.length).flat();
      setWaiting(waiting);
      setCompleted(completed);

      // 이름 일괄 조회
      const allVisits = [...waiting, ...completed];
      const uniqueIds = [...new Set(allVisits.map((v) => v.patientId))];
      const patients = await Promise.all(uniqueIds.map((id) => getPatient(id).catch(() => null)));
      const nameMap = new Map<number, string>();
      uniqueIds.forEach((id, i) => { if (patients[i]) nameMap.set(id, patients[i]!.name); });
      setNameMap(nameMap);
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setIsLoading(false);
    }
  }

  // ── 상세 로드 ────────────────────────────────────────────────────
  /**
   * 처방 입력 상태를 비운다. 진행 중인 AI 코멘트 요청도 무효로 만든다 — 늦게 온 응답이 다른 진료에
   * 들어가지 않게 하기 위해서다(요청 번호가 바뀌면 그 응답은 버려진다).
   */
  function resetVisitForm() {
    setSelectedKcds([]);
    setSelectedAnalysisCandidateCodes([]);
    setAiComment(null);
    setAiCommentError(null);
    commentRequestSeq.current += 1;
    setIsCommentLoading(false);
    setSelectedDrug(null);
    setDrugDosage("");
    setDrugDays("");
    setDoctorNotes("");
  }

  async function loadVisitDetail(visitId: number) {
    setIsActionLoading(true);
    setErrorMessage(null);
    setMessage(null);
    setPrescription(null);
    setPreliminaryAnalysis(null);
    resetVisitForm();

    try {
      const visit = await getVisit(visitId);
      const [patient, visitImages] = await Promise.all([
        getPatient(visit.patientId),
        listVisitImages(visit.id).catch(() => []),
      ]);
      const latestAnalysis =
        ["ANALYZED", "DIAGNOSED", "PRESCRIBED", "COMPLETED"].includes(visit.status)
          ? await getLatestAnalysis(visit.id).catch(() => null)
          : null;
      const latestPrescription =
        ["PRESCRIBED", "COMPLETED"].includes(visit.status)
          ? await getPrescription(visit.id).catch(() => null)
          : null;
      const preliminary = await getPreliminaryAnalysis(visit.id).catch(() => null);

      // 불러오는 동안에도 앞 진료 화면은 그대로 떠 있어 상병을 고르거나 코멘트를 요청할 수 있다.
      // 화면이 실제로 바뀌는 이 지점에서 한 번 더 비워, 그사이 생긴 것이 새 진료로 넘어가지 않게 한다.
      resetVisitForm();
      setSelectedVisit(visit);
      setSelectedPatient(patient);
      setImages(visitImages);
      setSelectedImageIds(visitImages.map((img) => img.imageId));
      setAnalysis(latestAnalysis);
      // 선택 상자가 결과 카드와 다른 모델을 가리키고 있으면 "재분석" 이 조용히 다른 모델로 도는 수가 있어 맞춘다.
      // 구버전 응답(analysisType 없음)이나 분석이 없는 진료는 사용자의 마지막 선택을 그대로 둔다.
      if (latestAnalysis?.analysisType) setAnalysisType(latestAnalysis.analysisType);
      setPrescription(latestPrescription);
      setPreliminaryAnalysis(preliminary);
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setIsActionLoading(false);
    }
  }

  useEffect(() => { loadVisitLists(); }, []);

useEffect(() => { setImageViewMode("none"); setActiveCropRank(null); setThumbPage(0); }, [analysis]);  useEffect(() => { setActivePrelimCropRank(null); }, [preliminaryAnalysis]);

  // 아직 진료를 시작하지 않은 접수(RECEIVED)를 열어 둔 동안에는 키오스크 결과를 주기적으로 다시 받는다.
  // 환자는 그 사이 대기실에서 찍고 있을 수 있고, 참고 소견은 결과보다 늦게 채워진다 — 다시 골라야 보이면 놓친다.
  // 바뀐 것이 없으면 같은 객체를 두어 확대 상자 선택 같은 화면 상태를 흔들지 않는다.
  useEffect(() => {
    if (!selectedVisit || selectedVisit.status !== "RECEIVED") return;
    const visitId = selectedVisit.id;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      const latest = await getPreliminaryAnalysis(visitId).catch(() => null);
      if (cancelled || !latest) return;
      setPreliminaryAnalysis((current) =>
        current && current.analyzedAt === latest.analyzedAt && current.aiComment === latest.aiComment ? current : latest);
    }, PRELIMINARY_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [selectedVisit]);

  useEffect(() => {
    if (!selectedFile) { setPreviewUrl(null); return; }
    const url = URL.createObjectURL(selectedFile);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [selectedFile]);

  // ── 테이블 데이터 ─────────────────────────────────────────────────
  const activeVisits = activeTab === "대기" ? waitingVisits : completedVisits;

  const currentPatientInfo = useMemo(() => [
    ["이름", selectedPatient?.name ? <span key="n" className="font-semibold">{selectedPatient.name}</span> : "-"],
    ["환자번호", selectedPatient ? `P${String(selectedPatient.id).padStart(5, "0")}` : "-"],
    ["나이", calculateAge(selectedPatient?.birthDate)],
    ["성별", formatGender(selectedPatient?.gender)],
    ["연락처", selectedPatient?.phone ?? "-"],
    ["메모", selectedPatient?.memo ?? "-"],
    ["접수번호", selectedVisit ? `V${String(selectedVisit.id).padStart(5, "0")}` : "-"],
    ["현재상태", selectedVisit ? STATUS_LABELS[selectedVisit.status] : "-"],
  ], [selectedPatient, selectedVisit]);

  const showDeleteCol = activeTab === "대기" && isDeleteMode;
  const centerTableData = activeVisits.map((visit, idx) => [
    ...(showDeleteCol
      ? [
          <input
            key={`del-${visit.id}`}
            type="checkbox"
            aria-label={`V${String(visit.id).padStart(5, "0")} 선택`}
            checked={deleteIds.has(visit.id)}
            disabled={visit.status === "ANALYZING"}
            title={visit.status === "ANALYZING" ? "AI 분석 중에는 취소할 수 없습니다" : undefined}
            // 행 클릭도 선택을 바꾼다 — 체크박스 클릭이 행까지 올라가 두 번 바뀌지 않게 막는다.
            onClick={(e) => e.stopPropagation()}
            onChange={() => toggleDeleteId(visit.id)}
            className="h-3.5 w-3.5 cursor-pointer accent-red-600 disabled:cursor-not-allowed"
          />,
        ]
      : []),
    idx + 1,
    `V${String(visit.id).padStart(5, "0")}`,
    patientNameMap.get(visit.patientId) ?? "-",
    formatDateTime(visit.visitDate),
    <span key={`st-${visit.id}`} className={`px-2 py-0.5 rounded text-[10px] whitespace-nowrap ${STATUS_COLORS[visit.status]}`}>
      {STATUS_LABELS[visit.status]}
    </span>,
  ]);

  // ── 핸들러 ───────────────────────────────────────────────────────
  function toggleDeleteMode() {
    setIsDeleteMode((prev) => !prev);
    setDeleteIds(new Set());
  }

  function toggleDeleteId(visitId: number) {
    setDeleteIds((prev) => {
      const next = new Set(prev);
      if (next.has(visitId)) next.delete(visitId);
      else next.add(visitId);
      return next;
    });
  }

  /** 열어 둔 내원이 취소되면 오른쪽 진료 화면을 비운다 — 취소된 접수에 처방·업로드를 이어 가지 않게. */
  function clearVisitDetail() {
    resetVisitForm();
    setSelectedVisit(null);
    setSelectedPatient(null);
    setImages([]);
    setSelectedImageIds([]);
    setSelectedFile(null);
    setAnalysis(null);
    setPrescription(null);
    setPreliminaryAnalysis(null);
  }

  /**
   * [선택삭제] — 고른 접수를 취소(접수취소)한다. 진료를 시작했어도 처방 저장 전이면 취소된다.
   * 진료를 시작해 놓고 환자가 떠난 접수가 진료대기에 계속 남는 것을 정리하려는 것이다.
   * 상태만 바꾸고 올린 사진·분석 결과는 지우지 않는다. 막히는 경우(AI 분석 중 등)는 서버가 준 사유를 보여 준다.
   */
  async function handleBulkCancel() {
    if (deleteIds.size === 0) return;
    const ids = [...deleteIds];
    const startedCount = waitingVisits.filter((v) => deleteIds.has(v.id) && v.status !== "RECEIVED").length;
    const confirmText = `선택한 접수 ${ids.length}건을 삭제(접수취소)할까요?`
      + (startedCount > 0 ? `\n진료를 시작한 ${startedCount}건도 취소됩니다. 올린 사진·분석 결과는 기록에 남습니다.` : "");
    if (!window.confirm(confirmText)) return;

    setErrorMessage(null);
    setMessage(null);
    setIsBulkDeleting(true);
    try {
      const results = await Promise.allSettled(ids.map((id) => cancelVisit(id)));
      const cancelledIds = ids.filter((_, i) => results[i].status === "fulfilled");
      const failures = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));

      if (selectedVisit && cancelledIds.includes(selectedVisit.id)) clearVisitDetail();
      setIsDeleteMode(false);
      setDeleteIds(new Set());
      // 목록을 다시 읽은 뒤에 결과를 띄운다 — 목록 읽기가 시작하면서 오류 문구를 지운다.
      await loadVisitLists();
      if (cancelledIds.length > 0) setMessage(`접수 ${cancelledIds.length}건을 취소했습니다.`);
      if (failures.length > 0) {
        setErrorMessage(`${failures.length}건은 취소하지 못했습니다 — ${getErrorMessage(failures[0])}`);
      }
    } finally {
      setIsBulkDeleting(false);
    }
  }

  async function handleStartVisit(targetVisit = selectedVisit) {
    if (!targetVisit) return;
    setIsActionLoading(true); setErrorMessage(null); setMessage(null);
    try {
      const v = await startVisit(targetVisit.id);
      await loadVisitLists();
      await loadVisitDetail(v.id);
      setMessage("진료를 시작했습니다. 이미지를 업로드하세요.");
    } catch (e) { setErrorMessage(getErrorMessage(e)); }
    finally { setIsActionLoading(false); }
  }

  async function handleVisitRowDoubleClick(visit: Visit) {
    if (visit.status === "RECEIVED") {
      await handleStartVisit(visit);
      return;
    }
    await loadVisitDetail(visit.id);
  }

  async function handleUploadImage() {
    if (!selectedVisit || !selectedFile) return;
    setIsActionLoading(true); setErrorMessage(null); setMessage(null);
    try {
      const uploaded = await uploadVisitImage(selectedVisit.id, selectedFile);
      const refreshed = await listVisitImages(selectedVisit.id);
      setImages(refreshed);
      setSelectedImageIds((cur) => Array.from(new Set([...cur, uploaded.imageId])));
      setSelectedFile(null);
      setMessage("이미지를 업로드했습니다.");
    } catch (e) { setErrorMessage(getErrorMessage(e)); }
    finally { setIsActionLoading(false); }
  }

  async function handleAnalyze() {
    if (!selectedVisit || selectedImageIds.length === 0) return;
    setIsActionLoading(true); setErrorMessage(null); setMessage(null);
    try {
      const result = await requestAnalysis(selectedVisit.id, selectedImageIds, analysisType);
      setAnalysis(result);
      setSelectedAnalysisCandidateCodes([]);
      setSelectedKcds([]);
      // 상병을 비웠으니, 앞 상병으로 요청해 둔 코멘트 응답도 받지 않는다.
      commentRequestSeq.current += 1;
      setAiComment(null);
      setIsCommentLoading(false);
      setSelectedVisit((cur) => cur ? { ...cur, status: "ANALYZED" } : cur);
      await loadVisitLists();
      setMessage("AI 분석이 완료되었습니다. 결과를 확인하고 처방을 입력하세요.");
    } catch (e) { setErrorMessage(getErrorMessage(e)); }
    finally { setIsActionLoading(false); }
  }

  async function handleSavePrescription() {
    if (!selectedVisit || selectedKcds.length === 0 || !selectedDrug || !user) return;
    setIsActionLoading(true); setErrorMessage(null); setMessage(null);
    try {
      // 진단 확정 → 처방 저장 전이는 백엔드가 한 트랜잭션에서 처리한다(Visit.confirmDiagnosisAndPrescribe).
      // 진료중(AI 분석 없이 바로 처방)·분석완료 어느 상태에서 들어와도 여기서는 저장만 호출하면 된다.
      const visit = selectedVisit;

      // 작성자는 보내지 않는다 — 서버가 JWT에서 결정한다.
      const saved = await savePrescription(visit.id, {
        diseases: selectedKcds.map(k => ({ kcdDiseaseId: k.id, isPrimary: k.isPrimary })),
        analysisId: analysis?.analysisId ?? null,
        doctorNotes: doctorNotes.trim() || null,
        aiComment: aiComment ? `${aiComment.line1}\n${aiComment.line2}`.trim() : null,
        aiCommentModel: aiComment?.model ?? null,
        aiCommentGeneratedAt: aiComment?.generatedAt ?? null,
        aiCommentEdited: aiComment?.edited ?? null,
        details: [{
          medicineName: selectedDrug.nameKr,
          dosage: drugDosage.trim() || null,
          durationDays: drugDays ? Number(drugDays) : null,
        }],
      });
      setPrescription(saved);
      setSelectedVisit((cur) => cur ? { ...cur, status: "PRESCRIBED" } : cur);
      await loadVisitLists();
      setMessage("처방이 저장되었습니다. 진료를 완료하세요.");
    } catch (e) { setErrorMessage(getErrorMessage(e)); }
    finally { setIsActionLoading(false); }
  }

  async function handleComplete() {
    if (!selectedVisit) return;
    setIsActionLoading(true); setErrorMessage(null); setMessage(null);
    try {
      const v = await completeVisit(selectedVisit.id);
      setSelectedVisit(v);
      await loadVisitLists();
      setMessage("진료가 완료되었습니다.");
    } catch (e) { setErrorMessage(getErrorMessage(e)); }
    finally { setIsActionLoading(false); }
  }

  /**
   * 진료요약서 감열지 출력. 진료 완료 시점에 백엔드가 자동으로 한 장 뽑지만,
   * 처방만 저장한 상태에서 환자에게 바로 건네거나 재출력할 때를 위해 버튼을 둔다.
   *
   * 감열지는 열·직사광선에 닿으면 수개월 안에 글자가 사라지는 종이다. 이 출력물은
   * 환자 안내용이며 보존용 서류가 아니다 — 진료 기록의 원본은 DB 와 증명서(A4)다.
   */
  async function handlePrintVisitSummary() {
    if (!selectedVisit) return;
    setIsActionLoading(true); setErrorMessage(null); setMessage(null);
    try {
      const outcome = await printVisitSummary(selectedVisit.id);
      // 프린터가 꺼져 있어도 서버는 200 을 준다 — ok 플래그로 갈라서 안내한다.
      if (outcome.ok) setMessage("진료 요약서를 출력했습니다.");
      else setErrorMessage(`진료요약 출력 실패 — ${outcome.detail}`);
    } catch (e) { setErrorMessage(getErrorMessage(e)); }
    finally { setIsActionLoading(false); }
  }

  function toggleSelectedImage(imageId: number) {
    setSelectedImageIds((cur) =>
      cur.includes(imageId) ? cur.filter((id) => id !== imageId) : [...cur, imageId]
    );
  }

  function setPrimaryKcd(kcdId: number) {
    setSelectedKcds((prev) =>
      prev.map((item) => ({ ...item, isPrimary: item.id === kcdId }))
    );
  }

  function removeSelectedKcd(kcdId: number) {
    setSelectedKcds((prev) => {
      const removed = prev.find((item) => item.id === kcdId);
      const next = prev.filter((item) => item.id !== kcdId);
      if (removed?.isPrimary && next.length > 0) {
        return next.map((item, index) => ({ ...item, isPrimary: index === 0 }));
      }
      return next;
    });
  }

  async function handleToggleAnalysisCandidate(item: AnalysisCandidate) {
    const isSelectedCandidate = selectedAnalysisCandidateCodes.includes(item.diseaseCode);
    if (isSelectedCandidate) {
      setSelectedAnalysisCandidateCodes((prev) => prev.filter((code) => code !== item.diseaseCode));
      setSelectedKcds((prev) => {
        const next = prev.filter((kcd) => kcd.sourceDiseaseCode !== item.diseaseCode);
        return next.some((kcd) => kcd.isPrimary) || next.length === 0
          ? next
          : next.map((kcd, index) => ({ ...kcd, isPrimary: index === 0 }));
      });
      return;
    }

    setSelectedAnalysisCandidateCodes((prev) => [...prev, item.diseaseCode]);
    setResolvingCandidateCode(item.diseaseCode);
    setErrorMessage(null);
    try {
      const result = await searchKcdDiseases(item.diseaseNameKo, 10);
      const matched = result.content.find((disease) => disease.nameKr === item.diseaseNameKo)
        ?? result.content.find((disease) => disease.nameKr.includes(item.diseaseNameKo) || item.diseaseNameKo.includes(disease.nameKr))
        ?? result.content[0];

      if (!matched) {
        const fallbackCode = DISEASE_TO_KCD_CODE[item.diseaseCode];
        if (fallbackCode) {
          const fallbackResult = await searchKcdDiseases(fallbackCode, 5);
          const fallbackMatched = fallbackResult.content.find(d => d.code === fallbackCode)
            ?? fallbackResult.content[0];
          if (fallbackMatched) {
            setSelectedKcds((prev) => {
              if (prev.some((kcd) => kcd.id === fallbackMatched.id)) {
                return prev.map((kcd) =>
                  kcd.id === fallbackMatched.id
                    ? { ...kcd, sourceDiseaseCode: item.diseaseCode }
                    : kcd
                );
              }
              const isFirst = prev.length === 0;
              return [...prev, {
                id: fallbackMatched.id,
                code: fallbackMatched.code,
                nameKr: fallbackMatched.nameKr,
                isPrimary: isFirst,
                sourceDiseaseCode: item.diseaseCode,
              }];
            });
            return;
          }
        }
        setMessage(`${item.diseaseNameKo} 후보를 선택했습니다. 매칭되는 KCD 상병코드는 상병코드 검색으로 직접 추가해 주세요.`);
        return;
      }

      setSelectedKcds((prev) => {
        if (prev.some((kcd) => kcd.id === matched.id)) {
          return prev.map((kcd) =>
            kcd.id === matched.id
              ? { ...kcd, sourceDiseaseCode: item.diseaseCode }
              : kcd
          );
        }
        const isFirst = prev.length === 0;
        return [
          ...prev,
          {
            id: matched.id,
            code: matched.code,
            nameKr: matched.nameKr,
            isPrimary: isFirst,
            sourceDiseaseCode: item.diseaseCode,
          },
        ];
      });
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setResolvingCandidateCode(null);
    }
  }

  const status = selectedVisit?.status;

  return (
    <>
      {/* KCD 상병코드 모달 */}
      <SearchModal
        isOpen={isKcdModalOpen}
        onClose={() => setKcdModalOpen(false)}
        onSelect={(item) => {
          setSelectedKcds(prev => {
            if (prev.find(k => k.id === item.id)) return prev;
            const isFirst = prev.length === 0;
            return [...prev, { id: item.id, code: item.code, nameKr: item.nameKr, isPrimary: isFirst }];
          });
        }}
        title="KCD 상병코드 검색"
        placeholder="상병명 검색 (예: 흑색종, 건선, 습진)"
        onSearch={searchKcdDiseases}
        data-demo-key="kcd"
      />

      {/* 약품 검색 모달 */}
      <SearchModal
        isOpen={isDrugModalOpen}
        onClose={() => setDrugModalOpen(false)}
        onSelect={(item) => setSelectedDrug(item)}
        title="약품 검색"
        placeholder="약품명 검색 (예: 타크로리무스, 스테로이드)"
        onSearch={searchDrugs}
        data-demo-key="drug"
      />

      {/* data-demo-* 는 데모 체험 가이드가 읽는 표식이다(demo/guideActions.ts) — 지금 연 내원과 요청 중인지를 알린다. 동작에는 영향이 없다. */}
      <div
        className="flex-1 min-h-0 p-[6px] flex gap-[6px] overflow-hidden"
        data-demo-id="clinic"
        data-demo-key={selectedVisit?.id}
        data-demo-busy={isActionLoading ? "" : undefined}
      >

        {/* Left Column */}
        <section className="w-[340px] flex shrink-0 flex-col gap-[6px] overflow-hidden">
          <ClinicPatientLookupPanel
            selectedPatientId={selectedPatient?.id}
            selectedVisitId={selectedVisit?.id}
            selectedVisitStatus={selectedVisit?.status}
            onSelectVisit={(visitId) => void loadVisitDetail(visitId)}
          />

          <Card title="선택 환자 정보" className="min-h-0" contentClassName="!p-2 [&_td]:!px-2 [&_td]:!py-1.5 [&_th]:!px-2 [&_th]:!py-1.5">
            {selectedPatient ? (
              <Table headers={["항목", "내용"]} data={currentPatientInfo} />
            ) : (
              <p className="py-4 text-center text-xs text-gray-400">
                조회 결과나 진료 현황에서 내원을 선택하면 환자 정보가 표시됩니다.
              </p>
            )}
          </Card>

          {preliminaryAnalysis && (
            <Card title="대기 중 예비 분석결과" className="min-h-0" contentClassName="!p-2">
              <div className="flex flex-col gap-2">
                <p className="rounded border border-yellow-500/40 bg-yellow-500/10 px-2 py-1.5 text-[11px] text-yellow-200">
                  ⚠️ 본 분석은 AI 보조 참고용이며 의학적 진단이 아닙니다. 결과가 정확하지 않을 수 있으며, 반드시 진료실에서 의사의 확인 진료와 처방을 받으셔야 합니다.
                </p>

                <LowConfidenceBanner caution={preliminaryAnalysis.caution} />
                {/* 환자도 태블릿에서 같은 안내를 봤다. 안면부는 실사진 1순위 약 27%, 상위 3개 약 69% 다(baselines ④). */}
                {preliminaryAnalysis.analysisType === "facial" && (
                  <p className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px] leading-relaxed text-amber-100">
                    안면부 모델은 실제 사진에서 1순위 정확도가 약 27%(상위 3개 안 약 69%)입니다. 상위 후보를 참고 자료로만 보세요.
                  </p>
                )}

                {preliminaryAnalysis.topK[0] && (
                  <div className="rounded border border-blue-500/30 bg-blue-500/10 p-2">
                    {/* 방문자가 고른 모델이다. 구버전 응답(필드 없음)은 키오스크가 피부 병변 모델만 쓰던 때의 결과다. */}
                    <p className="text-xs text-gray-300">
                      Top 1 (키오스크 예비분석 · {ANALYSIS_TYPE_LABELS[preliminaryAnalysis.analysisType ?? "skin_lesion"]})
                    </p>
                    <p className="mt-0.5 text-sm font-semibold text-white">
                      {preliminaryAnalysis.topK[0].diseaseNameKo} ({preliminaryAnalysis.topK[0].diseaseCode})
                    </p>
                    <p className="mt-0.5 text-xs text-blue-100">
                      신뢰도 {formatConfidence(preliminaryAnalysis.topK[0].confidence)}
                    </p>
                    {/* 태블릿에서 환자도 같은 안내를 봤다 — 확대 재판정을 했으면 원본만 본 답을 함께 적는다. */}
                    {preliminaryAnalysis.fullImageTop1 && (
                      <p className="mt-1 text-[11px] leading-snug text-amber-200">
                        원본 사진만으로는 {preliminaryAnalysis.fullImageTop1.diseaseNameKo} {formatConfidence(preliminaryAnalysis.fullImageTop1.confidence)}
                        로 판단이 어려워, 히트맵이 짚은 곳을 확대해 함께 보고 다시 판정했습니다.
                        {preliminaryAnalysis.topK[0]
                          && preliminaryAnalysis.fullImageTop1.diseaseCode !== preliminaryAnalysis.topK[0].diseaseCode
                          && " 1순위가 바뀌어, 아래 히트맵과 확대 영역은 바뀐 1순위 기준으로 다시 그린 것입니다."}
                      </p>
                    )}
                  </div>
                )}

                {preliminaryAnalysis.gradcamUrl && (() => {
                  const prelimCrops = preliminaryAnalysis.heatmapCrops ?? [];
                  // 히트맵 URL은 visitId 기반이라 재분석해도 같은 경로다.
                  // analyzedAt을 쿼리로 붙여야 브라우저 캐시가 새 결과를 새 URL로 본다.
                  const prelimHeatmapUrl = `${preliminaryAnalysis.gradcamUrl}?t=${encodeURIComponent(preliminaryAnalysis.analyzedAt)}`;
                  return (
                    <div className="flex flex-col gap-1">
                      <span className="text-[11px] text-gray-400">AI 병변 분석 히트맵</span>
                      <div className="rounded border border-gray-700 bg-gray-900 overflow-hidden">
                        {/* 진료 카드와 같은 이유로, 상자는 히트맵이 다 받아진 뒤에만 그린다.
                            주소마다 새로 그린다(key) — 다른 접수를 눌렀다 바로 돌아와도 옛 "받아짐" 표시나
                            이미 해제한 이미지를 다시 쓰지 않는다. */}
                        <AuthedHeatmapWithBoxes
                          key={prelimHeatmapUrl}
                          src={prelimHeatmapUrl}
                          alt="키오스크 예비분석 히트맵"
                          crops={prelimCrops}
                          activeRank={activePrelimCropRank}
                        />
                        <HeatmapLegend hasCrops={prelimCrops.length > 0} heatmapStyle={preliminaryAnalysis.heatmapStyle ?? null} />
                      </div>
                      {prelimCrops.length > 0 && (
                        <CropGallery
                          crops={prelimCrops}
                          cacheKey={preliminaryAnalysis.analyzedAt}
                          activeRank={activePrelimCropRank}
                          onActiveChange={setActivePrelimCropRank}
                        />
                      )}
                    </div>
                  );
                })()}

                <div className="border border-gray-700 rounded overflow-hidden">
                  <div className="grid grid-cols-[34px_72px_1fr_64px] bg-gray-950 px-2 py-1.5 text-[10px] font-semibold text-gray-400">
                    <span>순위</span><span>상병코드</span><span>상병명</span><span className="text-right">신뢰도</span>
                  </div>
                  {preliminaryAnalysis.topK.map((item, idx) => (
                    <div key={item.diseaseCode} className="grid grid-cols-[34px_72px_1fr_64px] items-center border-t border-gray-800 px-2 py-1.5 text-xs">
                      <span className="text-gray-400">{idx + 1}</span>
                      {/* 72px 칸에 inflammatory(12자)가 넘쳐 옆 칸 병명과 겹쳤다 — 자르고 전체 코드는 title 로 */}
                      <span className="truncate font-mono text-blue-300" title={item.diseaseCode}>{item.diseaseCode}</span>
                      <span className="text-white">{item.diseaseNameKo}</span>
                      <span className="text-right text-gray-200">{formatConfidence(item.confidence)}</span>
                    </div>
                  ))}
                </div>

                {preliminaryAnalysis.aiComment && (
                  <p className="text-xs text-gray-300 leading-relaxed">{preliminaryAnalysis.aiComment}</p>
                )}

                <p className="text-[10px] text-gray-400">{formatDateTime(preliminaryAnalysis.analyzedAt)}</p>
              </div>
            </Card>
          )}
        </section>

        {/* Center Column */}
        <section className="flex-1 min-w-0 flex flex-col gap-[6px] overflow-hidden">
          <Card title="진료 현황" className="shrink-0" contentClassName="!p-2 [&_td]:!px-3 [&_td]:!py-1.5 [&_th]:!px-3 [&_th]:!py-1.5">
            <div
              className="flex border-b border-gray-700 mb-2 pb-1 gap-2"
              data-demo-id="clinic-tabs"
              data-demo-key={activeTab === "대기" ? "waiting" : "done"}
            >
              {(["대기", "완료"] as const).map((tab) => (
                <button
                  key={tab}
                  onClick={() => {
                    setActiveTab(tab);
                    if (tab !== "대기") { setIsDeleteMode(false); setDeleteIds(new Set()); }
                  }}
                  className={`px-3 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${activeTab === tab ? "bg-blue-600 text-white font-bold" : "bg-gray-800 text-gray-400 hover:bg-gray-700"
                    }`}
                  data-demo-id="clinic-tab"
                  data-demo-key={tab === "대기" ? "waiting" : "done"}
                >
                  {tab === "대기" ? "진료대기" : "진료완료"}
                </button>
              ))}

              {activeTab === "대기" && (
                <div className="ml-auto flex items-center gap-2">
                  {isDeleteMode ? (
                    <>
                      <button
                        onClick={() => void handleBulkCancel()}
                        disabled={deleteIds.size === 0 || isBulkDeleting}
                        className="px-3 py-1 text-xs bg-red-700 hover:bg-red-600 text-white font-medium rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                      >
                        {isBulkDeleting ? "삭제 중..." : `선택삭제 (${deleteIds.size})`}
                      </button>
                      <button
                        onClick={toggleDeleteMode}
                        disabled={isBulkDeleting}
                        className="px-3 py-1 text-xs bg-gray-800 hover:bg-gray-700 text-gray-300 rounded transition-colors disabled:opacity-50 cursor-pointer"
                      >
                        취소
                      </button>
                    </>
                  ) : (
                    <button
                      onClick={toggleDeleteMode}
                      title="진료대기 목록에서 접수를 골라 취소합니다(처방 저장 전까지)"
                      className="px-3 py-1 text-xs bg-gray-800 hover:bg-gray-700 text-red-300 rounded transition-colors cursor-pointer"
                    >
                      삭제
                    </button>
                  )}
                </div>
              )}
            </div>

            {errorMessage && (
              <p className="mb-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-xs text-red-200">{errorMessage}</p>
            )}
            {message && (
              <p className="mb-2 rounded border border-blue-500/40 bg-blue-500/10 px-3 py-1.5 text-xs text-blue-100">{message}</p>
            )}
            {isLoading && <p className="mb-2 text-xs text-gray-400">목록 로딩 중...</p>}

            <Table
              headers={[...(showDeleteCol ? ["선택"] : []), "순번", "접수번호", "이름", "접수시간", "현재상태"]}
              data={centerTableData}
              getRowProps={(_, rowIdx) => {
                const visit = activeVisits[rowIdx];
                // 삭제 모드에서는 행을 눌러 고른다. 진료 열기·더블클릭 진료 시작은 꺼 둔다 — 고르다가 진료를 시작하지 않게.
                if (showDeleteCol) {
                  const selectable = visit.status !== "ANALYZING";
                  return {
                    onClick: () => { if (selectable) toggleDeleteId(visit.id); },
                    title: selectable ? "클릭해서 삭제할 접수를 고릅니다." : "AI 분석 중에는 취소할 수 없습니다.",
                    className: `cursor-pointer ${deleteIds.has(visit.id) ? "bg-red-500/10 outline outline-1 outline-red-500/40" : ""}`,
                  };
                }
                const isSelected = selectedVisit?.id === visit.id;
                const canStartByDoubleClick = visit.status === "RECEIVED";

                return {
                  onClick: () => loadVisitDetail(visit.id),
                  onDoubleClick: () => handleVisitRowDoubleClick(visit),
                  title: canStartByDoubleClick ? "더블클릭하면 진료를 시작합니다." : "클릭하면 진료 상세를 확인합니다.",
                  className: `cursor-pointer ${isSelected
                      ? "bg-blue-500/10 outline outline-1 outline-blue-500/40"
                      : canStartByDoubleClick
                        ? "hover:bg-blue-500/10"
                        : ""
                    }`,
                  "data-demo-id": "clinic-visit-row",
                  "data-demo-key": visit.id,
                };
              }}
            />
          </Card>

          <Card title="선택 내원 이미지 및 업로드" className="min-h-0 flex-1" contentClassName="!p-2">
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                {isDemoActive() ? (
                  <button
                    type="button"
                    onClick={() => setDemoPickerOpen(true)}
                    disabled={!canUploadImage || isActionLoading}
                    className={`px-3 py-2 rounded-lg text-xs transition-colors ${canUploadImage ? "bg-blue-600 hover:bg-blue-500 cursor-pointer" : "bg-gray-700 text-gray-400 cursor-not-allowed"
                      }`}
                    data-demo-id="clinic-pick-file"
                  >
                    파일 선택
                  </button>
                ) : (
                  <label className={`px-3 py-2 rounded-lg text-xs transition-colors ${canUploadImage ? "bg-blue-600 hover:bg-blue-500 cursor-pointer" : "bg-gray-700 text-gray-400 cursor-not-allowed"
                    }`}>
                    파일 선택
                    <input
                      type="file" accept="image/*"
                      disabled={!canUploadImage || isActionLoading}
                      onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
                      className="hidden"
                    />
                  </label>
                )}
                {demoPickerOpen && (
                  <Suspense fallback={null}>
                    <DemoImagePicker
                      initialTask={analysisType}
                      onClose={() => setDemoPickerOpen(false)}
                      onPick={(picked) => setSelectedFile(picked)}
                    />
                  </Suspense>
                )}
                {/* data-demo-id 는 파일을 골랐을 때만 붙는다 — 데모 가이드가 '업로드' 차례인지 아는 표식이다. */}
                <span className="text-xs text-gray-300" data-demo-id={selectedFile ? "clinic-file-picked" : undefined}>
                  {selectedFile?.name ?? "선택된 파일 없음"}
                </span>
                <Button
                  onClick={handleUploadImage}
                  disabled={!selectedFile || !canUploadImage || isActionLoading}
                  className="py-1 text-xs"
                  data-demo-id="clinic-upload"
                >
                  업로드
                </Button>
                {/* 분석 모델 선택. 옵션은 ANALYSIS_TYPE_LABELS 에서 뽑아 라벨·코드가 한 곳에서만 관리되게 한다. */}
                <select
                  aria-label="분석 모델"
                  title="분석 모델"
                  value={analysisType}
                  onChange={(e) => setAnalysisType(e.target.value as AnalysisType)}
                  disabled={!selectedVisit || isActionLoading}
                  className="rounded border border-gray-700 bg-gray-900 px-2 py-1 text-xs text-gray-200 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {(Object.keys(ANALYSIS_TYPE_LABELS) as AnalysisType[]).map((type) => (
                    <option key={type} value={type}>{ANALYSIS_TYPE_LABELS[type]}</option>
                  ))}
                </select>
                <Button
                  onClick={handleAnalyze}
                  disabled={!canAnalyze || selectedImageIds.length === 0 || isActionLoading}
                  className="py-1 text-xs"
                  data-demo-id="clinic-analyze"
                >
                  {isActionLoading ? "분석 중..." : "AI 분석"}
                </Button>
              </div>

              {!selectedVisit && (
                <p className="rounded border border-gray-700 bg-gray-900/40 px-3 py-4 text-center text-xs text-gray-400">
                  왼쪽 조회 패널 또는 진료 현황에서 내원을 선택하면 이미지 업로드와 AI 분석을 진행할 수 있습니다.
                </p>
              )}
              {status === "RECEIVED" && (
                <div className="flex items-center gap-3 rounded border border-orange-500/30 bg-orange-500/10 px-3 py-2">
                  <p className="flex-1 text-[11px] text-orange-100">
                    이미지를 올리기 전에 진료를 시작해야 합니다. 진료 현황의 접수 행을 더블클릭하거나 오른쪽 버튼을 누르세요.
                  </p>
                  {/* 접수번호로 찾아 연 내원은 대기 목록에서 행을 다시 찾지 않고 여기서 바로 시작한다. */}
                  <Button
                    onClick={() => void handleStartVisit()}
                    disabled={isActionLoading}
                    className="shrink-0 px-3 py-1 text-xs"
                    data-demo-id="clinic-start"
                  >
                    진료 시작
                  </Button>
                </div>
              )}

              {previewUrl && (
                <div className="w-full max-w-[360px] overflow-hidden rounded border border-gray-700 bg-gray-900">
                  <img src={previewUrl} alt="미리보기" className="h-40 w-full object-contain" />
                </div>
              )}

              {selectedVisit && images.length === 0 ? (
                <p className="rounded border border-gray-700 bg-gray-900/40 px-3 py-4 text-center text-xs text-gray-400">
                  선택한 내원에 등록된 이미지가 없습니다.
                </p>
              ) : (
                <div className="grid grid-cols-2 gap-2 lg:grid-cols-3">
                  {images.map((image) => {
                    const selected = selectedImageIds.includes(image.imageId);
                    return (
                      <button
                        key={image.imageId}
                        onClick={() => toggleSelectedImage(image.imageId)}
                        className={`overflow-hidden rounded border text-left transition-colors ${selected ? "border-blue-500 bg-blue-500/10" : "border-gray-700 bg-gray-900"
                          }`}
                      >
                        <AuthedImage
                          src={image.imageUrl}
                          alt={`이미지 ${image.imageId}`}
                          className="h-20 w-full object-cover"
                          fallback={<div className="h-20 w-full bg-gray-800" />}
                        />
                        <div className="px-2 py-1 text-[10px] text-gray-300">
                          #{image.imageId} · {formatDateTime(image.uploadedAt)}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </Card>
        </section>

        {/* Right Column */}
        <section className="flex-1 min-w-0 flex flex-col gap-[6px] overflow-hidden">
          {/* AI 분석 결과 */}
          <Card title="AI 분석 결과" className="shrink-0" contentClassName="!p-2">
            <div className="flex flex-col gap-2">
              {!analysis ? (
                <p className="text-xs text-gray-300">이미지를 선택하고 AI 분석을 요청하면 결과가 표시됩니다.</p>
              ) : (
                <>
                  <LowConfidenceBanner caution={analysis.caution} />

                  <div className="rounded border border-blue-500/30 bg-blue-500/10 p-2">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs text-gray-300">Top 1</p>
                      {/* 어느 모델의 결과인지. 병명만 보고는 어느 분류기가 낸 답인지 알 수 없다.
                          analysisType 이 없는 구버전 응답은 모델이 하나뿐이던 때의 결과라 skin_lesion 으로 본다. */}
                      <span className="rounded border border-gray-700 bg-gray-900 px-1.5 py-0.5 text-[10px] text-gray-300">
                        {ANALYSIS_TYPE_LABELS[analysis.analysisType ?? "skin_lesion"]}
                      </span>
                    </div>
                    <p className="mt-0.5 text-sm font-semibold text-white">
                      {analysis.top1.diseaseNameKo} ({analysis.top1.diseaseCode})
                    </p>
                    <p className="mt-0.5 text-xs text-blue-100">
                      신뢰도 {formatConfidence(analysis.top1.confidence)}
                    </p>
                    {/* 확대 재판정을 했다는 사실과 원본만 본 답을 숨기지 않는다 — 병명이 바뀌었을 수도 있다.
                        신뢰도가 올라가도 확신 낮음 경고는 그대로 남는다(confidenceLevel 은 원본 기준). */}
                    {analysis.fullImageTop1 && (
                      <p className="mt-1 text-[11px] leading-snug text-amber-200">
                        원본 사진만으로는 {analysis.fullImageTop1.diseaseNameKo} {formatConfidence(analysis.fullImageTop1.confidence)}
                        로 판단이 어려워, 히트맵이 짚은 곳을 확대해 함께 보고 다시 판정했습니다.
                        {/* 1순위가 바뀌면 서버는 히트맵과 확대 영역을 새 1순위로 다시 그린다 — 화면의 상자가
                            판정을 바꾼 바로 그 영역이라고 읽히지 않게 적는다. */}
                        {analysis.fullImageTop1.diseaseCode !== analysis.top1.diseaseCode
                          && " 1순위가 바뀌어, 아래 히트맵과 확대 영역은 바뀐 1순위 기준으로 다시 그린 것입니다."}
                      </p>
                    )}
                  </div>

                  {/* 분석 이미지 / 히트맵 토글
                      핵심: <img> 태그 하나만 두고 src만 교체 → 컨테이너 크기 고정, 커튼 효과 */}
                  {(() => {
                    // 변경전
//                    const analyzedImageUrl =
//                      images.find((img) => img.imageId === selectedImageIds[0])?.imageUrl
//                      ?? images[0]?.imageUrl;
                    //변경후
                    const representativeImage =
                      images.find((img) => img.imageId === selectedImageIds[0]) ?? images[0];
                    const analyzedImageUrl = representativeImage?.imageUrl;

                    // 대표 이미지를 뺀 나머지 선택 이미지 — 오른쪽 그리드에 4장씩 페이지로 보여준다.
                    const otherImages = selectedImageIds
                      .filter((id) => id !== representativeImage?.imageId)
                      .map((id) => images.find((img) => img.imageId === id))
                      .filter((img): img is VisitImage => !!img);
                    const thumbPageCount = Math.ceil(otherImages.length / THUMBS_PER_PAGE);
                    const currentThumbPage = Math.min(thumbPage, Math.max(0, thumbPageCount - 1));
                    const pageThumbs = otherImages.slice(
                      currentThumbPage * THUMBS_PER_PAGE,
                      (currentThumbPage + 1) * THUMBS_PER_PAGE,
                    );
                    const hasHeatmap = !!analysis.heatmapImageUrl;
                    // 구버전 백엔드는 필드가 없고, 이 기능 전의 분석은 빈 배열이다 — 둘 다 확대 보기 없이 전처럼 보인다.
                    const heatmapCrops = analysis.heatmapCrops ?? [];

                    const buttonLabel =
                      imageViewMode === "none" ? "분석 이미지" :
                        imageViewMode === "original" ? (hasHeatmap ? "히트맵 보기" : "이미지 닫기") :
                          "원본 이미지";

                    const buttonColor =
                      imageViewMode === "heatmap"
                        ? "bg-orange-600 hover:bg-orange-500 text-white"
                        : "bg-gray-700 hover:bg-gray-600 text-gray-200";

                    const handleClick = () => {
                      if (imageViewMode === "none") setImageViewMode("original");
                      else if (imageViewMode === "original") setImageViewMode(hasHeatmap ? "heatmap" : "none");
                      else setImageViewMode("original");
                    };

                    // src만 바뀌고 <img> 태그는 유지 → 동일 위치·동일 크기 보장
                    // 히트맵 URL도 visitId 기반이라 재분석해도 경로가 같다 — analyzedAt을 붙여
                    // 브라우저 캐시가 새 결과를 새 URL로 보게 한다. 원본 이미지가 없을 수도
                    // 있으니(analyzedImageUrl undefined) 붙이기 전에 값부터 확인한다.
                    const baseDisplayUrl =
                      imageViewMode === "heatmap" ? analysis.heatmapImageUrl : analyzedImageUrl;
                    const displayUrl = baseDisplayUrl
                      ? `${baseDisplayUrl}?t=${encodeURIComponent(analysis.analyzedAt)}`
                      : undefined;

                    return (
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] text-gray-400">
                            {imageViewMode === "heatmap" ? "AI 병변 분석 히트맵" : "분석 이미지"}
                          </span>
                          <button
                            onClick={handleClick}
                            className={`px-3 py-1 rounded text-[11px] font-medium transition-colors ${buttonColor}`}
                          >
                            {buttonLabel}
                          </button>
                        </div>

                        {/* 이미지 컨테이너: imageViewMode가 none이어도 DOM에 존재 유지
                            visibility로 숨겨서 크기가 절대 바뀌지 않음 */}
                        <div
                          className="flex flex-wrap items-start gap-2 overflow-hidden"
                          style={{ visibility: imageViewMode === "none" ? "hidden" : "visible", height: imageViewMode === "none" ? 0 : undefined }}
                        >
                          {/* 대표 이미지: 300×400 고정 프레임 */}
                          <div
                            className="shrink-0 rounded border border-gray-700 bg-gray-900 overflow-hidden"
                            style={{ width: MAIN_FRAME_W + 2 }}
                          >
                            {displayUrl ? (
                              <FramedImage
                                src={displayUrl}
                                alt={imageViewMode === "heatmap" ? "AI 판단 근거 히트맵" : "분석 이미지"}
                                width={MAIN_FRAME_W}
                                height={MAIN_FRAME_H}
                                imgStyle={{ transition: "opacity 0.15s ease" }}
                                onLoad={() => setLoadedImageUrl(displayUrl)}
                              >
                                {/* 상자는 FramedImage 안의 '축소된 이미지 크기' 층에 그려진다 — 프레임에 잘려도 위치가 맞는다 */}
                                {imageViewMode === "heatmap" && loadedImageUrl === displayUrl && (
                                  <CropBoxes crops={heatmapCrops} activeRank={activeCropRank} />
                                )}
                              </FramedImage>
                            ) : (
                              <div style={{ width: MAIN_FRAME_W, height: MAIN_FRAME_H }} />
                            )}
                            {imageViewMode === "heatmap" && (
                              <HeatmapLegend hasCrops={heatmapCrops.length > 0} heatmapStyle={analysis.heatmapStyle ?? null} />
                            )}
                          </div>

                          {/* 나머지 선택 이미지: 150×150, 2×2 그리드, 4장 초과 시 페이지 넘김 */}
                          {otherImages.length > 0 && (
                            <div className="flex flex-col gap-1.5">
                              <span className="text-[11px] text-gray-400">
                                기타 선택 이미지 {otherImages.length}장
                              </span>
                              <div
                                className="grid grid-cols-2 gap-1.5"
                                style={{ width: THUMB_SIZE * 2 + 6 + 4, height: THUMB_SIZE * 2 + 6 + 4 }}
                              >
                                {pageThumbs.map((img) => (
                                  <div key={img.imageId} className="relative rounded border border-gray-700 overflow-hidden">
                                    <FramedImage
                                      src={img.imageUrl}
                                      alt={`이미지 ${img.imageId}`}
                                      width={THUMB_SIZE}
                                      height={THUMB_SIZE}
                                    />
                                    <span className="absolute left-1 top-1 rounded bg-black/60 px-1 text-[10px] text-gray-200">
                                      #{img.imageId}
                                    </span>
                                  </div>
                                ))}
                              </div>
                              {thumbPageCount > 1 && (
                                <div className="flex items-center justify-center gap-1 text-[11px]">
                                  <button
                                    onClick={() => setThumbPage(Math.max(0, currentThumbPage - 1))}
                                    disabled={currentThumbPage === 0}
                                    className="px-1.5 py-0.5 rounded bg-gray-700 text-gray-200 hover:bg-gray-600 disabled:opacity-40 disabled:cursor-not-allowed"
                                    aria-label="이전 페이지"
                                  >
                                    ‹
                                  </button>
                                  {Array.from({ length: thumbPageCount }, (_, i) => (
                                    <button
                                      key={i}
                                      onClick={() => setThumbPage(i)}
                                      className={`min-w-[22px] px-1.5 py-0.5 rounded ${i === currentThumbPage
                                        ? "bg-blue-600 text-white"
                                        : "bg-gray-800 text-gray-300 hover:bg-gray-700"}`}
                                      aria-current={i === currentThumbPage ? "page" : undefined}
                                    >
                                      {i + 1}
                                    </button>
                                  ))}
                                  <button
                                    onClick={() => setThumbPage(Math.min(thumbPageCount - 1, currentThumbPage + 1))}
                                    disabled={currentThumbPage >= thumbPageCount - 1}
                                    className="px-1.5 py-0.5 rounded bg-gray-700 text-gray-200 hover:bg-gray-600 disabled:opacity-40 disabled:cursor-not-allowed"
                                    aria-label="다음 페이지"
                                  >
                                    ›
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </div>

                        {imageViewMode === "heatmap" && heatmapCrops.length > 0 && (
                          <CropGallery
                            crops={heatmapCrops}
                            cacheKey={analysis.analyzedAt}
                            activeRank={activeCropRank}
                            onActiveChange={setActiveCropRank}
                            zoomOnly={analysis.analysisType === "facial"}
                          />
                        )}
                      </div>
                    );
                  })()}
                  <div className="border border-gray-700 rounded overflow-hidden">
                    <div className="grid grid-cols-[32px_34px_72px_1fr_64px_44px] bg-gray-950 px-2 py-1.5 text-[10px] font-semibold text-gray-400">
                      <span>선택</span><span>순위</span><span>상병코드</span><span>상병명</span><span className="text-right">신뢰도</span><span></span>
                    </div>
                    {analysis.top5.map((item) => {
                      const isCandidateSelected = selectedAnalysisCandidateCodes.includes(item.diseaseCode);
                      const isResolvingCandidate = resolvingCandidateCode === item.diseaseCode;

                      return (
                        <div key={item.rank} className="border-t border-gray-800">
                          <div className="grid grid-cols-[32px_34px_72px_1fr_64px_44px] items-center px-2 py-1.5 text-xs">
                            <span>
                              <input
                                type="checkbox"
                                checked={isCandidateSelected}
                                disabled={isResolvingCandidate}
                                onChange={() => void handleToggleAnalysisCandidate(item)}
                                aria-label={`${item.diseaseNameKo} 후보 선택`}
                                className="accent-blue-500 disabled:cursor-wait"
                              />
                            </span>
                            <span className="text-gray-400">{item.rank}</span>
                            {/* 72px 칸에 inflammatory(12자)가 넘쳐 옆 칸 병명과 겹쳤다 — 자르고 전체 코드는 title 로 */}
                            <span className="truncate font-mono text-blue-300" title={item.diseaseCode}>{item.diseaseCode}</span>
                            <span className="text-white">{item.diseaseNameKo}</span>
                            <span className="text-right text-gray-200">
                              {isResolvingCandidate ? "검색 중" : `${formatConfidence(item.confidence)}`}
                            </span>
                            <span className="text-right">
                              {item.reason && item.rank <= 2 && (
                                <button
                                  onClick={() => setExpandedReason(expandedReason === item.rank ? null : item.rank)}
                                  className="px-2 py-0.5 bg-blue-600 hover:bg-blue-500 text-white text-[10px] rounded transition-colors"
                                >
                                  {expandedReason === item.rank ? "닫기" : "상세"}
                                </button>
                              )}
                            </span>
                          </div>
                          {expandedReason === item.rank && item.reason && (
                            <div className="mx-3 mb-2 px-3 py-2 bg-gray-800 rounded text-[11px] text-gray-200 leading-relaxed relative">
                              <span className="absolute -top-1.5 right-6 text-gray-800 text-base">▲</span>
                              {item.reason}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <p className="text-[10px] text-gray-400">
                    모델 {analysis.modelVersion} · {analysis.inferenceTimeMs}ms · {formatDateTime(analysis.analyzedAt)}
                  </p>
                </>
              )}
            </div>
          </Card>

          {/* 처방 카드 — 진료중(IN_PROGRESS) 이후 바로 표시 */}
          {selectedVisit && ["IN_PROGRESS", "ANALYZED", "DIAGNOSED", "PRESCRIBED", "COMPLETED"].includes(selectedVisit.status) && (
            <Card title="처방" className="min-h-0 flex-1" contentClassName="!p-2">
              <div className="flex flex-col gap-2">

                {/* 의사가 아니면 처방 영역이 통째로 비어 보인다 — 왜 없는지 알려준다. */}
                {!isDoctor && (
                  <p className="text-[10px] text-gray-400">
                    처방 입력과 진료 완료는 의사 계정에서만 가능합니다.
                  </p>
                )}

                {/* 처방 입력 폼 — ANALYZED 또는 DIAGNOSED */}
                {canPrescribe && (
                  <div className="flex flex-col gap-2">
                    {status === "DIAGNOSED" && (
                      <p className="text-[10px] text-indigo-400 font-medium">진단 확정됨</p>
                    )}

                    {/* KCD 상병코드 */}
                    <div className="flex flex-col gap-1">
                      <span className="text-[10px] text-gray-400">
                        KCD 상병코드 <span className="text-red-400">*</span>
                      </span>
                      <div className="overflow-hidden rounded border border-gray-700">
                        <div className="grid grid-cols-[52px_74px_1fr_48px] bg-gray-950 px-2 py-1.5 text-[10px] font-semibold text-gray-400">
                          <span>구분</span>
                          <span>코드</span>
                          <span>상병명</span>
                          <span className="text-right">관리</span>
                        </div>
                        {selectedKcds.length > 0 ? (
                          selectedKcds.map((k) => (
                            <div key={k.id} className="grid grid-cols-[52px_74px_1fr_48px] items-center border-t border-gray-800 px-2 py-1.5 text-xs" data-demo-id="clinic-kcd-row">
                              <label className="flex items-center gap-1.5 text-[10px] text-gray-300">
                                <input
                                  type="radio"
                                  name="primaryKcd"
                                  checked={k.isPrimary}
                                  onChange={() => setPrimaryKcd(k.id)}
                                  className="accent-blue-500"
                                />
                                {k.isPrimary ? "주상병" : "부상병"}
                              </label>
                              <span className="font-mono text-blue-300">{k.code}</span>
                              <span className="min-w-0 truncate text-white" title={k.nameKr}>{k.nameKr}</span>
                              <button
                                onClick={() => removeSelectedKcd(k.id)}
                                className="text-right text-[10px] text-gray-400 transition-colors hover:text-red-400"
                              >
                                삭제
                              </button>
                            </div>
                          ))
                        ) : (
                          <div className="border-t border-gray-800 px-2 py-2 text-center text-[11px] text-gray-500">
                            선택된 상병코드가 없습니다.
                          </div>
                        )}
                      </div>
                      <button
                        onClick={() => setKcdModalOpen(true)}
                        className="w-full px-2 py-1.5 rounded border border-dashed border-gray-600 text-xs text-gray-400 hover:border-blue-500 hover:text-blue-300 transition-colors text-left"
                        data-demo-id="clinic-kcd-open"
                      >
                        + 상병코드 검색 (클릭하여 추가)
                      </button>
                    </div>

                    {/* AI 처방 코멘트 */}
                    <div className="flex flex-col gap-1.5">
                      <button
                        onClick={async () => {
                          if (!selectedVisit || selectedKcds.length === 0) return;
                          commentRequestSeq.current += 1;
                          const requestSeq = commentRequestSeq.current;
                          setIsCommentLoading(true);
                          try {
                            const result = await getAiPrescriptionComment(
                              selectedVisit.id,
                              selectedKcds.map(k => ({ kcdCode: k.code, kcdNameKr: k.nameKr, isPrimary: k.isPrimary }))
                            );
                            if (requestSeq !== commentRequestSeq.current) return;
                            if (result.available === false) {
                              setAiComment(null);
                              setAiCommentError(result.line1 || "AI 코멘트를 받지 못했습니다.");
                              return;
                            }
                            setAiCommentError(null);
                            setAiComment({
                              line1: result.line1,
                              line2: result.line2,
                              // 모델명을 고정하지 않는다. 대체 경로로 다른 모델이 답할 수 있다.
                              model: result.model ?? "AI",
                              // LocalDateTime은 Z(timezone) 없는 ISO 형식만 허용
                              generatedAt: new Date().toISOString().slice(0, 19),
                              edited: false,
                            });
                          } catch {
                            if (requestSeq !== commentRequestSeq.current) return;
                            setAiComment(null);
                            setAiCommentError("AI 코멘트 요청에 실패했습니다. 잠시 후 다시 시도해 주세요.");
                          }
                          finally { if (requestSeq === commentRequestSeq.current) setIsCommentLoading(false); }
                        }}
                        disabled={selectedKcds.length === 0 || isCommentLoading || isActionLoading}
                        className="w-full px-3 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 text-xs text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        data-demo-id="clinic-comment"
                      >
                        {isCommentLoading ? "AI 분석 중..." : "AI 처방 코멘트 생성"}
                      </button>
                      {aiCommentError && !aiComment && (
                        <p className="text-[11px] text-amber-300">{aiCommentError}</p>
                      )}
                      {aiComment && (
                        <div className="rounded border border-indigo-500/30 bg-indigo-500/10 px-2 py-1.5 flex flex-col gap-1.5" data-demo-id="clinic-comment-box">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] text-indigo-400 font-medium">
                              AI 처방 코멘트{aiComment.edited && <span className="ml-1 text-yellow-400">(수정됨)</span>}
                            </span>
                            <span className="text-[10px] text-gray-500">{aiComment.model}</span>
                          </div>
                          <textarea
                            value={`${aiComment.line1}\n${aiComment.line2}`.trim()}
                            onChange={(e) => {
                              const [l1 = "", l2 = ""] = e.target.value.split("\n");
                              setAiComment((prev) => prev ? { ...prev, line1: l1, line2: l2, edited: true } : prev);
                            }}
                            rows={3}
                            className="w-full bg-indigo-950/40 border border-indigo-500/20 rounded px-2 py-1.5 text-[11px] text-indigo-100 resize-none focus:outline-none focus:border-indigo-400"
                          />
                          {!aiComment.line1 && !aiComment.line2 && (
                            <p className="text-[11px] text-red-300">응답을 받지 못했습니다. 백엔드 로그를 확인하세요.</p>
                          )}
                        </div>
                      )}
                    </div>

                    {/* 약품 */}
                    <div className="flex flex-col gap-1">
                      <span className="text-[10px] text-gray-400">
                        처방 약품 <span className="text-red-400">*</span>
                      </span>
                      <div className="overflow-hidden rounded border border-gray-700">
                        <div className="grid grid-cols-[72px_1fr_1fr_58px_44px] bg-gray-950 px-2 py-1.5 text-[10px] font-semibold text-gray-400">
                          <span>약품코드</span>
                          <span>약품명</span>
                          <span>용법</span>
                          <span>기간</span>
                          <span className="text-right">관리</span>
                        </div>
                        {selectedDrug ? (
                          <div className="grid grid-cols-[72px_1fr_1fr_58px_44px] items-center gap-1.5 border-t border-gray-800 px-2 py-1.5 text-xs">
                            <span className="font-mono text-blue-300">{selectedDrug.code}</span>
                            <span className="min-w-0 truncate text-white" title={selectedDrug.nameKr}>{selectedDrug.nameKr}</span>
                            <input
                              type="text"
                              value={drugDosage}
                              onChange={(e) => setDrugDosage(e.target.value)}
                              placeholder="1일 2회 도포"
                              className="min-w-0 rounded border border-gray-600 bg-side-bg px-2 py-1 text-xs text-white focus:border-blue-500 focus:outline-none"
                              data-demo-id="clinic-drug-dosage"
                            />
                            <input
                              type="number"
                              value={drugDays}
                              onChange={(e) => setDrugDays(e.target.value)}
                              placeholder="일"
                              className="w-full rounded border border-gray-600 bg-side-bg px-2 py-1 text-xs text-white focus:border-blue-500 focus:outline-none"
                            />
                            <button
                              onClick={() => setSelectedDrug(null)}
                              className="text-right text-[10px] text-gray-400 transition-colors hover:text-red-400"
                            >
                              삭제
                            </button>
                          </div>
                        ) : (
                          <div className="border-t border-gray-800 px-2 py-2 text-center text-[11px] text-gray-500">
                            선택된 약품이 없습니다.
                          </div>
                        )}
                      </div>
                      <button
                        onClick={() => setDrugModalOpen(true)}
                        className="w-full px-2 py-1.5 rounded border border-dashed border-gray-600 text-xs text-gray-400 hover:border-blue-500 hover:text-blue-300 transition-colors text-left"
                        data-demo-id="clinic-drug-open"
                      >
                        + 약품 검색 (클릭하여 선택)
                      </button>
                    </div>

                    {/* 의사 소견 */}
                    <div className="flex flex-col gap-1">
                      <span className="text-[10px] text-gray-400">의사 소견 (선택)</span>
                      <textarea
                        value={doctorNotes}
                        onChange={(e) => setDoctorNotes(e.target.value)}
                        placeholder="소견을 입력하세요"
                        rows={1}
                        className="px-3 py-1.5 rounded bg-side-bg border border-gray-600 text-xs text-white focus:outline-none focus:border-blue-500 resize-none"
                      />
                    </div>

                    <Button
                      onClick={handleSavePrescription}
                      disabled={selectedKcds.length === 0 || !selectedDrug || isActionLoading}
                      className="py-1.5 text-xs w-full"
                      data-demo-id="clinic-save"
                    >
                      처방 저장
                    </Button>
                  </div>
                )}

                {/* PRESCRIBED: 처방 내용 + 진료 완료 */}
                {status === "PRESCRIBED" && prescription && (
                  <div className="flex flex-col gap-3">
                    <p className="text-[10px] text-blue-400 font-medium">처방 저장됨</p>
                    <PrescriptionSummary prescription={prescription} />
                    {isDoctor && (
                      <Button onClick={handleComplete} disabled={isActionLoading} className="py-2 text-xs w-full" data-demo-id="clinic-complete">
                        진료 완료
                      </Button>
                    )}
                    <Button
                      type="secondary"
                      onClick={handlePrintVisitSummary}
                      disabled={isActionLoading}
                      className="py-1.5 text-xs w-full"
                    >
                      진료요약 인쇄
                    </Button>
                  </div>
                )}

                {/* COMPLETED */}
                {status === "COMPLETED" && prescription && (
                  <div className="flex flex-col gap-3">
                    <p className="text-[10px] text-gray-400 font-medium">진료 완료</p>
                    <PrescriptionSummary prescription={prescription} />
                    <Button
                      type="secondary"
                      onClick={handlePrintVisitSummary}
                      disabled={isActionLoading}
                      className="py-1.5 text-xs w-full"
                    >
                      진료요약 인쇄
                    </Button>
                  </div>
                )}
              </div>
            </Card>
          )}

          {/* 진료정보 */}
          <Card title="진료정보" className="shrink-0" contentClassName="!p-2">
            <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
              <InfoItem label="접수번호" value={selectedVisit ? `V${String(selectedVisit.id).padStart(5, "0")}` : "-"} />
              <InfoItem label="환자번호" value={selectedPatient ? `P${String(selectedPatient.id).padStart(5, "0")}` : "-"} />
              <InfoItem label="접수시간" value={formatDateTime(selectedVisit?.visitDate)} />
              <InfoItem label="진료상태" value={selectedVisit ? STATUS_LABELS[selectedVisit.status] : "-"} />
              <InfoItem label="업로드 이미지" value={images.length > 0 ? `${images.length}장` : "-"} />
              <InfoItem label="분석 결과" value={analysis ? `${analysis.top5.length}개 후보` : "-"} />
            </div>
          </Card>
        </section>

      </div>
    </>
  );
}

function InfoItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-16 shrink-0 text-right text-[11px] text-gray-200">{label}</span>
      <span className="min-h-[24px] flex-1 rounded border border-gray-600 bg-side-bg px-2 py-1 text-xs text-gray-100">
        {value}
      </span>
    </div>
  );
}

function PrescriptionSummary({ prescription }: { prescription: import("../api/prescription").PrescriptionResponse }) {
  return (
    <div className="flex flex-col gap-2">
      {/* 상병코드 + 약품 */}
      <div className="rounded border border-gray-600 bg-side-bg p-3 flex flex-col gap-1.5">
        <div className="flex gap-2 text-xs">
          <span className="text-gray-400 w-16 shrink-0">상병코드</span>
          <div className="flex flex-col gap-0.5">
            {prescription.diseases.map(d => (
              <span key={d.kcdDiseaseId} className="text-white">
                {d.kcdCode} {d.kcdNameKr}
                {d.isPrimary && <span className="ml-1 text-[10px] text-yellow-400">주상병</span>}
              </span>
            ))}
          </div>
        </div>
        {prescription.details.map((d, i) => (
          <div key={i} className="flex gap-2 text-xs">
            <span className="text-gray-400 w-16 shrink-0">약품{i + 1}</span>
            <span className="text-white">
              {d.medicineName}{d.dosage ? ` / ${d.dosage}` : ""}{d.durationDays ? ` / ${d.durationDays}일` : ""}
            </span>
          </div>
        ))}
      </div>

      {/* 의사 소견 */}
      {prescription.doctorNotes && (
        <div className="rounded border border-gray-600 bg-side-bg px-3 py-2 flex flex-col gap-0.5">
          <span className="text-[10px] text-gray-400 font-medium">의사 소견</span>
          <p className="text-xs text-white leading-relaxed">{prescription.doctorNotes}</p>
        </div>
      )}

      {/* AI 처방 코멘트 */}
      {prescription.aiComment && (
        <div className="rounded border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-[10px] text-indigo-400 font-medium">
              AI 처방 코멘트{prescription.aiCommentEdited && <span className="ml-1 text-yellow-400">(수정됨)</span>}
            </span>
            {prescription.aiCommentGeneratedAt && (
              <span className="text-[10px] text-gray-500">
                생성 {formatDateTime(prescription.aiCommentGeneratedAt)}
              </span>
            )}
          </div>
          <p className="text-[11px] text-indigo-100 leading-relaxed whitespace-pre-line">
            {prescription.aiComment}
          </p>
          {prescription.aiCommentModel && (
            <p className="text-[10px] text-gray-500">{prescription.aiCommentModel}</p>
          )}
        </div>
      )}
    </div>
  );
}
