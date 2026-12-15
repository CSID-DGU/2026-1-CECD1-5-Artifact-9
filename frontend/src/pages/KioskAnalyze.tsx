import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { getErrorMessage, isConflict, isNotFound } from "../api/errors";
import type { AnalysisType } from "../api/analysis";
import { apiUrl } from "../api/base";
import { analyzeKioskSession, getKioskSession, requestKioskComment, type KioskSession, type PreliminaryAnalysis } from "../api/kiosk";
import { Card } from "../components/Card";
import { Button } from "../components/Button";
import { CropBoxes, CropGallery, HeatmapLegend } from "../components/HeatmapCrops";
import { LowConfidenceBanner } from "../components/LowConfidenceBanner";
import { PhotoCropEditor } from "../components/PhotoCropEditor";
import { formatConfidence } from "../utils/confidence";
import { detectPrintedPhotoInFile, FULL_FRAME, isFullFrame, type NormRect } from "../utils/printedPhotoCrop";
import { shrinkForUpload } from "../utils/uploadImage";
import { isDemoActive } from "../demo/demoMode";

// 데모(로그인 없이 체험)에서만 쓰는 사진 선택 창 — 업로드·촬영 대신 미리 골라 둔 사진을 고른다.
const DemoImagePicker = lazy(() => import("../demo/DemoImagePicker"));

const DISCLAIMER =
  "⚠️ 본 분석은 AI 보조 참고용이며 의학적 진단이 아닙니다. 결과가 정확하지 않을 수 있으며, 반드시 진료실에서 의사의 확인 진료와 처방을 받으셔야 합니다.";

/**
 * 결과 화면 상단용 축약 고지.
 *
 * 전체 문구를 위아래로 두 번 쓰면 같은 글이 반복돼 읽히지 않는다. 그렇다고 위쪽을 없애면,
 * 환자가 스크롤하기 전에 보는 것은 "악성 흑색종 99.2%" 같은 숫자뿐이다.
 * 그래서 위에는 숫자 옆에 붙는 한 줄, 아래 확인 버튼 앞에는 전체 문구를 둔다.
 */
const SHORT_DISCLAIMER = "⚠️ AI 보조 참고용 결과입니다 · 의학적 진단이 아닙니다";

const MIN_ANALYSIS_LOADING_MS = 1200;

/** 참고 소견 409(이전 사진의 소견을 아직 만드는 중) 때 다시 묻는 간격과 횟수 — 합쳐 20초쯤 기다린다. */
const COMMENT_RETRY_MS = 4000;
const COMMENT_MAX_TRIES = 6;

/**
 * 촬영 대상. 방문자가 고르는 것은 병명이 아니라 "무엇을 찍는가"다 — 그 답은 찍는 사람이 가장 잘 안다.
 * 대상마다 모델이 다르다(얼굴 → 안면부 6종, 점·병변 → 피부 병변 8종). 부스에서는 얼굴이 기본이다.
 * 얼굴은 셀카라 전면 카메라를, 점·병변은 다른 사람이 찍어 주기 쉬워 후면 카메라를 연다.
 */
const TARGETS: { type: AnalysisType; label: string; hint: string; guide: string; capture: "user" | "environment" }[] = [
  {
    type: "facial",
    label: "얼굴 피부",
    hint: "여드름·아토피 등",
    guide: "얼굴 정면이 화면을 가득 채우도록, 밝은 곳에서 찍어 주세요. 앞머리와 안경은 가능하면 걷어 주세요.",
    capture: "user",
  },
  {
    type: "skin_lesion",
    label: "점·피부 병변",
    hint: "점, 몸의 피부 병변",
    guide: "병변이 화면 가운데에 오도록 10~15cm 거리에서 초점을 맞춰 찍어 주세요.",
    capture: "environment",
  },
];

/**
 * QR로 진입한 환자 1명의 예비분석 화면. 경로의 토큰이 곧 대상 접수를 가리킨다.
 * 흐름: 세션 조회 → 본인 확인 → 사진 선택/촬영 → 분석 → 결과.
 */
export default function KioskAnalyze() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

  const [session, setSession] = useState<KioskSession | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  const [analysisType, setAnalysisType] = useState<AnalysisType>("facial");
  const target = TARGETS.find((t) => t.type === analysisType) ?? TARGETS[0];
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [gradcamLoading, setGradcamLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gradcamError, setGradcamError] = useState(false);
  const [result, setResult] = useState<PreliminaryAnalysis | null>(null);
  // 참고 소견은 결과보다 늦게 온다(LLM). 결과를 먼저 그리고 이 값이 채워지면 아래에 덧붙인다.
  const [comment, setComment] = useState<string | null>(null);
  const [commentLoading, setCommentLoading] = useState(false);
  const [imageViewMode, setImageViewMode] = useState<"heatmap" | "original">("heatmap");
  // 확대 히트맵 칸에 올린(누른) 번호 — 전체 히트맵의 같은 번호 상자를 노랗게 표시한다.
  const [activeCropRank, setActiveCropRank] = useState<number | null>(null);

  // 분석할 부분. 인쇄물을 찍으면 흰 여백·제목 글자·책상이 함께 들어와 결과를 흐린다 — 사진을 고르면 인쇄된 사진
  // 부분을 자동으로 잡고(utils/printedPhotoCrop.ts), 화면에서 상자를 손으로 고칠 수 있다. 그 부분만 잘라 올린다.
  const [photoSize, setPhotoSize] = useState<{ width: number; height: number } | null>(null);
  const [autoRect, setAutoRect] = useState<NormRect | null>(null);
  const [cropRect, setCropRect] = useState<NormRect>(FULL_FRAME);
  // 자동으로 찾는 동안(0.5초 안팎)은 분석하기를 잠근다 — 먼저 누르면 자르지 않은 사진이 올라간다.
  const [detecting, setDetecting] = useState(false);
  const cropSeq = useRef(0);
  // 실제로 올린(잘라 낸) 사진. 결과 화면의 '원본 이미지'와 확대 상자 번호는 이 그림 기준이다.
  const [analyzedUrl, setAnalyzedUrl] = useState<string | null>(null);
  const analyzedUrlRef = useRef<string | null>(null);

  // 촬영한 원본 사진의 blob URL. 결과 화면의 "원본 이미지" 토글이 이 값을 그대로 쓴다 —
  // 방금 올린 파일이라 서버에 다시 요청할 필요가 없고, 태블릿에는 JWT도 없다.
  // 교체·이탈 시 revoke 하지 않으면 재촬영을 반복하는 만큼 메모리에 쌓인다.
  const previewUrlRef = useRef<string | null>(null);

  useEffect(() => () => {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    if (analyzedUrlRef.current) URL.revokeObjectURL(analyzedUrlRef.current);
  }, []);

  const replaceAnalyzedUrl = (blob: Blob | null) => {
    if (analyzedUrlRef.current) URL.revokeObjectURL(analyzedUrlRef.current);
    analyzedUrlRef.current = blob ? URL.createObjectURL(blob) : null;
    setAnalyzedUrl(analyzedUrlRef.current);
  };

  // 잘못된 QR을 찍었거나 토큰이 만료된 경우를 촬영 전에 걸러낸다.
  useEffect(() => {
    if (!token) return;
    let cancelled = false;

    getKioskSession(token)
      .then((data) => {
        if (!cancelled) setSession(data);
      })
      .catch((error) => {
        if (cancelled) return;
        // 404만 "QR이 잘못됐다"는 뜻이다. 서버가 죽었거나 태블릿 와이파이가 끊긴 경우까지
        // 같은 문구를 띄우면, 환자는 멀쩡한 QR을 들고 접수처로 되돌아가게 된다.
        setSessionError(
          isNotFound(error)
            ? "유효하지 않은 QR 코드입니다. 접수처에 문의해 주세요."
            : `${getErrorMessage(error)} 문제가 계속되면 접수처에 문의해 주세요.`
        );
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  // 태블릿에는 JWT가 없다 — 히트맵도 QR 토큰 경로로만 받는다(서버가 gradcamUrl에 그 경로를 내려준다).
  // 폴백 URL도 visitId가 아니라 토큰으로 조립해야 한다. visitId는 순차 정수라 남의 접수에 닿는다.
  const gradcamImageUrl = result
    ? `${result.gradcamUrl ?? `/api/kiosk/session/${encodeURIComponent(token ?? "")}/heatmap`}?t=${encodeURIComponent(result.analyzedAt)}`
    : null;

  const [demoPickerOpen, setDemoPickerOpen] = useState(false);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => selectFile(e.target.files?.[0] ?? null);

  const selectFile = (selected: File | null) => {
    setFile(selected);
    setResult(null);
    setComment(null);
    setError(null);
    setGradcamError(false);
    setGradcamLoading(false);
    setImageViewMode("heatmap");
    setActiveCropRank(null);

    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    previewUrlRef.current = selected ? URL.createObjectURL(selected) : null;
    setPreviewUrl(previewUrlRef.current);

    // 분석할 부분 — 자동으로 찾는 동안은 전체 사진으로 둔다. 늦게 끝난 앞 사진의 결과는 버린다.
    replaceAnalyzedUrl(null);
    setPhotoSize(null);
    setAutoRect(null);
    setCropRect(FULL_FRAME);
    const seq = ++cropSeq.current;
    setDetecting(Boolean(selected));
    if (selected) {
      void detectPrintedPhotoInFile(selected).then((found) => {
        if (seq !== cropSeq.current) return;
        setDetecting(false);
        if (!found) return;
        setPhotoSize({ width: found.width, height: found.height });
        setAutoRect(found.rect);
        setCropRect(found.rect ?? FULL_FRAME);
      });
    }
  };

  const openGalleryPicker = () => {
    if (isDemoActive()) {
      setDemoPickerOpen(true);
      return;
    }
    if (galleryInputRef.current) {
      galleryInputRef.current.value = "";
      galleryInputRef.current.click();
    }
  };

  const openCameraPicker = () => {
    if (isDemoActive()) {
      setDemoPickerOpen(true);
      return;
    }
    if (cameraInputRef.current) {
      cameraInputRef.current.value = "";
      cameraInputRef.current.click();
    }
  };

  /**
   * 결과를 그린 뒤 참고 소견을 따로 받는다. 실패해도 결과 화면은 그대로 둔다 — 소견은 없어도 되는 정보다.
   *
   * 409 는 같은 접수의 이전 사진 소견을 서버가 아직 만들고 있다는 뜻이다(같은 QR 로 바로 다시 찍었거나, 다른 기기가
   * 같은 QR 을 찍었을 때). 그 소견은 서버가 저장하지 않고 버리므로, 끝날 때까지 몇 번 다시 물어 이 사진의 소견을 받는다.
   * 여기서 포기하면 이 사진의 소견은 끝내 만들어지지 않아 진료실 화면에도 비어 있다.
   */
  const loadComment = async (sessionToken: string) => {
    setCommentLoading(true);
    try {
      for (let attempt = 1; ; attempt++) {
        try {
          const data = await requestKioskComment(sessionToken);
          setComment(data.aiComment);
          return;
        } catch (err) {
          if (!isConflict(err) || attempt >= COMMENT_MAX_TRIES) {
            setComment(null);
            return;
          }
          await new Promise((resolve) => window.setTimeout(resolve, COMMENT_RETRY_MS));
        }
      }
    } finally {
      setCommentLoading(false);
    }
  };

  const handleAnalyze = async () => {
    if (!file || !token || loading) return;
    setLoading(true);
    setGradcamLoading(true);
    setGradcamError(false);
    setError(null);
    setComment(null);
    try {
      const upload = await shrinkForUpload(file, 2048, 0.9, isFullFrame(cropRect) ? undefined : cropRect);
      replaceAnalyzedUrl(upload);
      const [response] = await Promise.all([
        analyzeKioskSession(token, upload, analysisType),
        new Promise((resolve) => window.setTimeout(resolve, MIN_ANALYSIS_LOADING_MS)),
      ]);
      setResult(response);
      loadComment(token);
    } catch (err) {
      setError(getErrorMessage(err));
      setGradcamLoading(false);
    } finally {
      setLoading(false);
    }
  };

  // 공용 기기라 다음 방문자가 '뒤로 가기'로 앞사람의 이름·결과 화면에 돌아오지 못하게, 이 화면을 기록에서 지운다.
  const leaveToStart = () => {
    navigate("/kiosk", { replace: true });
  };

  const handleConfirm = () => {
    leaveToStart();
  };

  const renderLoadingOverlay = () => (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-950/70 px-4">
      <div className="w-full max-w-sm rounded-lg border border-blue-400/40 bg-gray-900 p-5 shadow-2xl">
        <div className="flex flex-col items-center gap-4 text-center">
          <div className="relative h-14 w-14">
            <div className="absolute inset-0 rounded-full border-4 border-blue-300/20" />
            <div className="absolute inset-0 animate-spin rounded-full border-4 border-transparent border-t-blue-300 border-r-blue-300" />
            <div className="absolute inset-3 rounded-full bg-blue-500/20" />
          </div>
          <div>
            <p className="text-base font-semibold text-white">AI 분석 및 히트맵 생성중...</p>
            <p className="mt-2 text-xs leading-relaxed text-gray-300">
              병변 후보를 계산하고, 모델이 주목한 영역을 시각화하고 있습니다.
            </p>
          </div>
        </div>
      </div>
    </div>
  );

  /** 헤더 + 중앙 정렬 레이아웃 — 확인/오류/분석 화면이 공유한다. */
  const renderShell = (children: React.ReactNode) => (
    <div className="min-h-screen bg-main-bg text-white text-sm font-medium font-sans flex flex-col">
      {loading && renderLoadingOverlay()}

      <header className="h-10 bg-blue-500 flex items-center px-4 shrink-0">
        <span className="text-blue-200 text-xs">AI 보조 진단 시스템 · 대기실 키오스크</span>
      </header>

      <main className="flex flex-1 justify-center p-4 overflow-y-auto">
        <div className="flex w-full max-w-md flex-col gap-2">{children}</div>
      </main>
    </div>
  );

  if (sessionError) {
    return renderShell(
      <Card title="확인 필요" contentClassName="!p-6">
        <div className="flex flex-col items-center gap-4 py-4 text-center">
          <div className="text-3xl">⚠️</div>
          <p className="text-sm font-semibold text-red-300">{sessionError}</p>
          <Button onClick={leaveToStart} className="w-full">
            처음으로
          </Button>
        </div>
      </Card>,
    );
  }

  if (!session) {
    return renderShell(
      <Card title="대기 화면" contentClassName="!p-6">
        <div className="flex flex-col items-center gap-3 py-6 text-center">
          <div className="h-10 w-10 animate-spin rounded-full border-4 border-gray-600 border-t-blue-500" />
          <p className="text-xs text-gray-400">접수 정보를 확인하는 중입니다...</p>
        </div>
      </Card>,
    );
  }

  if (!confirmed) {
    return renderShell(
      <Card title="본인 확인" contentClassName="!p-6">
        <div className="flex flex-col items-center gap-4 py-2 text-center">
          <div>
            <p className="text-xl font-bold text-white">{session.patientName} 님</p>
            <p className="mt-1 text-xs text-gray-400">접수번호 {session.receptionNumber}</p>
          </div>

          <p className="text-sm text-gray-200">본인이 맞으십니까?</p>

          {session.analyzed && (
            <p className="w-full rounded border border-yellow-500/40 bg-yellow-500/10 px-3 py-2 text-[11px] text-yellow-200">
              이미 예비 분석을 마친 접수입니다. 계속 진행하면 새로 촬영한 사진으로 결과를 다시 만듭니다.
            </p>
          )}

          <div className="flex w-full flex-col gap-2">
            <Button onClick={() => setConfirmed(true)} className="w-full" data-demo-id="kiosk-confirm">
              예, 시작하기
            </Button>
            <button
              type="button"
              onClick={leaveToStart}
              className="w-full rounded border border-gray-400 px-3 py-2 text-sm font-medium text-gray-200 transition hover:bg-gray-700 cursor-pointer"
            >
              아니오
            </button>
          </div>
        </div>
      </Card>,
    );
  }

  return renderShell(
    <>
      <p className="rounded border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-[11px] text-blue-100">
        {session.patientName} 님 · 접수번호 {session.receptionNumber}
      </p>
      <Card title="피부 사진 예비 분석" contentClassName="!p-3">
        <div className="flex flex-col gap-3">
          {/* 촬영 전에는 전체 문구를 띄운다. 결과 화면에서는 아래쪽 확인 버튼 앞에 같은 문구가
              다시 나오므로 여기서는 감춘다 — 한 화면에 똑같은 글이 두 번 있으면 둘 다 안 읽힌다. */}
          {!result && (
            <p className="rounded border border-yellow-500/40 bg-yellow-500/10 px-2 py-1.5 text-[11px] text-yellow-200">
              {DISCLAIMER}
            </p>
          )}

          {!result && (
            <div className="flex flex-col items-center gap-3">
              {/* 촬영 대상 고르기 — 고른 대상에 맞는 모델로 분석한다. 사진을 고른 뒤에 바꿔도 된다. */}
              <div className="grid w-full grid-cols-2 gap-2" role="radiogroup" aria-label="촬영 대상">
                {TARGETS.map((t) => (
                  <button
                    key={t.type}
                    type="button"
                    role="radio"
                    aria-checked={analysisType === t.type}
                    onClick={() => setAnalysisType(t.type)}
                    disabled={loading}
                    className={`rounded border px-3 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${
                      analysisType === t.type
                        ? "border-blue-400 bg-blue-500/20 text-white"
                        : "border-gray-600 bg-gray-900 text-gray-300 hover:bg-gray-800"
                    }`}
                  >
                    <span className="block text-sm font-semibold">{t.label}</span>
                    <span className="block text-[11px] text-gray-400">{t.hint}</span>
                  </button>
                ))}
              </div>
              <input
                ref={galleryInputRef}
                type="file"
                accept="image/*"
                onChange={handleFileChange}
                className="hidden"
              />
              <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture={target.capture}
                onChange={handleFileChange}
                className="hidden"
              />
              {demoPickerOpen && (
                <Suspense fallback={null}>
                  <DemoImagePicker
                    initialTask={analysisType}
                    lockTask
                    onClose={() => setDemoPickerOpen(false)}
                    onPick={(picked) => selectFile(picked)}
                  />
                </Suspense>
              )}
              <div className="grid w-full grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={openGalleryPicker}
                  disabled={loading}
                  className="rounded bg-blue-500 px-3 py-3 text-sm font-semibold text-white transition hover:bg-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
                  data-demo-id="kiosk-pick-file"
                >
                  파일 선택
                </button>
                <button
                  type="button"
                  onClick={openCameraPicker}
                  disabled={loading}
                  className="rounded bg-blue-500 px-3 py-3 text-sm font-semibold text-white transition hover:bg-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  사진 촬영
                </button>
              </div>
              {/* data-demo-id 는 사진을 골랐을 때만 붙는다 — 데모 가이드가 '분석하기' 차례인지 아는 표식이다. */}
              <p
                className="w-full rounded border border-gray-700 bg-gray-900 px-3 py-2 text-center text-[11px] text-gray-300"
                data-demo-id={file ? "kiosk-file-picked" : undefined}
              >
                {file ? file.name : "갤러리에서 선택하거나 카메라로 촬영해 주세요."}
              </p>
              <p className="text-center text-[11px] text-gray-400">{target.guide}</p>
              {previewUrl && (photoSize ? (
                <div className="flex w-full flex-col gap-2">
                  <PhotoCropEditor
                    src={previewUrl}
                    aspect={photoSize.width / photoSize.height}
                    rect={cropRect}
                    onChange={setCropRect}
                    disabled={loading}
                  />
                  <p className="text-center text-[11px] leading-relaxed text-gray-300">
                    {autoRect
                      ? "인쇄물의 흰 여백·글자를 빼고 사진 부분만 자동으로 맞췄습니다. 밝은 상자 안만 분석합니다."
                      : "흰 여백이나 배경이 들어갔다면 상자를 사진(피부) 부분에 맞춰 주세요. 밝은 상자 안만 분석합니다."}
                    <br />
                    모서리·변의 점을 끌면 크기가, 상자 안을 끌면 위치가 바뀝니다.
                  </p>
                  <div className={`grid gap-2 ${autoRect ? "grid-cols-2" : "grid-cols-1"}`}>
                    {autoRect && (
                      <button
                        type="button"
                        onClick={() => setCropRect(autoRect)}
                        disabled={loading}
                        className="rounded border border-sky-400/60 px-3 py-2 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/10 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        자동 맞춤
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setCropRect(FULL_FRAME)}
                      disabled={loading || isFullFrame(cropRect)}
                      className="rounded border border-gray-500 px-3 py-2 text-xs font-semibold text-gray-200 transition hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      전체 사진
                    </button>
                  </div>
                </div>
              ) : (
                <div className="w-full rounded border border-gray-700 bg-gray-900 overflow-hidden">
                  <img src={previewUrl} alt="선택한 사진 미리보기" className="max-h-64 w-full object-contain" />
                </div>
              ))}
              <Button
                onClick={handleAnalyze}
                disabled={!file || loading || detecting}
                className="w-full"
                data-demo-id="kiosk-analyze"
              >
                {loading ? "분석 및 히트맵 생성 중..." : detecting ? "사진 확인 중..." : "분석하기"}
              </Button>
              {loading && (
                <div className="flex w-full items-center gap-2 rounded border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-[11px] text-blue-100">
                  <div className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-blue-200/30 border-t-blue-200" />
                  <span>AI가 후보 질환을 분석하고 히트맵 이미지를 생성하는 중입니다.</span>
                </div>
              )}
              {error && <p className="text-xs text-red-400">{error}</p>}
            </div>
          )}

          {result && (
            <div className="flex flex-col gap-2">
              <LowConfidenceBanner caution={result.caution} />

              {result.topK[0] && (
                <div className="rounded border border-blue-500/30 bg-blue-500/10 p-2">
                  <p className="text-xs text-gray-300">
                    Top 1 · {TARGETS.find((t) => t.type === (result.analysisType ?? "skin_lesion"))?.label ?? "피부 사진"}
                  </p>
                  <p className="mt-0.5 text-sm font-semibold text-white">
                    {result.topK[0].diseaseNameKo} ({result.topK[0].diseaseCode})
                  </p>
                  <p className="mt-0.5 text-xs text-blue-100">
                    신뢰도 {formatConfidence(result.topK[0].confidence)}
                  </p>
                  {/* 확대해서 다시 본 결과라는 사실과 처음 사진만 본 답을 환자에게도 숨기지 않는다.
                      진료실 화면과 같은 사실을 보여 줘야 의사와 환자가 같은 이야기를 한다. */}
                  {result.fullImageTop1 && (
                    <p className="mt-1 text-[11px] leading-snug text-amber-200">
                      처음 사진만으로는 {result.fullImageTop1.diseaseNameKo} {formatConfidence(result.fullImageTop1.confidence)}
                      로 판단이 어려워, AI가 주목한 부위를 확대해 함께 보고 다시 판단했습니다.
                      {result.topK[0] && result.fullImageTop1.diseaseCode !== result.topK[0].diseaseCode
                        && " 그래서 가장 가능성이 높은 결과가 바뀌었고, 아래 히트맵도 바뀐 결과를 기준으로 다시 그렸습니다."}
                    </p>
                  )}
                </div>
              )}

              {/* 안면부 모델은 실제 사진에서 1순위가 넷 중 하나꼴로만 맞고, 확신 정도도 믿을 만하지 않다
                  (fastapi/tests/baselines/README.md ④). "확신 낮음"이 안 붙어도 같으므로 결과마다 붙인다. */}
              {result.analysisType === "facial" && (
                <p className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px] leading-relaxed text-amber-100">
                  얼굴 사진 분석은 아직 실제 사진에서 정확도가 낮습니다. 1순위 하나보다 아래 상위 후보를 함께 참고하시고,
                  반드시 진료에서 확인해 주세요.
                </p>
              )}

              <p className="text-[11px] leading-relaxed text-yellow-200/90">{SHORT_DISCLAIMER}</p>

              {/* 원본 사진 / 히트맵 토글 — 진료실 화면과 같은 방식이다.
                  <img> 태그를 하나만 두고 src만 바꾼다: 태그가 유지되므로 전환할 때 컨테이너
                  높이가 튀지 않는다. 히트맵만 보여주면 환자는 빨간 얼룩이 자기 피부의 어디인지
                  알 수 없어서, 원본과 번갈아 봐야 비로소 위치가 읽힌다. */}
              {(() => {
                const showHeatmap = imageViewMode === "heatmap" && !gradcamError;
                // 원본은 실제로 분석한(잘라 낸) 사진이다 — 히트맵·확대 상자와 같은 그림이어야 위치가 맞는다.
                const displayUrl = showHeatmap ? gradcamImageUrl : (analyzedUrl ?? previewUrl);
                // 구버전 백엔드는 필드가 없고, 확대 보기가 없는 분석은 빈 배열이다 — 둘 다 전처럼 전체 히트맵만 보인다.
                const crops = result.heatmapCrops ?? [];

                return (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-gray-400">
                        {showHeatmap
                          ? "AI 병변 분석 히트맵"
                          : isFullFrame(cropRect) ? "촬영한 원본 사진" : "분석한 부분(촬영 사진에서 잘라 냄)"}
                      </span>
                      {/* 히트맵이 아직 안 왔거나 실패했으면 전환할 대상이 없으니 버튼도 내보내지 않는다. */}
                      {gradcamImageUrl && !gradcamError && !gradcamLoading && (
                        <button
                          type="button"
                          onClick={() => setImageViewMode(showHeatmap ? "original" : "heatmap")}
                          className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                            showHeatmap
                              ? "bg-orange-600 text-white hover:bg-orange-500"
                              : "bg-gray-700 text-gray-200 hover:bg-gray-600"
                          }`}
                        >
                          {showHeatmap ? "원본 이미지" : "히트맵 보기"}
                        </button>
                      )}
                    </div>

                    <div className="relative min-h-40 rounded border border-gray-700 bg-gray-900 overflow-hidden">
                      {gradcamLoading && (
                        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-gray-950/80 text-xs text-gray-200">
                          <div className="h-6 w-6 animate-spin rounded-full border-2 border-gray-500 border-t-blue-300" />
                          <span>히트맵 이미지 생성중...</span>
                          <span className="text-[10px] text-gray-500">AI가 주목한 병변 영역을 불러오고 있습니다.</span>
                        </div>
                      )}
                      {displayUrl && (
                        // 상자 좌표가 이미지 크기에 대한 비율이라, 이 relative 상자가 이미지와 같은 크기여야 한다
                        // (바깥 상자는 아래 범례·안내 문구까지 품고 있어 높이가 다르다).
                        <div className="relative">
                          <img
                            src={apiUrl(displayUrl)}
                            alt={showHeatmap ? "AI 판단 근거 히트맵" : "촬영한 원본 사진"}
                            className={`w-full ${gradcamLoading ? "opacity-0" : "opacity-100"}`}
                            style={{ display: "block", transition: "opacity 0.15s ease" }}
                            onLoad={() => setGradcamLoading(false)}
                            onError={() => {
                              setGradcamLoading(false);
                              // 원본은 방금 고른 파일의 blob이라 실패할 일이 없다 → 실패했다면 히트맵 쪽이다.
                              if (showHeatmap) setGradcamError(true);
                            }}
                          />
                          {showHeatmap && !gradcamLoading && <CropBoxes crops={crops} activeRank={activeCropRank} />}
                        </div>
                      )}
                      {showHeatmap && !gradcamLoading && (
                        <HeatmapLegend hasCrops={crops.length > 0} heatmapStyle={result.heatmapStyle ?? null} />
                      )}
                      {gradcamError && (
                        <p className="px-2 py-1 text-[11px] text-yellow-200">
                          히트맵 이미지를 불러오지 못해 촬영한 원본 사진만 표시합니다. 분석 결과는 아래 표를 확인해 주세요.
                        </p>
                      )}
                      <div className="absolute left-2 top-2 z-20 rounded bg-gray-950/80 px-2 py-1 text-[10px] text-gray-300">
                        {showHeatmap ? "히트맵" : "원본"}
                      </div>
                    </div>

                    {/* 태블릿에는 JWT 가 없다 — 확대 히트맵도 서버가 내려준 토큰 경로를 일반 <img> 로 받는다. */}
                    {showHeatmap && !gradcamLoading && crops.length > 0 && (
                      <CropGallery
                        crops={crops}
                        cacheKey={result.analyzedAt}
                        activeRank={activeCropRank}
                        onActiveChange={setActiveCropRank}
                        authed={false}
                      />
                    )}
                  </div>
                );
              })()}

              <div className="border border-gray-700 rounded overflow-hidden">
                <div className="grid grid-cols-[34px_72px_1fr_64px] bg-gray-950 px-2 py-1.5 text-[10px] font-semibold text-gray-400">
                  <span>순위</span><span>상병코드</span><span>상병명</span><span className="text-right">신뢰도</span>
                </div>
                {result.topK.map((item, idx) => (
                  <div key={item.diseaseCode} className="grid grid-cols-[34px_72px_1fr_64px] items-center border-t border-gray-800 px-2 py-1.5 text-xs">
                    <span className="text-gray-400">{idx + 1}</span>
                    {/* 72px 칸에 inflammatory(12자)가 넘쳐 옆 칸 병명과 겹쳤다 — 자르고 전체 코드는 title 로 */}
                    <span className="truncate font-mono text-blue-300" title={item.diseaseCode}>{item.diseaseCode}</span>
                    <span className="text-white">{item.diseaseNameKo}</span>
                    <span className="text-right text-gray-200">{formatConfidence(item.confidence)}</span>
                  </div>
                ))}
              </div>

              {/* 참고 소견은 결과보다 늦게 온다 — 오는 동안 자리만 잡아 두고, 실패하면 아무것도 보이지 않는다. */}
              {commentLoading && (
                <div className="flex items-center gap-2 rounded bg-gray-800 p-2 text-xs text-gray-400">
                  <div className="h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-gray-500 border-t-blue-300" />
                  <span>AI 참고 소견을 작성하고 있습니다...</span>
                </div>
              )}
              {!commentLoading && comment && (
                <div className="rounded bg-gray-800 p-2 text-xs text-gray-200 leading-relaxed whitespace-pre-line">
                  {comment}
                </div>
              )}

              <p className="rounded border border-yellow-500/40 bg-yellow-500/10 px-2 py-1.5 text-[11px] text-yellow-200">
                {DISCLAIMER}
              </p>

              <Button onClick={handleConfirm} className="w-full">
                확인
              </Button>
            </div>
          )}
        </div>
      </Card>
    </>,
  );
}
