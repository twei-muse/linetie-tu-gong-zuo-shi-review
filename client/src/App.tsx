import { useEffect, useRef, useState, type CSSProperties, type DragEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, fileToBase64 } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();
import {
  buildApng,
  buildStaticPng,
  buildStaticStickerPng,
  ZipBuilder,
  downloadBlob,
  formatBytes,
  headerDimensions,
  MAX_UPLOAD_BYTES,
  parseCalibratedMsPerFrame,
  type AnimType,
} from "./apng";
import {
  BG_TOLERANCE_DEFAULT,
  BG_TOLERANCE_MAX,
  BG_TOLERANCE_MIN,
  imageUrlToCanvas,
  removalUsable,
  removeBackgroundFromUrl,
  removeBackgroundPixels,
} from "./removebg";

type Project = ApiResponse<typeof api, "listProjects">["projects"][number];
type ProjectDetail = NonNullable<ApiResponse<typeof api, "getProject">["project"]>;
type Sticker = ApiResponse<typeof api, "getProject">["stickers"][number];
type Status = Project["status"];
type Kind = Project["kind"];
type Checks = Sticker["checks"];
type Submission = ProjectDetail["submission"];

const STATUS_LABELS: Record<Status, string> = {
  planning: "規劃中",
  drawing: "生圖中",
  animating: "動畫製作中",
  ready: "待送審",
  submitted: "已送審",
  published: "已上架",
};
const ANIM_LABELS: Record<AnimType, string> = {
  bounce: "上下跳",
  sway: "左右搖",
  pulse: "放大縮小",
  slide: "左右移動",
  spin: "旋轉擺動",
};
const CHECK_LABELS: { key: keyof Checks; label: string }[] = [
  { key: "phraseFinal", label: "台詞定稿" },
  { key: "drawn", label: "生圖完成" },
  { key: "textChecked", label: "文字檢查通過" },
  { key: "animated", label: "動畫完成" },
  { key: "specChecked", label: "規格檢查通過" },
];
const SUBMISSION_LABELS: { key: keyof Submission; label: string }[] = [
  { key: "allImages", label: "全部圖片齊全" },
  { key: "textChecked", label: "文字檢查完成" },
  { key: "mainTab", label: "主圖／標籤圖已選" },
  { key: "aiDeclared", label: "AI 使用已誠實申報" },
  { key: "titleReady", label: "標題與說明已準備" },
  { key: "priceReady", label: "售價已決定" },
];
const KIND_LABELS: Record<Kind, string> = { static: "靜態", animated: "動態" };
const GUIDELINE_URLS: Record<Kind, string> = {
  static: "https://creator.line.me/zh-hant/guideline/sticker/",
  animated: "https://creator.line.me/zh-hant/guideline/animationsticker/",
};
const STATIC_CHECK_LABELS: { key: keyof Checks; label: string }[] = [
  { key: "phraseFinal", label: "台詞定稿" },
  { key: "drawn", label: "生圖完成" },
  { key: "textChecked", label: "文字檢查通過" },
  { key: "animated", label: "背景透明確認" },
  { key: "specChecked", label: "規格檢查通過" },
];
function checkLabels(kind: Kind) {
  return kind === "static" ? STATIC_CHECK_LABELS : CHECK_LABELS;
}
const ONE_MB = 1024 * 1024;

function buildPrompt(project: ProjectDetail, sticker: Sticker): string {
  const lines = [
    `請畫一張 LINE ${project.kind === "static" ? "靜態" : "動態"}貼圖用的靜態圖，角色設定：${project.character || "（請先在專案設定填角色設定）"}`,
    `畫風：${project.style || "粗黑框線、平塗上色、表情誇張可愛"}`,
    `這一格的台詞：「${sticker.phrase || "（未填台詞）"}」，表情／動作：${sticker.expression || "配合台詞的自然表情與動作"}`,
    "要求：",
    "- 每張的角色長相、服裝、配色都要一致，不要換造型",
    "- 台詞文字和圖畫在同一張圖裡，繁體中文，每個字都要寫正確、清楚好讀",
    `- 背景：單一純色（純洋紅 #FF00FF；角色本身有粉紅／洋紅色時改純綠 #00FF00）填滿整個背景，無漸層、無陰影、無場景；角色與文字完整在畫面內、不貼邊，${project.kind === "static" ? "四周留約 10px 以上留白" : "四周留空間給動畫位移"}，上傳回工作室後用「去背」轉成透明`,
    "- 角色、服裝、文字不要用背景那個純色，避免去背時被一起去掉",
    "- 不要多餘文字、不要浮水印、不要簽名、不要邊框裝飾",
  ];
  return lines.join("\n");
}

function animStyle(sticker: Sticker, playing: boolean): CSSProperties {
  const k = sticker.intensity / 5;
  // LT-04: shrink the preview box by the same worst-case motion extents
  // the exporter reserves, so intensity 10 never clips in preview either.
  let widthFactor = 1;
  let heightFactor = 1;
  switch (sticker.animType) {
    case "bounce":
      heightFactor = 1 + (16 * k) / 270;
      break;
    case "slide":
      widthFactor = 1 + (40 * k) / 320;
      break;
    case "pulse":
      widthFactor = heightFactor = 1 + 0.07 * k;
      break;
    case "sway":
      widthFactor = heightFactor = 1 + 0.1 * k;
      break;
    case "spin":
      widthFactor = heightFactor = 1 + 0.25 * k;
      break;
  }
  const scaleTo = 1 + (sticker.animType === "spin" ? 0.03 : 0.07) * k;
  return {
    animationName: `sticker-${sticker.animType}`,
    animationDuration: `${sticker.seconds}s`,
    animationTimingFunction: "linear",
    // LT-08: finite loops exactly like the exported APNG, then rest at t=0.
    animationIterationCount: sticker.loops,
    ["--amp-x" as string]: `${6.25 * k}cqw`,
    ["--amp-y" as string]: `${(sticker.animType === "spin" ? 1.875 : 5) * k}cqw`,
    ["--deg" as string]: `${(sticker.animType === "spin" ? 16 : 7) * k}deg`,
    ["--scale-to" as string]: `${scaleTo}`,
    ["--scale-from" as string]: `${2 - scaleTo}`,
    animationPlayState: playing ? "running" : "paused",
    maxWidth: `${84 / widthFactor}%`,
    maxHeight: `${86 / heightFactor}%`,
  } as CSSProperties;
}

type PreviewBg = "checker" | "light" | "dark";
function bgClass(bg: PreviewBg): string {
  if (bg === "checker") return "checkerboard";
  if (bg === "light") return "bg-[#f7faf7]";
  return "bg-[#1c2620]";
}

async function fileToUpload(file: File) {
  // W-LT8-02: reject over-cap files before reading anything, on every
  // path that reaches here (the upload mutation checks too).
  if (file.size > MAX_UPLOAD_BYTES) throw new Error("圖片超過 12MB，請先壓縮");
  const header = await headerDimensions(file);
  if (header && header.width * header.height > 25_000_000) {
    throw new Error(`圖片 ${header.width}×${header.height} 像素太大（上限 2500 萬像素），請縮小後再上傳`);
  }
  const bitmap = await createImageBitmap(file).catch(() => null);
  let width = bitmap?.width ?? 0;
  let height = bitmap?.height ?? 0;
  bitmap?.close();
  if (!bitmap) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = url;
      });
      width = img.naturalWidth;
      height = img.naturalHeight;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  if (!width || !height) throw new Error("無法讀取圖片尺寸，檔案可能已損壞");
  // W-LT7-01: the EXIF width/height swap is allowed only for a real
  // (magic-byte sniffed) JPEG, exactly as the server enforces; PNG/WebP
  // must match the header dimensions exactly, so the client never
  // passes a file the server will reject.
  const exactDims = header !== null && header.width === width && header.height === height;
  const swappedDims =
    header !== null &&
    header.format === "jpeg" &&
    header.width === height &&
    header.height === width;
  if (header && !exactDims && !swappedDims) {
    throw new Error("圖片檔頭尺寸與實際解碼不一致，檔案可能已損壞");
  }
  if (width * height > 25_000_000) {
    throw new Error(`圖片 ${width}×${height} 像素太大（上限 2500 萬像素），請縮小後再上傳`);
  }
  const { dataBase64 } = await fileToBase64(file);
  return { dataBase64, width, height };
}

export function App() {
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<number | null>(() => {
    const saved = Number(localStorage.getItem("sticker-studio-project"));
    return Number.isFinite(saved) && saved > 0 ? saved : null;
  });
  const [tab, setTab] = useState<"stickers" | "prompts" | "export" | "settings">("stickers");
  const [toast, setToast] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editingSlot, setEditingSlot] = useState<number | null>(null);
  const [previewBg, setPreviewBg] = useState<PreviewBg>("checker");

  const projectsQuery = useQuery({ queryKey: ["projects"], queryFn: () => api.listProjects({}) });
  const projects = projectsQuery.data?.projects ?? [];
  const canWrite = projectsQuery.data?.canWrite ?? false;
  const cleanupPending = projectsQuery.data?.cleanupPending ?? 0;
  const activeId = selectedId && projects.some((p) => p.id === selectedId) ? selectedId : (projects[0]?.id ?? null);

  const detailQuery = useQuery({
    queryKey: ["project", activeId],
    queryFn: () => api.getProject({ id: activeId ?? 0 }),
    enabled: activeId !== null,
  });
  const project = detailQuery.data?.project ?? null;
  const stickers = detailQuery.data?.stickers ?? [];

  useEffect(() => {
    if (activeId) localStorage.setItem("sticker-studio-project", String(activeId));
  }, [activeId]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 3200);
    return () => clearTimeout(timer);
  }, [toast]);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["projects"] });
    void queryClient.invalidateQueries({ queryKey: ["project"] });
  };

  const uploadMutation = useMutation({
    mutationFn: async ({ stickerId, file }: { stickerId: number; file: File }) => {
      if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
        throw new Error("只接受 PNG、JPG 或 WebP 圖片");
      }
      if (file.size > MAX_UPLOAD_BYTES) throw new Error("圖片超過 12MB，請先壓縮");
      const { dataBase64, width, height } = await fileToUpload(file);
      return api.uploadImage({
        stickerId,
        dataBase64,
        mimeType: file.type as "image/png" | "image/jpeg" | "image/webp",
        name: file.name || "貼上的圖片.png",
        width,
        height,
      });
    },
    onSuccess: (_data, vars) => {
      invalidate();
      setToast(
        vars.file.type === "image/png"
          ? "圖片已上傳"
          : "圖片已上傳，匯出會轉成 PNG；透明背景建議用 PNG 原圖",
      );
    },
    onError: (error) => setToast(error instanceof Error ? error.message : "上傳失敗"),
  });

  const handleFiles = (stickerId: number, files: FileList | File[]) => {
    if (!canWrite) {
      setToast("唯讀權限不能上傳圖片");
      return;
    }
    const file = Array.from(files).find((f) => f.type.startsWith("image/"));
    if (!file) {
      setToast("沒有找到圖片檔案，請選 PNG／JPG／WebP");
      return;
    }
    uploadMutation.mutate({ stickerId, file });
  };

  const saveProjectMutation = useMutation({
    mutationFn: (args: Parameters<typeof api.updateProject>[0]) => api.updateProject(args),
    onSuccess: invalidate,
    onError: (error) => setToast(error instanceof Error ? error.message : "儲存失敗"),
  });

  const saveProject = (
    patch: Partial<Omit<ProjectDetail, "id" | "createdAt" | "updatedAt" | "stickerCount">>,
    onSuccess?: () => void,
  ) => {
    if (!project) return;
    saveProjectMutation.mutate(
      {
      id: project.id,
      title: patch.title ?? project.title,
      character: patch.character ?? project.character,
      style: patch.style ?? project.style,
      kind: patch.kind ?? project.kind,
      status: patch.status ?? project.status,
      mainSlot: patch.mainSlot !== undefined ? patch.mainSlot : project.mainSlot,
      tabSlot: patch.tabSlot !== undefined ? patch.tabSlot : project.tabSlot,
      submission: patch.submission ?? project.submission,
        expectedUpdatedAt: project.updatedAt,
      },
      { onSuccess: () => onSuccess?.() },
    );
  };

  const imagesDone = stickers.filter((s) => s.imageUrl).length;
  const checksDone = stickers.reduce(
    (sum, s) => sum + CHECK_LABELS.filter((c) => s.checks[c.key]).length,
    0,
  );
  const checksTotal = stickers.length * CHECK_LABELS.length;
  const editing = editingSlot !== null ? stickers.find((s) => s.slot === editingSlot) : undefined;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <div className="mx-auto flex max-w-7xl gap-5 px-3 pb-28 pt-3 sm:px-5 lg:pb-10">
        {/* Desktop project rail */}
        <aside className="sticky top-3 hidden h-fit w-64 shrink-0 lg:block" aria-label="專案列表">
          <ProjectRail
            canWrite={canWrite}
            projects={projects}
            activeId={activeId}
            onSelect={(id) => {
              setSelectedId(id);
              setTab("stickers");
            }}
            onCreate={() => setShowCreate(true)}
          />
        </aside>

        <main className="min-w-0 flex-1">
          {/* Mobile project picker */}
          <div className="mb-3 flex items-center gap-2 lg:hidden">
            <label className="sr-only" htmlFor="project-picker">選擇專案</label>
            <select
              id="project-picker"
              className="min-w-0 flex-1 rounded-xl border-2 border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-bold"
              value={activeId ?? ""}
              onChange={(e) => {
                setSelectedId(Number(e.target.value));
                setTab("stickers");
              }}
            >
              {projects.length === 0 && <option value="">還沒有專案</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}（{STATUS_LABELS[p.status]}）
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setShowCreate(true)}
              disabled={!canWrite}
              className="shrink-0 rounded-xl bg-[var(--accent)] px-4 py-2 font-bold text-[var(--on-accent)] disabled:opacity-50"
            >
              ＋ 新專案
            </button>
          </div>

          {projectsQuery.isPending && <p className="py-16 text-center text-[var(--dim)]">載入中…</p>}
          {projectsQuery.error && (
            <p className="py-16 text-center text-[var(--coral)]">載入失敗，請重新整理再試。</p>
          )}

          {!projectsQuery.isPending && projects.length === 0 && (
            <section className="rounded-3xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-12 text-center">
              <p className="text-5xl" aria-hidden="true">💬</p>
              <h1 className="mt-4 text-2xl font-black">做一組 LINE 貼圖</h1>
              <p className="mx-auto mt-2 max-w-md text-[var(--dim)]">
                先定台詞和角色設定，在聊天裡把參考照片傳給助理，助理用參考圖生成後
                直接填入各格；你逐張檢查文字、去背，
                最後補主圖、標籤圖打包 ZIP 送審。預設靜態貼圖（不要動畫），專案頁可切換動態 APNG。
              </p>
              <button
                type="button"
                onClick={() => setShowCreate(true)}
                disabled={!canWrite}
                className="mt-6 rounded-2xl bg-[var(--accent)] px-6 py-3 text-lg font-black text-[var(--on-accent)] disabled:opacity-50"
              >
                建立第一個專案
              </button>
              {!canWrite && (
                <p className="mt-3 font-bold text-[var(--dim)]">
                  你目前是唯讀權限，可以瀏覽與匯出下載，但不能新增、修改或刪除。
                </p>
              )}
            </section>
          )}

          {project && (
            <>
              <header className="rounded-3xl bg-[var(--surface)] p-4 shadow-sm sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h1 className="min-w-0 break-words text-2xl font-black">{project.title}</h1>
                    <p className="mt-1 min-w-0 break-words text-sm text-[var(--dim)]">
                      {project.stickerCount} 張{KIND_LABELS[project.kind]}貼圖・{STATUS_LABELS[project.status]}
                      {project.character ? `・${project.character}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2" role="group" aria-label="貼圖類型">
                    {(["static", "animated"] as const).map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        aria-pressed={project.kind === kind}
                        disabled={!canWrite || project.kind === kind}
                        onClick={() => saveProject({ kind }, () => setToast(kind === "static" ? "已切換為靜態貼圖（不要動畫）" : "已切換為動態貼圖（APNG）"))}
                        className={`rounded-full px-3 py-1 text-sm font-black disabled:opacity-100 ${
                          project.kind === kind
                            ? "bg-[var(--accent)] text-[var(--on-accent)]"
                            : "bg-[var(--surface-alt)] text-[var(--dim)]"
                        }`}
                      >
                        {KIND_LABELS[kind]}貼圖
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-2" role="group" aria-label="預覽背景">
                    {(
                      [
                        ["checker", "棋盤格"],
                        ["light", "淺色"],
                        ["dark", "深色"],
                      ] as [PreviewBg, string][]
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={previewBg === value}
                        onClick={() => setPreviewBg(value)}
                        className={`rounded-full px-3 py-1 text-sm font-bold ${
                          previewBg === value
                            ? "bg-[var(--accent)] text-[var(--on-accent)]"
                            : "bg-[var(--surface-alt)] text-[var(--dim)]"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
                  <ProgressBar label={`圖片 ${imagesDone}/${stickers.length}`} value={stickers.length ? imagesDone / stickers.length : 0} />
                  <ProgressBar label={`檢查 ${checksDone}/${checksTotal}`} value={checksTotal ? checksDone / checksTotal : 0} />
                </div>
                <ol className="mt-4 hidden flex-wrap gap-x-4 gap-y-1 text-sm text-[var(--dim)] md:flex">
                  <li>1 定台詞與角色</li>
                  <li>2 聊天傳參考照片給助理，助理生成填入各格</li>
                  <li>3 檢查文字、去背{project.kind === "animated" ? "、做 APNG 動畫" : "（靜態，不做動畫）"}</li>
                  <li>4 主圖＋標籤圖打包 ZIP 送審（AI 使用要申報）</li>
                </ol>
              </header>

              {!canWrite && (
                <p className="mt-3 rounded-2xl bg-[var(--surface)] px-4 py-2.5 font-bold text-[var(--dim)]">
                  你目前是唯讀權限，可以瀏覽與匯出下載，但不能新增、修改或刪除。
                </p>
              )}
              {cleanupPending > 0 && (
                <p className="mt-3 rounded-2xl bg-[var(--surface)] px-4 py-2.5 font-bold text-[var(--dim)]">
                  有 {cleanupPending} 個舊圖片檔案待清理，系統會自動重試，不影響使用。
                </p>
              )}
              {/* Desktop tabs */}
              <nav className="mt-4 hidden gap-2 lg:flex" aria-label="工作室分頁">
                <TabButtons tab={tab} setTab={setTab} />
              </nav>

              <div className="mt-4">
                {tab === "stickers" && (
                  <>
                    <ReferencePanel
                      key={project.id}
                      canWrite={canWrite}
                      project={project}
                      stickers={stickers}
                      notify={setToast}
                      invalidate={invalidate}
                    />
                    <StickerGrid
                    kind={project.kind}
                    stickers={stickers}
                    previewBg={previewBg}
                      onEdit={setEditingSlot}
                      onDropFiles={handleFiles}
                    />
                  </>
                )}
                {tab === "prompts" && (
                  <PromptTab project={project} stickers={stickers} notify={setToast} />
                )}
                {tab === "export" && (
                  <ExportTab
                    key={project.id}
                    canWrite={canWrite}
                    project={project}
                    stickers={stickers}
                    previewBg={previewBg}
                    saveProject={saveProject}
                    notify={setToast}
                  />
                )}
                {tab === "settings" && (
                  <SettingsTab
                    key={project.id}
                    canWrite={canWrite}
                    project={project}
                    saveProject={saveProject}
                    notify={setToast}
                    invalidate={invalidate}
                    onDeleted={() => {
                      setSelectedId(null);
                      setTab("stickers");
                    }}
                  />
                )}
              </div>
            </>
          )}
        </main>
      </div>

      {/* Mobile bottom tabs */}
      {project && (
        <nav
          className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--surface)] pb-safe lg:hidden"
          aria-label="工作室分頁"
        >
          <div className="grid grid-cols-4">
            <TabButtons tab={tab} setTab={setTab} mobile />
          </div>
        </nav>
      )}

      {showCreate && (
        <CreateProjectModal
          onClose={() => setShowCreate(false)}
          onCreated={(id) => {
            setShowCreate(false);
            setSelectedId(id);
            setTab("stickers");
            invalidate();
            setToast("專案已建立，台詞已預填好");
          }}
          notify={setToast}
        />
      )}

      {project && editing && (
        <StickerEditor
          key={editing.id}
          canWrite={canWrite}
          project={project}
          sticker={editing}
          previewBg={previewBg}
          onClose={() => setEditingSlot(null)}
          onDropFiles={handleFiles}
          notify={setToast}
          invalidate={invalidate}
          uploading={uploadMutation.isPending}
        />
      )}

      {toast && (
        <div
          role="status"
          className="fixed inset-x-4 bottom-24 z-50 mx-auto max-w-md break-words rounded-2xl bg-[var(--text)] px-4 py-3 text-center font-bold text-[var(--bg)] shadow-lg lg:bottom-8"
        >
          {toast}
        </div>
      )}
    </div>
  );
}

function ProgressBar({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <div className="mb-1 flex justify-between font-bold">
        <span>{label}</span>
        <span>{Math.round(value * 100)}%</span>
      </div>
      <div className="h-2.5 overflow-hidden rounded-full bg-[var(--surface-alt)]">
        <div
          className="h-full rounded-full bg-[var(--accent)] transition-all"
          style={{ width: `${Math.round(value * 100)}%` }}
        />
      </div>
    </div>
  );
}

function TabButtons({
  tab,
  setTab,
  mobile = false,
}: {
  tab: string;
  setTab: (t: "stickers" | "prompts" | "export" | "settings") => void;
  mobile?: boolean;
}) {
  const tabs = [
    ["stickers", "貼圖格"],
    ["prompts", "生圖提示詞"],
    ["export", "匯出送審"],
    ["settings", "專案設定"],
  ] as const;
  return (
    <>
      {tabs.map(([value, label]) => (
        <button
          key={value}
          type="button"
          aria-pressed={tab === value}
          onClick={() => setTab(value)}
          className={
            mobile
              ? `py-3 text-sm font-black ${tab === value ? "text-[var(--accent-deep)]" : "text-[var(--dim)]"}`
              : `rounded-full px-5 py-2 font-black ${
                  tab === value
                    ? "bg-[var(--accent)] text-[var(--on-accent)]"
                    : "bg-[var(--surface)] text-[var(--dim)]"
                }`
          }
        >
          {label}
        </button>
      ))}
    </>
  );
}

function ProjectRail({
  canWrite,
  projects,
  activeId,
  onSelect,
  onCreate,
}: {
  canWrite: boolean;
  projects: Project[];
  activeId: number | null;
  onSelect: (id: number) => void;
  onCreate: () => void;
}) {
  return (
    <div className="rounded-3xl bg-[var(--surface)] p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="font-black">我的專案</h2>
        <button
          type="button"
          onClick={onCreate}
          disabled={!canWrite}
          className="rounded-full bg-[var(--accent)] px-3 py-1 text-sm font-bold text-[var(--on-accent)] disabled:opacity-50"
        >
          ＋ 新專案
        </button>
      </div>
      {projects.length === 0 && <p className="text-sm text-[var(--dim)]">還沒有專案，先建立一個吧。</p>}
      <ul className="space-y-2">
        {projects.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              onClick={() => onSelect(p.id)}
              aria-pressed={p.id === activeId}
              className={`w-full rounded-2xl border-2 p-3 text-left ${
                p.id === activeId
                  ? "border-[var(--accent)] bg-[var(--surface-alt)]"
                  : "border-transparent bg-[var(--bg)]"
              }`}
            >
              <span className="block truncate font-black">{p.title}</span>
              <span className="mt-0.5 block text-xs text-[var(--dim)]">
                {KIND_LABELS[p.kind]}・{STATUS_LABELS[p.status]}・圖片 {p.imagesDone}/{p.stickerCount}・檢查{" "}
                {p.checksTotal ? Math.round((p.checksDone / p.checksTotal) * 100) : 0}%
              </span>
              <span className="block text-xs text-[var(--dim)]">
                更新 {new Date(p.updatedAt).toLocaleDateString("zh-TW")}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Downscaled JPEG copy of the reference photo for vision analysis
 * (inference accepts JPEG/PNG only, and smaller is faster). */
async function fileToAnalysisJpeg(file: File): Promise<string | undefined> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.85),
    );
    if (!blob) return undefined;
    const { dataBase64 } = await fileToBase64(
      new File([blob], "reference-analysis.jpg", { type: "image/jpeg" }),
    );
    return dataBase64;
  } catch {
    return undefined;
  }
}

/** W-LT14-02: the generator returns no dimensions, so the client
 * loads the generated image, measures it, and records the real size. */
async function measureAndRecordDimensions(
  stickerId: number,
  blobKey: string,
  imageUrl: string,
): Promise<void> {
  try {
    const response = await fetch(imageUrl);
    if (!response.ok) return;
    const bitmap = await createImageBitmap(await response.blob());
    const { width, height } = bitmap;
    bitmap.close();
    if (width > 0 && height > 0) {
      await api.recordImageDimensions({ stickerId, blobKey, width, height });
    }
  } catch {
    // Dimensions stay unknown; export uses the loaded image size anyway.
  }
}

/** Remove the solid background and save the transparent PNG back into
 * the slot. Saving goes through uploadImage, so the pre-removal image
 * is kept as the restorable previous version. Throws (keeping the
 * original) when no usable background is found. */
async function saveRemovedBackground(
  stickerId: number,
  slot: number,
  imageUrl: string,
  tolerance: number,
): Promise<"removed" | "already"> {
  const removed = await removeBackgroundFromUrl(imageUrl, tolerance);
  if (removed.result.alreadyTransparent) return "already";
  const file = new File([removed.blob], `去背-第${slot}格.png`, { type: "image/png" });
  const { dataBase64 } = await fileToBase64(file);
  await api.uploadImage({
    stickerId,
    dataBase64,
    mimeType: "image/png",
    name: file.name,
    width: removed.width,
    height: removed.height,
  });
  return "removed";
}

function formatDuration(totalSeconds: number): string {
  const rounded = Math.max(0, Math.round(totalSeconds));
  const minutes = Math.floor(rounded / 60);
  const seconds = rounded % 60;
  return minutes > 0 ? `${minutes} 分 ${seconds} 秒` : `${seconds} 秒`;
}

function ReferencePanel({
  canWrite,
  project,
  stickers,
  notify,
  invalidate,
}: {
  canWrite: boolean;
  project: ProjectDetail;
  stickers: Sticker[];
  notify: (msg: string) => void;
  invalidate: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [description, setDescription] = useState(project.referenceDescription);
  const [descriptionDirty, setDescriptionDirty] = useState(false);
  const [mode, setMode] = useState<"skip" | "overwrite">("skip");
  const [generating, setGenerating] = useState<{
    done: number;
    total: number;
    slot: number;
    startedAt: number;
  } | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!generating) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [generating !== null]);
  const [failures, setFailures] = useState<{ stickerId: number; slot: number; message: string }[]>(
    [],
  );
  const cancelRef = useRef(false);
  const [bgTolerance, setBgTolerance] = useState(BG_TOLERANCE_DEFAULT);
  const [bgRemoving, setBgRemoving] = useState<{
    done: number;
    total: number;
    slot: number;
  } | null>(null);
  const [bgFailures, setBgFailures] = useState<
    { stickerId: number; slot: number; message: string }[]
  >([]);
  const bgCancelRef = useRef(false);

  useEffect(() => {
    if (!descriptionDirty) setDescription(project.referenceDescription);
  }, [project.referenceDescription, descriptionDirty]);

  const handleReferenceFile = async (file: File) => {
    if (!canWrite) {
      notify("唯讀權限不能上傳參考照片");
      return;
    }
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      notify("只接受 PNG、JPG 或 WebP 圖片");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      notify("圖片超過 12MB，請先壓縮");
      return;
    }
    setUploading(true);
    try {
      const { dataBase64, width, height } = await fileToUpload(file);
      const analysisDataBase64 = await fileToAnalysisJpeg(file);
      const result = await api.uploadReference({
        projectId: project.id,
        dataBase64,
        mimeType: file.type as "image/png" | "image/jpeg" | "image/webp",
        name: file.name || "參考照片.png",
        width,
        height,
        analysisDataBase64,
      });
      setDescriptionDirty(false);
      invalidate();
      notify(
        result.analyzed
          ? "參考照片已上傳，角色特徵分析完成，可以備用生成了（主要流程請在聊天傳照片給助理）"
          : project.referenceDescription.trim()
            ? "參考照片已上傳，但這次分析失敗，沿用舊的角色描述（下方可修改）"
            : "參考照片已上傳，但角色分析失敗，請在下方手動填角色描述後再生成",
      );
    } catch (error) {
      notify(error instanceof Error ? error.message : "參考照片上傳失敗");
    } finally {
      setUploading(false);
    }
  };

  /** Generate one slot, then automatically remove the solid key-color
   * background. Returns whether removal succeeded; on removal failure
   * the generated image is kept as-is (never lost) and the caller
   * reports it so the user can retry with the 去背 button. */
  const generateOne = async (sticker: Sticker): Promise<boolean> => {
    const result = await api.generateStickerImage({ stickerId: sticker.id });
    await measureAndRecordDimensions(sticker.id, result.blobKey, result.imageUrl);
    try {
      await saveRemovedBackground(sticker.id, sticker.slot, result.imageUrl, bgTolerance);
      invalidate();
      return true;
    } catch {
      invalidate();
      return false;
    }
  };

  const removeBackgroundAll = async () => {
    const targets = stickers.filter((st) => st.imageUrl);
    if (targets.length === 0) {
      notify("還沒有圖片可以去背，先等助理填入或手動上傳圖片");
      return;
    }
    bgCancelRef.current = false;
    setBgFailures([]);
    const failed: { stickerId: number; slot: number; message: string }[] = [];
    let removed = 0;
    let already = 0;
    let done = 0;
    for (const sticker of targets) {
      if (bgCancelRef.current) break;
      setBgRemoving({ done, total: targets.length, slot: sticker.slot });
      try {
        const outcome = await saveRemovedBackground(
          sticker.id,
          sticker.slot,
          sticker.imageUrl ?? "",
          bgTolerance,
        );
        if (outcome === "already") already += 1;
        else removed += 1;
        invalidate();
      } catch (error) {
        failed.push({
          stickerId: sticker.id,
          slot: sticker.slot,
          message: error instanceof Error ? error.message : "去背失敗",
        });
        setBgFailures([...failed]);
      }
      done += 1;
      setBgRemoving({ done, total: targets.length, slot: sticker.slot });
    }
    setBgRemoving(null);
    notify(
      `${bgCancelRef.current ? "一鍵去背已取消：" : "一鍵去背完成："}成功 ${removed} 格${
        already ? `、已是透明跳過 ${already} 格` : ""
      }${failed.length ? `、失敗 ${failed.length} 格保留原圖（下方可逐格重試，或調去背強度再試）` : ""}。去背前的版本都保留，可在單格裡還原上一版`,
    );
  };

  const retryBgFailure = async (failure: { stickerId: number; slot: number }) => {
    const sticker = stickers.find((st) => st.id === failure.stickerId);
    if (!sticker?.imageUrl) return;
    setBgRemoving({ done: 0, total: 1, slot: sticker.slot });
    try {
      await saveRemovedBackground(sticker.id, sticker.slot, sticker.imageUrl, bgTolerance);
      setBgFailures((prev) => prev.filter((f) => f.stickerId !== failure.stickerId));
      invalidate();
      notify(`第 ${sticker.slot} 格去背完成`);
    } catch (error) {
      notify(error instanceof Error ? error.message : "去背失敗，已保留原圖");
    } finally {
      setBgRemoving(null);
    }
  };

  const generateAll = async () => {
    const targets = stickers.filter((s) => mode === "overwrite" || !s.imageUrl);
    if (targets.length === 0) {
      notify("全部格子都有圖片了；要重生請選「覆蓋全部」或到單格重新生成");
      return;
    }
    cancelRef.current = false;
    const startedAt = Date.now();
    setFailures([]);
    const failed: { stickerId: number; slot: number; message: string }[] = [];
    let done = 0;
    let bgFailed = 0;
    for (const sticker of targets) {
      if (cancelRef.current) break;
      setGenerating({ done, total: targets.length, slot: sticker.slot, startedAt });
      try {
        const removedOk = await generateOne(sticker);
        if (!removedOk) bgFailed += 1;
      } catch (error) {
        failed.push({
          stickerId: sticker.id,
          slot: sticker.slot,
          message: error instanceof Error ? error.message : "生成失敗",
        });
        setFailures([...failed]);
      }
      done += 1;
      setGenerating({ done, total: targets.length, slot: sticker.slot, startedAt });
    }
    setGenerating(null);
    const succeeded = done - failed.length;
    const bgNote = bgFailed
      ? `，其中 ${bgFailed} 格去背未成功、保留原圖（可用下方「一鍵去背全部」或單格去背重試）`
      : "，已自動去背成透明背景";
    notify(
      cancelRef.current
        ? `備用生成已取消：完成 ${succeeded} 格${failed.length ? `、失敗 ${failed.length} 格（下方可重試）` : ""}${succeeded ? bgNote : ""}，進行中的那格若已完成會保留`
        : failed.length
          ? `備用生成完成 ${succeeded} 格，失敗 ${failed.length} 格（下方可逐格重試）${succeeded ? bgNote : ""}`
          : `備用生成完成 ${succeeded} 格${bgNote}，記得逐格檢查文字正確再匯出`,
    );
  };

  const retryFailure = async (failure: { stickerId: number; slot: number }) => {
    const sticker = stickers.find((s) => s.id === failure.stickerId);
    if (!sticker) return;
    setGenerating({ done: 0, total: 1, slot: sticker.slot, startedAt: Date.now() });
    try {
      const removedOk = await generateOne(sticker);
      setFailures((prev) => prev.filter((f) => f.stickerId !== failure.stickerId));
      notify(
        removedOk
          ? `第 ${sticker.slot} 格重新生成完成，已自動去背`
          : `第 ${sticker.slot} 格重新生成完成，但去背未成功、保留原圖，可用單格去背重試`,
      );
    } catch (error) {
      notify(error instanceof Error ? error.message : "重新生成失敗");
    } finally {
      setGenerating(null);
    }
  };

  const canGenerate =
    canWrite && (project.referenceDescription.trim() !== "" || project.character.trim() !== "");
  const [backupOpen, setBackupOpen] = useState(false);
  const filledCount = stickers.filter((st) => st.imageUrl).length;
  const missingSlots = stickers.filter((st) => !st.imageUrl).map((st) => st.slot);

  return (
    <section
      aria-label="助理生成與去背"
      className="mb-4 rounded-3xl bg-[var(--surface)] p-4 shadow-sm"
    >
      <h2 className="font-black">助理生成（主要流程）</h2>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm leading-relaxed">
        <li>
          在聊天裡把參考照片傳給助理，並指定專案「
          <span className="font-black">{project.title}</span>」（可順便說要生成哪幾格）。
        </li>
        <li>助理用參考圖逐格生成，長相以照片為準，生成後直接填入下方對應格子。</li>
        <li>
          回來這裡逐格檢查文字與長相；背景還沒透明的用下方「一鍵去背全部」或單格去背，
          不滿意的格子在聊天裡請助理重生該格，{project.kind === "animated" ? "再調動畫、" : ""}匯出 ZIP 送審（AI 生成需申報）。
        </li>
      </ol>
      <p className="mt-3 text-sm font-bold" role="status">
        目前已填 {filledCount}/{stickers.length} 格
        {missingSlots.length > 0
          ? `，還缺第 ${missingSlots.join("、")} 格`
          : "，全部格子都有圖了"}
        。
      </p>
      <details
        className="mt-4 rounded-2xl bg-[var(--bg)] p-3"
        open={backupOpen || generating !== null || failures.length > 0}
        onToggle={(e) => setBackupOpen(e.currentTarget.open)}
        onDragOver={(e: DragEvent) => e.preventDefault()}
        onDrop={(e: DragEvent) => {
          e.preventDefault();
          const file = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith("image/"));
          if (file) void handleReferenceFile(file);
        }}
        onPaste={(e) => {
          const file = Array.from(e.clipboardData.files).find((f) =>
            f.type.startsWith("image/"),
          );
          if (file) {
            e.preventDefault();
            void handleReferenceFile(file);
          }
        }}
      >
        <summary className="cursor-pointer font-black">
          備用：空間內自動生成（吃不到參考照片，長相可能不一致）
        </summary>
        <p className="mt-2 text-sm text-[var(--dim)]">
          這是備用流程，不是主要流程。空間內的生圖只能吃文字描述、吃不到參考照片本身：
          上傳的照片只會被分析成角色特徵描述，每格再照描述重新畫，
          所以各格長相可能不一致。想要長相以照片為準，請走上方「助理生成」。
          備用生成時會要求單一純色背景，生成後自動去背成透明；
          文字可能有錯字，生成後請逐格人工檢查。
          上傳的參考照片會送交平台視覺模型分析角色特徵；AI 生成的貼圖送審時需申報 AI 使用。
        </p>
      <div className="mt-3 flex flex-wrap items-start gap-4">
        <div className="w-36 shrink-0">
          {project.referenceUrl ? (
            <img
              src={project.referenceUrl}
              alt={`參考照片：${project.referenceName ?? ""}`}
              className="aspect-square w-full rounded-2xl object-cover"
            />
          ) : (
            <div className="flex aspect-square w-full items-center justify-center rounded-2xl border-2 border-dashed border-[var(--border)] px-2 text-center text-sm font-bold text-[var(--dim)]">
              尚未上傳參考照片（可拖放或貼上）
            </div>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="sr-only"
            aria-label="上傳參考照片"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleReferenceFile(file);
              e.target.value = "";
            }}
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={uploading || !canWrite || generating !== null}
              className="rounded-xl bg-[var(--accent)] px-3 py-1.5 text-sm font-black text-[var(--on-accent)] disabled:opacity-50"
            >
              {uploading ? "上傳分析中…" : project.referenceUrl ? "換一張參考照片" : "上傳參考照片"}
            </button>
            {project.referenceUrl && (
              <button
                type="button"
                disabled={!canWrite || generating !== null}
                onClick={() => {
                  void api
                    .removeReference({ projectId: project.id })
                    .then(() => {
                      invalidate();
                      notify("參考照片已移除（角色描述保留）");
                    })
                    .catch((error: unknown) =>
                      notify(error instanceof Error ? error.message : "移除失敗"),
                    );
                }}
                className="rounded-xl bg-[var(--surface-alt)] px-3 py-1.5 text-sm font-black text-[var(--coral)] disabled:opacity-50"
              >
                移除
              </button>
            )}
          </div>
        </div>
        <div className="min-w-0 flex-1">
          <label className={labelClass} htmlFor="reference-description">
            角色特徵描述（備用生成用，自動分析，可修改）
          </label>
          <textarea
            {...FIELDS.updateReferenceDescription.description}
            id="reference-description"
            className={inputClass}
            rows={3}
            value={description}
            disabled={!canWrite}
            placeholder="上傳參考照片後會自動填入；也可以手動描述角色外觀、配色與特徵"
            onChange={(e) => {
              setDescription(e.target.value);
              setDescriptionDirty(true);
            }}
          />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!canWrite || !descriptionDirty}
              onClick={() => {
                void api
                  .updateReferenceDescription({ projectId: project.id, description })
                  .then(() => {
                    setDescriptionDirty(false);
                    invalidate();
                    notify("角色描述已儲存");
                  })
                  .catch((error: unknown) =>
                    notify(error instanceof Error ? error.message : "儲存失敗"),
                  );
              }}
              className="rounded-xl bg-[var(--surface-alt)] px-3 py-1.5 text-sm font-black disabled:opacity-50"
            >
              儲存描述
            </button>
            <fieldset className="flex items-center gap-2" disabled={!canWrite || generating !== null}>
              <legend className="sr-only">已有圖片的格子如何處理</legend>
              {(
                [
                  ["skip", "略過已有圖片"],
                  ["overwrite", "覆蓋全部"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={mode === value}
                  onClick={() => setMode(value)}
                  className={`rounded-full px-3 py-1.5 text-sm font-black ${
                    mode === value
                      ? "bg-[var(--accent)] text-[var(--on-accent)]"
                      : "bg-[var(--surface-alt)] text-[var(--dim)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </fieldset>
            <button
              type="button"
              disabled={!canGenerate || generating !== null}
              onClick={() => void generateAll()}
              className="rounded-xl bg-[var(--text)] px-4 py-2 font-black text-[var(--bg)] disabled:opacity-40"
            >
              {generating
                ? `生成中 ${generating.done}/${generating.total}（第 ${generating.slot} 格）…`
                : "✨ 備用自動生成全部"}
            </button>
            {generating && (
              <button
                type="button"
                onClick={() => {
                  cancelRef.current = true;
                  notify("將在目前這格完成後停止");
                }}
                className="rounded-xl bg-[var(--surface-alt)] px-4 py-2 font-black text-[var(--coral)]"
              >
                取消生成
              </button>
            )}
          </div>
          {canGenerate && !generating && (
            <p className="mt-2 text-sm font-bold text-[var(--dim)]">
              {(() => {
                const count =
                  mode === "overwrite"
                    ? stickers.length
                    : stickers.filter((st) => !st.imageUrl).length;
                return count > 0
                  ? `預估生成 ${count} 格、每格約 20–60 秒，總共約 ${formatDuration(count * 20)}–${formatDuration(count * 60)}，生成中可取消。`
                  : "全部格子都有圖片了；選「覆蓋全部」可整組重生。";
              })()}
            </p>
          )}
          {!canGenerate && canWrite && (
            <p className="mt-2 text-sm font-bold text-[var(--dim)]">
              先上傳參考照片，或在「專案設定」填角色設定，才能備用生成。
            </p>
          )}
          {generating && (
            <div className="mt-3" role="status" aria-label={`生成進度 ${generating.done}/${generating.total}`}>
              <ProgressBar
                label={`生成中 ${generating.done}/${generating.total}・第 ${generating.slot} 格・已耗時 ${formatDuration((now - generating.startedAt) / 1000)}・預估剩餘約 ${formatDuration(
                  Math.max(
                    0,
                    (generating.total - generating.done) *
                      (generating.done > 0
                        ? (now - generating.startedAt) / 1000 / generating.done
                        : 40),
                  ),
                )}`}
                value={generating.total ? generating.done / generating.total : 0}
              />
            </div>
          )}
          {failures.length > 0 && (
            <ul className="mt-3 space-y-1">
              {failures.map((failure) => (
                <li
                  key={failure.stickerId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--surface-alt)] px-3 py-2 text-sm"
                >
                  <span className="min-w-0 break-words font-bold text-[var(--coral)]">
                    第 {failure.slot} 格失敗：{failure.message}
                  </span>
                  <button
                    type="button"
                    disabled={generating !== null || !canWrite}
                    onClick={() => void retryFailure(failure)}
                    className="shrink-0 rounded-full bg-[var(--surface)] px-3 py-1 font-black disabled:opacity-50"
                  >
                    重試這一格
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      </details>
      <div className="mt-4 border-t border-[var(--border)] pt-3">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="font-black">自動去背</h3>
          <label className="flex min-w-0 flex-1 items-center gap-2 text-sm font-bold sm:max-w-xs" htmlFor="bg-tolerance-all">
            <span className="shrink-0">去背強度 {bgTolerance}</span>
            <input
              id="bg-tolerance-all"
              type="range"
              min={BG_TOLERANCE_MIN}
              max={BG_TOLERANCE_MAX}
              value={bgTolerance}
              disabled={!canWrite || bgRemoving !== null || generating !== null}
              onChange={(e) => setBgTolerance(Number(e.target.value))}
              className="min-w-0 flex-1 accent-[var(--accent)]"
            />
          </label>
          <button
            type="button"
            disabled={!canWrite || bgRemoving !== null || generating !== null || !stickers.some((st) => st.imageUrl)}
            onClick={() => void removeBackgroundAll()}
            className="rounded-xl bg-[var(--accent)] px-4 py-2 font-black text-[var(--on-accent)] disabled:opacity-40"
          >
            {bgRemoving
              ? `去背中 ${bgRemoving.done}/${bgRemoving.total}（第 ${bgRemoving.slot} 格）…`
              : "一鍵去背全部"}
          </button>
          {bgRemoving && (
            <button
              type="button"
              onClick={() => {
                bgCancelRef.current = true;
                notify("將在目前這格完成後停止去背");
              }}
              className="rounded-xl bg-[var(--surface-alt)] px-4 py-2 font-black text-[var(--coral)]"
            >
              取消去背
            </button>
          )}
        </div>
        <p className="mt-1 text-sm text-[var(--dim)]">
          對已有圖片的格子逐格去除純色背景轉成透明；已是透明的會跳過，失敗的保留原圖。
          強度越高去得越乾淨，但太高可能吃到淺色毛邊；單格可進格子裡調強度即時預覽再套用。
          去背前的版本會保留，在單格裡可「還原上一版」。
        </p>
        {bgRemoving && (
          <div className="mt-2" role="status" aria-label={`去背進度 ${bgRemoving.done}/${bgRemoving.total}`}>
            <ProgressBar
              label={`去背中 ${bgRemoving.done}/${bgRemoving.total}・第 ${bgRemoving.slot} 格`}
              value={bgRemoving.total ? bgRemoving.done / bgRemoving.total : 0}
            />
          </div>
        )}
        {bgFailures.length > 0 && (
          <ul className="mt-2 space-y-1">
            {bgFailures.map((failure) => (
              <li
                key={failure.stickerId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--surface-alt)] px-3 py-2 text-sm"
              >
                <span className="min-w-0 break-words font-bold text-[var(--coral)]">
                  第 {failure.slot} 格去背失敗：{failure.message}
                </span>
                <button
                  type="button"
                  disabled={bgRemoving !== null || generating !== null || !canWrite}
                  onClick={() => void retryBgFailure(failure)}
                  className="shrink-0 rounded-full bg-[var(--surface)] px-3 py-1 font-black disabled:opacity-50"
                >
                  重試去背
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function StickerGrid({
  kind,
  stickers,
  previewBg,
  onEdit,
  onDropFiles,
}: {
  kind: Kind;
  stickers: Sticker[];
  previewBg: PreviewBg;
  onEdit: (slot: number) => void;
  onDropFiles: (stickerId: number, files: FileList | File[]) => void;
}) {
  const [dragSlot, setDragSlot] = useState<number | null>(null);
  return (
    <section aria-label="貼圖格列表">
      <p className="mb-3 text-sm text-[var(--dim)]">
        {kind === "static"
          ? "點任一格編輯台詞與上傳圖片；也可以直接把圖片拖到格子上。靜態貼圖不做動畫，預覽就是匯出的靜態圖。"
          : "點任一格編輯台詞、上傳圖片與調整動畫；也可以直接把圖片拖到格子上。預覽依匯出設定播放（秒數×循環次數）後停在原位，點進格子可重播。"}
      </p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
        {stickers.map((sticker) => {
          const done = checkLabels(kind).filter((c) => sticker.checks[c.key]).length;
          return (
            <article
              key={sticker.id}
              onDragOver={(e: DragEvent) => {
                e.preventDefault();
                setDragSlot(sticker.slot);
              }}
              onDragLeave={() => setDragSlot(null)}
              onDrop={(e: DragEvent) => {
                e.preventDefault();
                setDragSlot(null);
                onDropFiles(sticker.id, e.dataTransfer.files);
              }}
              className={`overflow-hidden rounded-3xl bg-[var(--surface)] shadow-sm ring-2 ${
                dragSlot === sticker.slot ? "ring-[var(--accent)]" : "ring-transparent"
              }`}
            >
              <button
                type="button"
                onClick={() => onEdit(sticker.slot)}
                aria-label={`編輯第 ${sticker.slot} 格 ${sticker.phrase || "未填台詞"}`}
                className="block w-full text-left"
              >
                <span className={`relative flex ${kind === "static" ? "aspect-[370/320] items-center" : "aspect-[320/270] items-end"} justify-center overflow-hidden [container-type:inline-size] ${bgClass(previewBg)}`}>
                  <span className="absolute left-2 top-2 rounded-full bg-[var(--text)] px-2 py-0.5 text-xs font-black text-[var(--bg)]">
                    {String(sticker.slot).padStart(2, "0")}
                  </span>
                  {sticker.imageUrl ? (
                    <img
                      src={sticker.imageUrl}
                      alt={`第 ${sticker.slot} 格貼圖：${sticker.phrase}`}
                      className={kind === "static" ? "max-h-[92%] max-w-[92%] object-contain" : "sticker-anim max-h-[86%] max-w-[84%] object-contain"}
                      style={kind === "static" ? undefined : animStyle(sticker, true)}
                      draggable={false}
                    />
                  ) : (
                    <span className="flex h-full flex-col items-center justify-center gap-1 text-[var(--dim)]">
                      <span className="text-3xl" aria-hidden="true">🖼️</span>
                      <span className="text-xs font-bold">尚未上傳圖片</span>
                    </span>
                  )}
                </span>
                <span className="block p-3">
                  <span className="block truncate text-lg font-black">
                    {sticker.phrase || "（未填台詞）"}
                  </span>
                  <span className="mt-0.5 block text-xs text-[var(--dim)]">
                    {kind === "static"
                      ? "靜態 PNG・最大 370×320"
                      : `${ANIM_LABELS[sticker.animType]}・${sticker.frames} 格・${sticker.seconds} 秒×${sticker.loops} 循環`}
                  </span>
                  <span className="mt-2 flex items-center gap-1" aria-label={`檢查完成 ${done}/5`}>
                    {checkLabels(kind).map((c) => (
                      <span
                        key={c.key}
                        title={c.label}
                        className={`h-2 flex-1 rounded-full ${
                          sticker.checks[c.key] ? "bg-[var(--accent)]" : "bg-[var(--surface-alt)]"
                        }`}
                      />
                    ))}
                    <span className="ml-1 text-xs font-bold text-[var(--dim)]">{done}/5</span>
                  </span>
                </span>
              </button>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-40 flex items-end bg-black/50 sm:items-center sm:justify-center sm:p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="max-h-[92dvh] w-full overflow-y-auto rounded-t-3xl bg-[var(--surface)] p-5 pb-safe sm:max-w-2xl sm:rounded-3xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="min-w-0 break-words text-xl font-black">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉"
            className="rounded-full bg-[var(--surface-alt)] px-3 py-1 font-black"
          >
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

const inputClass =
  "w-full rounded-xl border-2 border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)]";
const labelClass = "mb-1 block text-sm font-black";

function CreateProjectModal({
  onClose,
  onCreated,
  notify,
}: {
  onClose: () => void;
  onCreated: (id: number) => void;
  notify: (msg: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [character, setCharacter] = useState("");
  const [style, setStyle] = useState("");
  const [count, setCount] = useState<8 | 16 | 24>(16);
  const [kind, setKind] = useState<Kind>("static");
  const [error, setError] = useState("");
  const create = useMutation({
    mutationFn: () => api.createProject({ title: title.trim(), character, style, stickerCount: count, kind, status: "planning" }),
    onSuccess: (data) => onCreated(data.id),
    onError: (e) => notify(e instanceof Error ? e.message : "建立失敗"),
  });
  return (
    <Modal title="建立新專案" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!title.trim()) {
            setError("請輸入專案標題");
            return;
          }
          create.mutate();
        }}
        className="space-y-4"
      >
        <div>
          <label className={labelClass} htmlFor="new-title">專案標題</label>
          <input {...FIELDS.createProject.title} id="new-title" className={inputClass} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例如：娜比的日常" />
          {error && <p className="mt-1 text-sm font-bold text-[var(--coral)]">{error}</p>}
        </div>
        <div>
          <label className={labelClass} htmlFor="new-character">角色設定</label>
          <textarea {...FIELDS.createProject.character} id="new-character" className={inputClass} rows={2} value={character} onChange={(e) => setCharacter(e.target.value)} placeholder="例如：一隻虎斑白胸、綠眼睛的貓，戴紅色項圈" />
        </div>
        <div>
          <label className={labelClass} htmlFor="new-style">畫風／線條風格</label>
          <input {...FIELDS.createProject.style} id="new-style" className={inputClass} value={style} onChange={(e) => setStyle(e.target.value)} placeholder="例如：粗黑框線、平塗上色、表情誇張" />
        </div>
        <fieldset>
          <legend className={labelClass}>貼圖類型</legend>
          <div className="flex gap-2">
            {(["static", "animated"] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kind === k}
                onClick={() => setKind(k)}
                className={`flex-1 rounded-xl py-2 font-black ${kind === k ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface-alt)]"}`}
              >
                {k === "static" ? "靜態（不要動畫）" : "動態（APNG）"}
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className={labelClass}>貼圖張數</legend>
          <div className="flex gap-2">
            {([8, 16, 24] as const).map((n) => (
              <button
                key={n}
                type="button"
                aria-pressed={count === n}
                onClick={() => setCount(n)}
                className={`flex-1 rounded-xl py-2 font-black ${count === n ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface-alt)]"}`}
              >
                {n} 張
              </button>
            ))}
          </div>
          <p className="mt-1 text-sm text-[var(--dim)]">會自動預填日常台詞，之後都能改。</p>
        </fieldset>
        <button type="submit" disabled={create.isPending} className="w-full rounded-2xl bg-[var(--accent)] py-3 text-lg font-black text-[var(--on-accent)] disabled:opacity-50">
          {create.isPending ? "建立中…" : "建立專案"}
        </button>
      </form>
    </Modal>
  );
}

function StickerEditor({
  canWrite,
  project,
  sticker,
  previewBg,
  onClose,
  onDropFiles,
  notify,
  invalidate,
  uploading,
}: {
  canWrite: boolean;
  project: ProjectDetail;
  sticker: Sticker;
  previewBg: PreviewBg;
  onClose: () => void;
  onDropFiles: (stickerId: number, files: FileList | File[]) => void;
  notify: (msg: string) => void;
  invalidate: () => void;
  uploading: boolean;
}) {
  const [phrase, setPhrase] = useState(sticker.phrase);
  const [expression, setExpression] = useState(sticker.expression);
  const [animType, setAnimType] = useState<AnimType>(sticker.animType);
  const [intensity, setIntensity] = useState(sticker.intensity);
  const [frames, setFrames] = useState(sticker.frames);
  const [seconds, setSeconds] = useState(sticker.seconds);
  const [loops, setLoops] = useState(sticker.loops);
  const [note, setNote] = useState(sticker.note);
  const [checks, setChecks] = useState<Checks>(sticker.checks);
  const [playing, setPlaying] = useState(true);
  const [replayKey, setReplayKey] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [bgTolerance, setBgTolerance] = useState(BG_TOLERANCE_DEFAULT);
  const [bgPreviewUrl, setBgPreviewUrl] = useState<string | null>(null);
  const [bgPreviewNote, setBgPreviewNote] = useState("");
  const [bgBusy, setBgBusy] = useState(false);
  const bgSourceRef = useRef<{ url: string; data: ImageData } | null>(null);

  const draft: Sticker = { ...sticker, phrase, expression, animType, intensity, frames, seconds, loops, note, checks };
  const isStatic = project.kind === "static";
  const timingError = !isStatic && seconds * loops > 4;

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = e.clipboardData?.files;
      if (files && files.length > 0) {
        e.preventDefault();
        onDropFiles(sticker.id, files);
      }
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [sticker.id, onDropFiles]);

  // Live background-removal preview: reprocess a downscaled copy
  // whenever the image or the tolerance slider changes.
  useEffect(() => {
    if (!sticker.imageUrl) {
      setBgPreviewUrl(null);
      setBgPreviewNote("");
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          if (bgSourceRef.current?.url !== sticker.imageUrl) {
            const canvas = await imageUrlToCanvas(sticker.imageUrl ?? "", 640);
            const ctx = canvas.getContext("2d", { willReadFrequently: true });
            if (!ctx) return;
            bgSourceRef.current = {
              url: sticker.imageUrl ?? "",
              data: ctx.getImageData(0, 0, canvas.width, canvas.height),
            };
          }
          const source = bgSourceRef.current;
          if (!source || cancelled) return;
          const copy = new ImageData(
            new Uint8ClampedArray(source.data.data),
            source.data.width,
            source.data.height,
          );
          const result = removeBackgroundPixels(copy.data, copy.width, copy.height, bgTolerance);
          const canvas = document.createElement("canvas");
          canvas.width = copy.width;
          canvas.height = copy.height;
          const ctx = canvas.getContext("2d");
          if (!ctx) return;
          ctx.putImageData(copy, 0, 0);
          const blob = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob(resolve, "image/png"),
          );
          if (!blob || cancelled) return;
          setBgPreviewUrl((prev) => {
            if (prev) URL.revokeObjectURL(prev);
            return URL.createObjectURL(blob);
          });
          const usable = removalUsable(result);
          setBgPreviewNote(
            result.alreadyTransparent
              ? "這張圖已是透明背景，不需要去背"
              : usable.ok
                ? `預覽：背景約 ${Math.round(result.stats.transparentRatio * 100)}% 會變透明，確認邊緣乾淨後按「套用去背」`
                : `預覽警告：${usable.reason ?? "去背效果不佳"}（套用會被擋下、保留原圖）`,
          );
        } catch {
          if (!cancelled) setBgPreviewNote("去背預覽產生失敗，可直接按「套用去背」試試，失敗會保留原圖");
        }
      })();
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [sticker.imageUrl, bgTolerance]);

  const applyBackgroundRemoval = async () => {
    if (!sticker.imageUrl) return;
    setBgBusy(true);
    try {
      const outcome = await saveRemovedBackground(
        sticker.id,
        sticker.slot,
        sticker.imageUrl,
        bgTolerance,
      );
      invalidate();
      notify(
        outcome === "already"
          ? "這張圖已是透明背景，不需要去背"
          : `第 ${sticker.slot} 格去背完成，已轉成透明背景（可還原上一版）`,
      );
    } catch (error) {
      notify(error instanceof Error ? error.message : "去背失敗，已保留原圖");
    } finally {
      setBgBusy(false);
    }
  };

  const save = useMutation({
    mutationFn: () =>
      api.updateSticker({ id: sticker.id, phrase, expression, animType, intensity, frames, seconds, loops, note, checks, expectedUpdatedAt: sticker.updatedAt }),
    onSuccess: () => {
      invalidate();
      notify(`第 ${sticker.slot} 格已儲存`);
      onClose();
    },
    onError: (e) => notify(e instanceof Error ? e.message : "儲存失敗"),
  });

  const remove = useMutation({
    mutationFn: () => api.removeImage({ stickerId: sticker.id }),
    onSuccess: () => {
      invalidate();
      notify("圖片已移除");
    },
    onError: (e) => notify(e instanceof Error ? e.message : "移除失敗"),
  });

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(buildPrompt(project, draft));
      notify("生圖提示詞已複製");
    } catch {
      notify("複製失敗，請長按選取下方提示詞文字手動複製");
    }
  };

  const downloadApng = async () => {
    if (!sticker.imageUrl) return;
    setDownloading(true);
    try {
      if (isStatic) {
        const { blob, width, height } = await buildStaticStickerPng(sticker.imageUrl);
        downloadBlob(blob, `${String(sticker.slot).padStart(2, "0")}.png`);
        notify(
          blob.size > ONE_MB
            ? `靜態 PNG 已下載（${width}×${height}），但 ${formatBytes(blob.size)} 超過 1MB`
            : `靜態 PNG 已下載（${width}×${height}，${formatBytes(blob.size)}）`,
        );
        return;
      }
      const blob = await buildApng(sticker.imageUrl, 320, 270, draft);
      downloadBlob(blob, `${String(sticker.slot).padStart(2, "0")}.png`);
      notify(
        blob.size > ONE_MB
          ? `APNG 已下載，但 ${formatBytes(blob.size)} 超過 1MB，請減少格數再匯出`
          : `APNG 已下載（${formatBytes(blob.size)}）`,
      );
    } catch (e) {
      notify(e instanceof Error ? e.message : isStatic ? "PNG 產生失敗" : "APNG 產生失敗");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Modal title={`第 ${sticker.slot} 格・${phrase || "未填台詞"}`} onClose={onClose}>
      <div className="space-y-5">
        {/* Preview + upload */}
        <div>
          <div
            className={`relative flex ${isStatic ? "aspect-[370/320] items-center" : "aspect-[320/270] items-end"} justify-center overflow-hidden rounded-2xl [container-type:inline-size] ${bgClass(previewBg)}`}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              onDropFiles(sticker.id, e.dataTransfer.files);
            }}
          >
            {sticker.imageUrl ? (
              <img
                key={replayKey}
                src={sticker.imageUrl}
                alt={`第 ${sticker.slot} 格${isStatic ? "靜態" : "動畫"}預覽`}
                className={isStatic ? "max-h-[92%] max-w-[92%] object-contain" : "sticker-anim max-h-[86%] max-w-[84%] object-contain"}
                style={isStatic ? undefined : animStyle(draft, playing)}
                draggable={false}
              />
            ) : (
              <p className="flex h-full items-center px-6 text-center font-bold text-[var(--dim)]">
                把圖片拖到這裡，或用下方按鈕上傳，也可以直接貼上（Ctrl+V）
              </p>
            )}
          </div>
          {isStatic ? (
            <p className="mt-2 text-sm text-[var(--dim)]">靜態貼圖預覽（最大 370×320、偶數尺寸、四周約 10px 留白，匯出為靜態 PNG，不做動畫）</p>
          ) : (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => setPlaying(!playing)} aria-pressed={playing} className="rounded-full bg-[var(--surface-alt)] px-4 py-1.5 font-black">
              {playing ? "⏸ 暫停預覽" : "▶ 播放預覽"}
            </button>
            <button type="button" onClick={() => { setPlaying(true); setReplayKey((n) => n + 1); }} className="rounded-full bg-[var(--surface-alt)] px-4 py-1.5 font-black">
              ↻ 重播預覽
            </button>
            <span className="text-sm text-[var(--dim)]">預覽比例 320×270・{frames} 格・{seconds} 秒×{loops} 循環（與匯出相同，播完停在原位）</span>
          </div>
          )}
          {sticker.imageUrl && (
            <p className="mt-1 break-all text-sm text-[var(--dim)]">
              {sticker.imageName}
              {sticker.imageWidth && sticker.imageHeight
                ? `・原始 ${sticker.imageWidth}×${sticker.imageHeight}`
                : ""}
              ・
              {sticker.imageSize ? formatBytes(sticker.imageSize) : ""}
              {sticker.imageMime !== "image/png" && "・非 PNG，匯出會轉 PNG，透明背景建議用 PNG"}
            </p>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="sr-only"
            aria-label={`上傳第 ${sticker.slot} 格圖片`}
            onChange={(e) => {
              if (e.target.files) onDropFiles(sticker.id, e.target.files);
              e.target.value = "";
            }}
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading || !canWrite} className="rounded-xl bg-[var(--accent)] px-4 py-2 font-black text-[var(--on-accent)] disabled:opacity-50">
              {uploading ? "上傳中…" : sticker.imageUrl ? "換一張圖" : "上傳圖片"}
            </button>
            <button
              type="button"
              disabled={!canWrite || generating || uploading}
              onClick={() => {
                if (phrase !== sticker.phrase || expression !== sticker.expression) {
                  notify("台詞或表情已修改，請先按下方「儲存這一格」再生成");
                  return;
                }
                setGenerating(true);
                void api
                  .generateStickerImage({ stickerId: sticker.id })
                  .then(async (result) => {
                    await measureAndRecordDimensions(sticker.id, result.blobKey, result.imageUrl);
                    let removedOk = true;
                    try {
                      await saveRemovedBackground(sticker.id, sticker.slot, result.imageUrl, bgTolerance);
                    } catch {
                      removedOk = false;
                    }
                    invalidate();
                    notify(
                      removedOk
                        ? `第 ${sticker.slot} 格已備用生成並去背成透明，記得檢查文字正確`
                        : `第 ${sticker.slot} 格已備用生成，但去背未成功、保留原圖，可用下方去背調整強度重試`,
                    );
                  })
                  .catch((error: unknown) =>
                    notify(error instanceof Error ? error.message : "生成失敗，請重試"),
                  )
                  .finally(() => setGenerating(false));
              }}
              className="rounded-xl bg-[var(--surface-alt)] px-4 py-2 font-black text-[var(--dim)] disabled:opacity-40"
            >
              {generating ? "生成中…" : sticker.imageUrl ? "✨ 備用：空間內重新生成" : "✨ 備用：空間內生成這一格"}
            </button>
            {sticker.imageUrl && (
              <>
                <button type="button" onClick={() => void downloadApng()} disabled={downloading || timingError} className="rounded-xl bg-[var(--surface-alt)] px-4 py-2 font-black disabled:opacity-50">
                  {downloading ? "產生中…" : isStatic ? "下載這格 PNG" : "下載這格 APNG"}
                </button>
                <button type="button" onClick={() => remove.mutate()} disabled={!canWrite} className="rounded-xl bg-[var(--surface-alt)] px-4 py-2 font-black text-[var(--coral)] disabled:opacity-50">
                  移除圖片
                </button>
              </>
            )}
          </div>
          <p className="mt-2 text-sm text-[var(--dim)]">
            主要流程：在聊天傳參考照片給助理並指定專案與格號，助理用參考圖生成後填入這一格。
            「備用：空間內生成」只吃文字描述、吃不到參考照片，長相可能與其他格不一致。
          </p>
        </div>

        {/* Background removal */}
        {sticker.imageUrl && (
          <div className="rounded-2xl bg-[var(--bg)] p-3">
            <h3 className="font-black">去背（純色背景 → 透明）</h3>
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              <div className="checkerboard flex aspect-[320/270] items-center justify-center overflow-hidden rounded-xl">
                {bgPreviewUrl ? (
                  <img
                    src={bgPreviewUrl}
                    alt={`第 ${sticker.slot} 格去背預覽`}
                    className="max-h-full max-w-full object-contain"
                    draggable={false}
                  />
                ) : (
                  <span className="px-3 text-center text-sm font-bold text-[var(--dim)]">去背預覽產生中…</span>
                )}
              </div>
              <div>
                <label className={labelClass} htmlFor="bg-tolerance-slot">
                  去背強度（{bgTolerance}）
                </label>
                <input
                  id="bg-tolerance-slot"
                  type="range"
                  min={BG_TOLERANCE_MIN}
                  max={BG_TOLERANCE_MAX}
                  value={bgTolerance}
                  disabled={!canWrite || bgBusy}
                  onChange={(e) => setBgTolerance(Number(e.target.value))}
                  className="w-full accent-[var(--accent)]"
                />
                <p className="mt-1 text-sm text-[var(--dim)]">
                  強度越高去得越乾淨，太高可能吃到淺色毛邊；毛邊、淺色毛、文字貼邊可能留殘邊。
                  調整時左邊即時預覽，確認後再套用；失敗會保留原圖。
                </p>
                {bgPreviewNote && (
                  <p className="mt-1 text-sm font-bold text-[var(--dim)]" role="status">{bgPreviewNote}</p>
                )}
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={!canWrite || bgBusy || generating || uploading}
                    onClick={() => void applyBackgroundRemoval()}
                    className="rounded-xl bg-[var(--accent)] px-4 py-2 font-black text-[var(--on-accent)] disabled:opacity-50"
                  >
                    {bgBusy ? "去背中…" : "套用去背"}
                  </button>
                  {sticker.hasPreviousImage && (
                    <button
                      type="button"
                      disabled={!canWrite || bgBusy}
                      onClick={() => {
                        setBgBusy(true);
                        void api
                          .restorePreviousImage({ stickerId: sticker.id })
                          .then(() => {
                            invalidate();
                            notify(`第 ${sticker.slot} 格已還原上一版圖片（再按一次可換回來）`);
                          })
                          .catch((error: unknown) =>
                            notify(error instanceof Error ? error.message : "還原失敗"),
                          )
                          .finally(() => setBgBusy(false));
                      }}
                      className="rounded-xl bg-[var(--surface-alt)] px-4 py-2 font-black disabled:opacity-50"
                    >
                      還原上一版
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Fields */}
        <fieldset disabled={!canWrite} className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelClass} htmlFor="st-phrase">台詞</label>
            <input {...FIELDS.updateSticker.phrase} id="st-phrase" className={inputClass} value={phrase} onChange={(e) => setPhrase(e.target.value)} />
          </div>
          {!isStatic && (
          <div>
            <label className={labelClass} htmlFor="st-anim">動畫類型</label>
            <select id="st-anim" className={inputClass} value={animType} onChange={(e) => setAnimType(e.target.value as AnimType)}>
              {(Object.keys(ANIM_LABELS) as AnimType[]).map((key) => (
                <option key={key} value={key}>{ANIM_LABELS[key]}</option>
              ))}
            </select>
          </div>
          )}
          <div className="sm:col-span-2">
            <label className={labelClass} htmlFor="st-expression">表情／動作描述</label>
            <input {...FIELDS.updateSticker.expression} id="st-expression" className={inputClass} value={expression} onChange={(e) => setExpression(e.target.value)} placeholder="例如：雙手比愛心、眼睛閃亮" />
          </div>
          {!isStatic && (<>
          <div>
            <label className={labelClass} htmlFor="st-intensity">動畫強度（{intensity}/10）</label>
            <input {...FIELDS.updateSticker.intensity} id="st-intensity" type="range" value={intensity} onChange={(e) => setIntensity(Number(e.target.value))} className="w-full accent-[var(--accent)]" />
          </div>
          <div>
            <label className={labelClass} htmlFor="st-frames">格數（5–20）</label>
            <input {...FIELDS.updateSticker.frames} id="st-frames" type="number" className={inputClass} value={frames} onChange={(e) => setFrames(Math.min(20, Math.max(5, Number(e.target.value) || 5)))} />
          </div>
          <div>
            <label className={labelClass} htmlFor="st-seconds">單次播放秒數</label>
            <select id="st-seconds" className={inputClass} value={seconds} onChange={(e) => setSeconds(Number(e.target.value))}>
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>{n} 秒</option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelClass} htmlFor="st-loops">循環次數</label>
            <select id="st-loops" className={inputClass} value={loops} onChange={(e) => setLoops(Number(e.target.value))}>
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>{n} 次</option>
              ))}
            </select>
          </div>
          </>)}
          <div className="sm:col-span-2">
            <label className={labelClass} htmlFor="st-note">備註</label>
            <input {...FIELDS.updateSticker.note} id="st-note" className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </fieldset>
        {timingError && (
          <p className="rounded-xl bg-[var(--surface-alt)] px-3 py-2 font-bold text-[var(--coral)]">
            播放秒數 × 循環次數 = {seconds * loops} 秒，超過 LINE 上限 4 秒，請調整。
          </p>
        )}

        {/* Checks */}
        <fieldset disabled={!canWrite}>
          <legend className={labelClass}>這一格的檢查清單</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {checkLabels(project.kind).map(({ key, label }) => (
              <label key={key} className="flex cursor-pointer items-center gap-2 rounded-xl bg-[var(--bg)] px-3 py-2.5 font-bold">
                <input
                  type="checkbox"
                  checked={checks[key]}
                  onChange={(e) => setChecks({ ...checks, [key]: e.target.checked })}
                  className="h-5 w-5 accent-[var(--accent)]"
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <p className={labelClass}>這一格的生圖提示詞（複製失敗時可長按選取下方文字）</p>
          <pre className="max-h-44 select-text overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-[var(--bg)] p-3 text-sm leading-relaxed text-[var(--dim)]">
            {buildPrompt(project, draft)}
          </pre>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void copyPrompt()} className="rounded-xl bg-[var(--surface-alt)] px-4 py-2.5 font-black">
            複製生圖提示詞
          </button>
          <button
            type="button"
            onClick={() => save.mutate()}
            disabled={save.isPending || timingError || !canWrite}
            className="flex-1 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-lg font-black text-[var(--on-accent)] disabled:opacity-50"
          >
            {save.isPending ? "儲存中…" : "儲存這一格"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function PromptTab({
  project,
  stickers,
  notify,
}: {
  project: ProjectDetail;
  stickers: Sticker[];
  notify: (msg: string) => void;
}) {
  const copy = async (text: string, message: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(message);
    } catch {
      notify("複製失敗，請長按選取文字手動複製");
    }
  };
  const all = stickers
    .map((s) => `【第 ${s.slot} 格】\n${buildPrompt(project, s)}`)
    .join("\n\n---\n\n");
  return (
    <section aria-label="生圖提示詞">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-[var(--dim)]">
          備用工具：主要流程是在聊天傳參考照片給助理生成填入；這裡的提示詞是給你自己拿去生圖時用的，
          依角色設定、畫風與每格台詞自動組好，一句一張，逐張檢查文字正確、角色一致。
        </p>
        <button type="button" onClick={() => void copy(all, "整組提示詞已複製")} className="rounded-xl bg-[var(--accent)] px-4 py-2 font-black text-[var(--on-accent)]">
          複製整組提示詞
        </button>
      </div>
      {(!project.character || !project.style) && (
        <p className="mb-3 rounded-xl bg-[var(--surface)] px-3 py-2 text-sm font-bold text-[var(--coral)]">
          提醒：角色設定或畫風還沒填，先到「專案設定」補上，提示詞會更準。
        </p>
      )}
      <div className="grid gap-3 lg:grid-cols-2">
        {stickers.map((s) => (
          <article key={s.id} className="rounded-3xl bg-[var(--surface)] p-4 shadow-sm">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="min-w-0 break-words font-black">
                {String(s.slot).padStart(2, "0")}・{s.phrase || "（未填台詞）"}
              </h3>
              <button type="button" onClick={() => void copy(buildPrompt(project, s), `第 ${s.slot} 格提示詞已複製`)} className="shrink-0 rounded-full bg-[var(--surface-alt)] px-3 py-1 text-sm font-black">
                複製
              </button>
            </div>
            <pre className="whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--dim)]">
              {buildPrompt(project, s)}
            </pre>
          </article>
        ))}
      </div>
    </section>
  );
}

// W-LT3-04: only metadata is retained; blobs are regenerated on demand
// for single download / ZIP packing and released immediately.
interface ExportEntry {
  name: string;
  size: number;
  meta: string;
  kind: "main" | "tab" | "sticker";
  slot: number;
}

function ExportTab({
  canWrite,
  project,
  stickers,
  previewBg,
  saveProject,
  notify,
}: {
  canWrite: boolean;
  project: ProjectDetail;
  stickers: Sticker[];
  previewBg: PreviewBg;
  saveProject: (patch: Partial<Omit<ProjectDetail, "id" | "createdAt" | "updatedAt" | "stickerCount">>, onSuccess?: () => void) => void;
  notify: (msg: string) => void;
}) {
  const [entries, setEntries] = useState<ExportEntry[] | null>(null);
  const [generatedSignature, setGeneratedSignature] = useState("");
  const [generating, setGenerating] = useState(false);
  // W-LT8-01: actual elapsed time of the last generate/ZIP run, shown
  // in the UI so a real-device smoke test can record the true number
  // instead of relying on the desktop simulation in the README.
  const [lastRun, setLastRun] = useState<{ label: string; seconds: number } | null>(null);
  // W-LT9-01/W-LT10-01: per-device calibration from completed generate
  // runs (ms per encoded frame), kept separately for flat vs complex
  // sources (by average source size) because one blended number
  // mispredicts the other class. Persisted in localStorage; values
  // outside a plausible range are ignored on read (W-LT10-02).
  const [calibration, setCalibration] = useState<{ flat: number | null; complex: number | null }>(
    () => ({
      flat: parseCalibratedMsPerFrame(localStorage.getItem("sticker-export-ms-per-frame-flat")),
      complex: parseCalibratedMsPerFrame(
        localStorage.getItem("sticker-export-ms-per-frame-complex"),
      ),
    }),
  );
  const [progress, setProgress] = useState<{ done: number; total: number; label: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Generated blobs are cached until the ZIP download finishes (or the
  // list goes stale / is regenerated / this tab unmounts), so list
  // generation, single-file downloads and ZIP packing never encode the
  // same file twice (W-LT4-04, W-LT6-04). Trade-off: the cache holds
  // roughly the whole ZIP in memory until then; see README.
  const blobCacheRef = useRef<Map<string, Blob>>(new Map());
  const missing = stickers.filter((s) => !s.imageUrl);
  // LT-06: only adopt a main/tab slot that exists AND has an image;
  // otherwise fall back to the first slot with an image.
  const mainSticker =
    stickers.find((s) => s.slot === project.mainSlot && s.imageUrl) ??
    stickers.find((s) => s.imageUrl);
  const tabSticker =
    stickers.find((s) => s.slot === project.tabSlot && s.imageUrl) ?? mainSticker;
  const mainPointerInvalid =
    project.mainSlot !== null && !stickers.some((s) => s.slot === project.mainSlot && s.imageUrl);
  const tabPointerInvalid =
    project.tabSlot !== null && !stickers.some((s) => s.slot === project.tabSlot && s.imageUrl);
  // LT-03: any change to sources or sticker settings makes the generated
  // list stale; ZIP download is blocked until it is regenerated.
  const isStatic = project.kind === "static";
  const signature = JSON.stringify({
    kind: project.kind,
    main: mainSticker?.slot ?? null,
    tab: tabSticker?.slot ?? null,
    stickers: stickers.map((s) => [s.slot, s.imageUrl, s.animType, s.intensity, s.frames, s.seconds, s.loops]),
  });
  const stale = entries !== null && signature !== generatedSignature;
  useEffect(() => {
    if (stale) blobCacheRef.current.clear();
  }, [stale]);
  useEffect(() => () => blobCacheRef.current.clear(), []);
  const oversize = (entries ?? []).filter((e) => e.size > ONE_MB);
  // W-LT8-04/W-LT9-01/W-LT9-02: pre-generation estimate from total
  // frame count and a source-complexity proxy (average source size,
  // which can underestimate busy artwork). The first-run band carries
  // a conservative factor over the desktop simulation (roughly
  // 20-60ms/frame) so a slower phone is less likely to exceed it;
  // after a completed run on this device the band is calibrated from
  // the actual elapsed time. Either way it is a reference hint only.
  const totalFrames = isStatic
    ? stickers.length + 2
    : (mainSticker?.frames ?? 0) + stickers.reduce((sum, s) => sum + s.frames, 0);
  const sizedStickers = stickers.filter((s) => s.imageSize);
  const avgSourceBytes = sizedStickers.length
    ? sizedStickers.reduce((sum, s) => sum + (s.imageSize ?? 0), 0) / sizedStickers.length
    : 0;
  const complexSources = avgSourceBytes > 512 * 1024;
  // W-LT11-01: near the flat/complex boundary (average source size
  // within 0.75x-1.5x of the 512KB threshold) the two classes are
  // similar enough that borrowing the other bucket's calibration —
  // with an even wider band — beats falling back to the uncalibrated
  // conservative estimate. Far from the boundary buckets stay separate.
  const nearBucketBoundary = avgSourceBytes >= 384 * 1024 && avgSourceBytes <= 768 * 1024;
  const ownCalibration = complexSources ? calibration.complex : calibration.flat;
  const borrowedCalibration =
    ownCalibration === null && nearBucketBoundary
      ? complexSources
        ? calibration.flat
        : calibration.complex
      : null;
  const calibratedMsPerFrame = ownCalibration ?? borrowedCalibration;
  // Calibrated band is widened (x0.6-x1.8, borrowed x0.5-x2.0) to
  // absorb within-class variance the proxy cannot see (W-LT10-01).
  const bandLow = borrowedCalibration ? 0.5 : 0.6;
  const bandHigh = borrowedCalibration ? 2.0 : 1.8;
  const estLowSec = calibratedMsPerFrame
    ? Math.max(1, Math.round((totalFrames * calibratedMsPerFrame * bandLow) / 1000))
    : Math.max(1, Math.round((totalFrames * (complexSources ? 45 : 20)) / 1000));
  const estHighSec = calibratedMsPerFrame
    ? Math.max(estLowSec + 1, Math.round((totalFrames * calibratedMsPerFrame * bandHigh) / 1000))
    : Math.max(estLowSec + 1, Math.round((totalFrames * (complexSources ? 135 : 90)) / 1000));
  const highFrameStickers = isStatic ? [] : stickers.filter((s) => s.frames >= 16);
  const zipSize = (entries ?? []).reduce((sum, e) => sum + e.size, 0);

  const generate = async () => {
    if (missing.length > 0) {
      notify(`還有 ${missing.length} 格缺圖：第 ${missing.map((s) => s.slot).join("、")} 格`);
      return;
    }
    if (!mainSticker?.imageUrl || !tabSticker?.imageUrl) {
      notify("請先選主圖與標籤圖來源");
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setGenerating(true);
    const startedAt = performance.now();
    blobCacheRef.current.clear();
    const cacheBlob = async (name: string, make: () => Promise<Blob>): Promise<number> => {
      const blob = await make();
      blobCacheRef.current.set(name, blob);
      return blob.size;
    };
    const total = stickers.length + 2;
    let done = 0;
    // Frames actually encoded, for the cancel message (W-LT9-03).
    let framesDone = 0;
    const tick = (label: string) => {
      done += 1;
      setProgress({ done, total, label });
    };
    const labeling = (label: string) => setProgress({ done, total, label });
    try {
      const out: ExportEntry[] = [];
      labeling("main.png");
      out.push({
        name: "main.png",
        size: await cacheBlob("main.png", () =>
          isStatic
            ? buildStaticPng(mainSticker.imageUrl!, 240, 240, { signal: controller.signal })
            : buildApng(mainSticker.imageUrl!, 240, 240, mainSticker, { signal: controller.signal }),
        ),
        meta: isStatic
          ? `主圖 240×240 靜態 PNG・第 ${mainSticker.slot} 格`
          : `主圖 240×240・第 ${mainSticker.slot} 格・${mainSticker.frames} 格・${mainSticker.seconds} 秒×${mainSticker.loops}`,
        kind: "main",
        slot: mainSticker.slot,
      });
      framesDone += isStatic ? 1 : mainSticker.frames;
      tick("main.png 完成");
      labeling("tab.png");
      out.push({
        name: "tab.png",
        size: await cacheBlob("tab.png", () =>
          buildStaticPng(tabSticker.imageUrl!, 96, 74, { signal: controller.signal }),
        ),
        meta: `標籤圖 96×74・第 ${tabSticker.slot} 格・靜態 PNG`,
        kind: "tab",
        slot: tabSticker.slot,
      });
      tick("tab.png 完成");
      for (const s of stickers) {
        if (!s.imageUrl) continue;
        labeling(`${String(s.slot).padStart(2, "0")}.png`);
        let meta = `320×270・${s.frames} 格・${s.seconds} 秒×${s.loops} 循環・${ANIM_LABELS[s.animType]}`;
        const size = await cacheBlob(`${String(s.slot).padStart(2, "0")}.png`, async () => {
          if (isStatic) {
            const built = await buildStaticStickerPng(s.imageUrl!, { signal: controller.signal });
            meta = `靜態 PNG ${built.width}×${built.height}（最大 370×320、偶數、約 10px 留白）`;
            return built.blob;
          }
          return buildApng(s.imageUrl!, 320, 270, s, { signal: controller.signal });
        });
        out.push({
          name: `${String(s.slot).padStart(2, "0")}.png`,
          size,
          meta,
          kind: "sticker",
          slot: s.slot,
        });
        framesDone += isStatic ? 1 : s.frames;
        tick(`${String(s.slot).padStart(2, "0")}.png 完成`);
      }
      setEntries(out);
      setGeneratedSignature(signature);
      const seconds = (performance.now() - startedAt) / 1000;
      setLastRun({ label: "產生匯出清單", seconds });
      if (!isStatic && totalFrames > 0) {
        const msPerFrame = (seconds * 1000) / totalFrames;
        if (parseCalibratedMsPerFrame(String(msPerFrame)) !== null) {
          const bucket = complexSources ? "complex" : "flat";
          setCalibration((prev) => ({ ...prev, [bucket]: msPerFrame }));
          localStorage.setItem(`sticker-export-ms-per-frame-${bucket}`, String(msPerFrame));
        }
      }
      const over = out.filter((e) => e.size > ONE_MB);
      notify(
        over.length > 0
          ? `${over.map((e) => e.name).join("、")} 超過 1MB，${isStatic ? "請換較簡單的圖或先去背後" : "請減少格數或強度後"}重新產生（耗時 ${seconds.toFixed(1)} 秒）`
          : `匯出清單已產生，規格檢查通過（耗時 ${seconds.toFixed(1)} 秒）`,
      );
    } catch (e) {
      // W-LT8-04: cancelling really stops (the signal is checked every
      // frame and every file); discard the partially generated cache so
      // blobs from these settings can never leak into a later ZIP if
      // settings are reverted to match the old list again.
      blobCacheRef.current.clear();
      if (e instanceof DOMException && e.name === "AbortError") {
        const elapsed = ((performance.now() - startedAt) / 1000).toFixed(1);
        notify(
          `匯出已取消，不會產生檔案（數字為取消前已完成的部分，極快取消可能為 0，代表還沒完成任何一檔就取消）：已產生 ${done}/${total} 檔（${framesDone} 格畫面，耗時 ${elapsed} 秒）已捨棄，清單未更新；「上次耗時」維持前一次完成的紀錄`,
        );
      } else {
        notify(e instanceof Error ? e.message : "匯出產生失敗");
      }
    } finally {
      setGenerating(false);
      setProgress(null);
      abortRef.current = null;
    }
  };

  const regenerate = async (entry: ExportEntry, signal: AbortSignal): Promise<Blob> => {
    const cached = blobCacheRef.current.get(entry.name);
    if (cached) return cached;
    const source = stickers.find((s) => s.slot === entry.slot);
    if (!source?.imageUrl) throw new Error(`第 ${entry.slot} 格圖片已不存在，請重新產生清單`);
    const blob =
      entry.kind === "tab" || (isStatic && entry.kind === "main")
        ? await buildStaticPng(source.imageUrl, entry.kind === "main" ? 240 : 96, entry.kind === "main" ? 240 : 74, { signal })
        : entry.kind === "main"
          ? await buildApng(source.imageUrl, 240, 240, source, { signal })
          : isStatic
            ? (await buildStaticStickerPng(source.imageUrl, { signal })).blob
            : await buildApng(source.imageUrl, 320, 270, source, { signal });
    // Re-verify against the 1MB limit and keep metadata truthful.
    if (blob.size > ONE_MB) {
      throw new Error(`${entry.name} 重新產生後 ${formatBytes(blob.size)} 超過 1MB，${isStatic ? "請換較簡單的圖或先去背後" : "請減少格數或強度後"}重新產生清單`);
    }
    if (blob.size !== entry.size) {
      setEntries((prev) =>
        prev?.map((e) => (e.name === entry.name ? { ...e, size: blob.size } : e)) ?? prev,
      );
    }
    // Cache the regenerated blob for the ZIP only while the list is
    // fresh; caching a stale-settings blob could leak into a later ZIP
    // if settings are reverted to match the signature again.
    if (!stale) blobCacheRef.current.set(entry.name, blob);
    return blob;
  };

  const downloadSingle = async (entry: ExportEntry) => {
    const controller = new AbortController();
    abortRef.current = controller;
    setGenerating(true);
    try {
      const blob = await regenerate(entry, controller.signal);
      downloadBlob(blob, entry.name);
      // W-LT6-04: keep the cached blob so a later ZIP download does not
      // re-encode this file; the cache is released after the ZIP
      // finishes, when the list goes stale, or on unmount.
      notify(`${entry.name} 已下載（${formatBytes(blob.size)}）`);
    } catch (e) {
      notify(
        e instanceof DOMException && e.name === "AbortError"
          ? `${entry.name} 下載已取消`
          : e instanceof Error
            ? e.message
            : "下載失敗",
      );
    } finally {
      setGenerating(false);
      abortRef.current = null;
    }
  };

  const downloadZip = async () => {
    if (!entries || oversize.length > 0 || stale) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setGenerating(true);
    const startedAt = performance.now();
    let doneCount = 0;
    try {
      const builder = new ZipBuilder();
      for (const entry of entries) {
        setProgress({ done: doneCount, total: entries.length, label: `打包 ${entry.name}` });
        const blob = await regenerate(entry, controller.signal);
        await builder.add(entry.name, blob, controller.signal);
        // Keep the cache until the ZIP finishes, so cancelling mid-pack
        // and retrying does not re-encode already-packed files.
        doneCount += 1;
        setProgress({ done: doneCount, total: entries.length, label: `打包 ${entry.name} 完成` });
      }
      const zip = builder.finish();
      blobCacheRef.current.clear();
      const seconds = (performance.now() - startedAt) / 1000;
      setLastRun({ label: "打包 ZIP", seconds });
      downloadBlob(zip, `${project.title || "line-stickers"}.zip`);
      notify(`ZIP 已下載（${formatBytes(zip.size)}，耗時 ${seconds.toFixed(1)} 秒），可上傳 LINE Creators Market`);
    } catch (e) {
      notify(
        e instanceof DOMException && e.name === "AbortError"
          ? `打包已取消，不會下載 ZIP（數字為取消前已完成的部分，極快取消可能為 0，代表還沒完成任何一檔就取消）：已打包 ${doneCount}/${entries.length} 檔，快取保留可直接重試；「上次耗時」維持前一次完成的紀錄`
          : e instanceof Error
            ? e.message
            : "打包失敗",
      );
    } finally {
      setGenerating(false);
      setProgress(null);
      abortRef.current = null;
    }
  };

  const slotOptions = stickers.filter((s) => s.imageUrl);

  return (
    <section aria-label="匯出與送審" className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-3xl bg-[var(--surface)] p-4 shadow-sm">
          <h3 className="mb-3 font-black">主圖與標籤圖</h3>
          {(mainPointerInvalid || tabPointerInvalid) && (
            <p className="mb-3 rounded-xl bg-[var(--surface-alt)] px-3 py-2 text-sm font-bold text-[var(--coral)]">
              原先選的{mainPointerInvalid ? "主圖" : ""}{mainPointerInvalid && tabPointerInvalid ? "／" : ""}{tabPointerInvalid ? "標籤圖" : ""}
              來源格已無圖片，已自動改用有圖的格子，請確認後重新選擇。
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass} htmlFor="main-slot">主圖來源（240×240 {isStatic ? "PNG" : "APNG"}）</label>
              <select
                id="main-slot"
                className={inputClass}
                value={mainSticker?.slot ?? ""}
                disabled={!canWrite}
                onChange={(e) => saveProject({ mainSlot: Number(e.target.value) })}
              >
                {slotOptions.length === 0 && <option value="">尚無圖片</option>}
                {slotOptions.map((s) => (
                  <option key={s.id} value={s.slot}>第 {s.slot} 格・{s.phrase}</option>
                ))}
              </select>
              <div className={`mt-2 flex aspect-square items-end justify-center overflow-hidden rounded-2xl [container-type:inline-size] ${bgClass(previewBg)}`}>
                {mainSticker?.imageUrl && (
                  <img src={mainSticker.imageUrl} alt="主圖預覽" className={isStatic ? "max-h-[92%] max-w-[92%] object-contain" : "sticker-anim object-contain"} style={isStatic ? undefined : animStyle(mainSticker, true)} />
                )}
              </div>
            </div>
            <div>
              <label className={labelClass} htmlFor="tab-slot">標籤圖來源（96×74 PNG）</label>
              <select
                id="tab-slot"
                className={inputClass}
                value={tabSticker?.slot ?? ""}
                disabled={!canWrite}
                onChange={(e) => saveProject({ tabSlot: Number(e.target.value) })}
              >
                {slotOptions.length === 0 && <option value="">尚無圖片</option>}
                {slotOptions.map((s) => (
                  <option key={s.id} value={s.slot}>第 {s.slot} 格・{s.phrase}</option>
                ))}
              </select>
              <div className={`mt-2 flex aspect-[96/74] items-center justify-center overflow-hidden rounded-2xl ${bgClass(previewBg)}`}>
                {tabSticker?.imageUrl && (
                  <img src={tabSticker.imageUrl} alt="標籤圖預覽" className="max-h-[92%] max-w-[92%] object-contain" />
                )}
              </div>
              <p className="mt-1 text-xs text-[var(--dim)]">標籤圖是靜態小圖，選臉大、字少的格子最清楚。</p>
            </div>
          </div>
        </div>

        <div className="rounded-3xl bg-[var(--surface)] p-4 shadow-sm">
          <h3 className="mb-2 font-black">LINE {KIND_LABELS[project.kind]}貼圖規格</h3>
          {isStatic ? (
            <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed">
              <li>張數 8／16／24 張（官方靜態另支援 32／40 張），最大 370×320 PNG</li>
              <li>寬高為偶數，四周約 10px 留白，透明背景</li>
              <li>每檔 ≤ 1MB，ZIP ≤ 60MB</li>
              <li>主圖 240×240 PNG，標籤圖 96×74 PNG</li>
              <li>ZIP 根目錄放 main.png、tab.png、01.png…，不要子資料夾</li>
            </ul>
          ) : (
            <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed">
              <li>張數 8／16／24 張，最大 320×270，寬或高至少一邊 270px</li>
              <li>每張 5–20 格，播放秒數為整數，秒數 × 循環 ≤ 4 秒</li>
              <li>每檔 ≤ 1MB，ZIP ≤ 60MB，透明背景</li>
              <li>主圖 240×240 APNG，標籤圖 96×74 PNG</li>
              <li>ZIP 根目錄放 main.png、tab.png、01.png…，不要子資料夾</li>
            </ul>
          )}
          <a href={GUIDELINE_URLS[project.kind]} target="_blank" rel="noreferrer" className="mt-2 inline-block font-black text-[var(--accent-deep)] underline">
            LINE 官方{KIND_LABELS[project.kind]}貼圖製作準則 ↗
          </a>
          <p className="mt-2 rounded-xl bg-[var(--surface-alt)] px-3 py-2 text-sm font-bold">
            送審提醒：若圖片由 AI 生成，送審時要誠實申報 AI 使用。
          </p>
        </div>
      </div>

      <div className="rounded-3xl bg-[var(--surface)] p-4 shadow-sm">
        <h3 className="mb-2 font-black">產生匯出清單與打包 ZIP</h3>
        {missing.length > 0 ? (
          <p className="rounded-xl bg-[var(--surface-alt)] px-3 py-2 font-bold text-[var(--coral)]">
            缺圖的格子：第 {missing.map((s) => s.slot).join("、")} 格（共 {missing.length} 格），補齊後才能整組匯出。
          </p>
        ) : (
          <p className="text-sm text-[var(--dim)]">全部 {stickers.length} 格都有圖片，可以產生匯出清單檢查每檔大小。</p>
        )}
        {stale && (
          <p className="mt-2 rounded-xl bg-[var(--surface-alt)] px-3 py-2 font-bold text-[var(--coral)]">
            主圖／標籤來源或貼圖設定已變更，下方清單是舊的，請重新產生後再下載 ZIP。
          </p>
        )}
        {missing.length === 0 && (
          <p className="mt-2 text-sm text-[var(--dim)]">
            預估：共 {totalFrames} {isStatic ? "檔靜態 PNG" : "格畫面"}要編碼{complexSources ? "，原圖平均偏大、畫面較複雜" : ""}，
            約 {estLowSec}–{estHighSec} 秒
            {calibratedMsPerFrame
              ? borrowedCalibration
                ? `（原圖大小接近平塗／複雜分界，借用這台裝置${complexSources ? "平塗圖" : "複雜圖"}校準，區間較寬、僅供參考）`
                : `（已依這台裝置${complexSources ? "複雜圖" : "平塗圖"}上次實際耗時校準）`
              : "（首次以桌面模擬加保守係數估計，真機可能更久；完成一次後會以實際耗時校準下次預估）"}
            。複雜度以原圖平均大小粗估、可能低估，預估僅供參考。
            產生中可隨時按「取消匯出」停止，已產生的部分會捨棄。
            {highFrameStickers.length > 0 &&
              `第 ${highFrameStickers.map((s) => s.slot).join("、")} 格格數偏高（≥16 格），單檔容易超過 1MB，產生後會逐檔標示。`}
          </p>
        )}
        {lastRun && (
          <p className="mt-2 text-sm font-bold text-[var(--dim)]" role="status">
            上次完成{lastRun.label}實際耗時 {lastRun.seconds.toFixed(1)} 秒（這台裝置的真實數字；取消不會更新這個數字）
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => void generate()} disabled={generating || missing.length > 0} className="rounded-xl bg-[var(--accent)] px-5 py-2.5 font-black text-[var(--on-accent)] disabled:opacity-50">
            {generating ? "產生中…" : stale ? "重新產生匯出清單" : "產生匯出清單（檢查規格）"}
          </button>
          <button type="button" onClick={() => void downloadZip()} disabled={!entries || oversize.length > 0 || stale || generating} className="rounded-xl bg-[var(--text)] px-5 py-2.5 font-black text-[var(--bg)] disabled:opacity-40">
            下載整組 ZIP{entries && !stale ? `（${formatBytes(zipSize)}）` : ""}
          </button>
          {generating && (
            <button type="button" onClick={() => abortRef.current?.abort()} className="rounded-xl bg-[var(--surface-alt)] px-5 py-2.5 font-black text-[var(--coral)]">
              取消匯出
            </button>
          )}
        </div>
        {progress && (
          <div className="mt-3" role="status" aria-label={`匯出進度 ${progress.done}/${progress.total}`}>
            <ProgressBar label={`匯出中 ${progress.done}/${progress.total}・${progress.label}`} value={progress.total ? progress.done / progress.total : 0} />
          </div>
        )}
        {oversize.length > 0 && !stale && (
          <p className="mt-2 font-bold text-[var(--coral)]">
            超過 1MB：{oversize.map((e) => `${e.name}（${formatBytes(e.size)}）`).join("、")}。
            請到該格減少格數或降低強度，再重新產生。
          </p>
        )}
        {entries && (
          <ul className={`mt-3 divide-y divide-[var(--border)] ${stale ? "opacity-50" : ""}`}>
            {entries.map((entry) => (
              <li key={entry.name} className="flex items-center justify-between gap-2 py-2 text-sm">
                <span className="min-w-0">
                  <span className="font-black">{entry.name}</span>
                  <span className="block break-words text-[var(--dim)]">{entry.meta}</span>
                </span>
                <span className={`shrink-0 font-black ${entry.size > ONE_MB ? "text-[var(--coral)]" : ""}`}>
                  {formatBytes(entry.size)}
                </span>
                <button type="button" onClick={() => void downloadSingle(entry)} disabled={stale || generating} aria-label={`下載 ${entry.name}`} className="shrink-0 rounded-full bg-[var(--surface-alt)] px-3 py-1 font-black disabled:opacity-40">
                  下載
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="rounded-3xl bg-[var(--surface)] p-4 shadow-sm">
        <h3 className="mb-3 font-black">送審檢查清單</h3>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {SUBMISSION_LABELS.map(({ key, label }) => (
            <label key={key} className="flex cursor-pointer items-center gap-2 rounded-xl bg-[var(--bg)] px-3 py-2.5 font-bold">
              <input
                type="checkbox"
                checked={project.submission[key]}
                disabled={!canWrite}
                onChange={(e) =>
                  saveProject({ submission: { ...project.submission, [key]: e.target.checked } })
                }
                className="h-5 w-5 accent-[var(--accent)]"
              />
              {label}
            </label>
          ))}
        </div>
      </div>
    </section>
  );
}

function SettingsTab({
  canWrite,
  project,
  saveProject,
  notify,
  invalidate,
  onDeleted,
}: {
  canWrite: boolean;
  project: ProjectDetail;
  saveProject: (patch: Partial<Omit<ProjectDetail, "id" | "createdAt" | "updatedAt" | "stickerCount">>, onSuccess?: () => void) => void;
  notify: (msg: string) => void;
  invalidate: () => void;
  onDeleted: () => void;
}) {
  const [title, setTitle] = useState(project.title);
  const [character, setCharacter] = useState(project.character);
  const [style, setStyle] = useState(project.style);
  const [status, setStatus] = useState<Status>(project.status);
  const [confirmCount, setConfirmCount] = useState<8 | 16 | 24 | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Sync local form only when switching projects; refetches of the same
  // project must not overwrite what the user is typing. Saving carries
  // expectedUpdatedAt, so a concurrent edit surfaces as a conflict error.
  const syncedProjectId = useRef(project.id);
  useEffect(() => {
    if (syncedProjectId.current === project.id) return;
    syncedProjectId.current = project.id;
    setTitle(project.title);
    setCharacter(project.character);
    setStyle(project.style);
    setStatus(project.status);
  }, [project.id, project.title, project.character, project.style, project.status]);

  const setCount = useMutation({
    mutationFn: (count: 8 | 16 | 24) => api.setProjectCount({ id: project.id, stickerCount: count }),
    onSuccess: (_data, count) => {
      invalidate();
      setConfirmCount(null);
      notify(`已改為 ${count} 張`);
    },
    onError: (e) => notify(e instanceof Error ? e.message : "調整張數失敗"),
  });

  const deleteProject = useMutation({
    mutationFn: () => api.deleteProject({ id: project.id }),
    onSuccess: () => {
      invalidate();
      onDeleted();
      notify("專案已刪除");
    },
    onError: (e) => notify(e instanceof Error ? e.message : "刪除失敗"),
  });

  return (
    <section aria-label="專案設定" className="space-y-4">
      <form
        className="space-y-4 rounded-3xl bg-[var(--surface)] p-4 shadow-sm"
        onSubmit={(e) => {
          e.preventDefault();
          if (!title.trim()) {
            notify("請輸入專案標題");
            return;
          }
          saveProject({ title: title.trim(), character, style, status }, () =>
            notify("專案設定已儲存"),
          );
        }}
      >
        <div>
          <label className={labelClass} htmlFor="set-title">專案標題</label>
          <input {...FIELDS.updateProject.title} id="set-title" disabled={!canWrite} className={inputClass} value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div>
          <label className={labelClass} htmlFor="set-character">角色設定</label>
          <textarea {...FIELDS.updateProject.character} id="set-character" disabled={!canWrite} className={inputClass} rows={2} value={character} onChange={(e) => setCharacter(e.target.value)} />
        </div>
        <div>
          <label className={labelClass} htmlFor="set-style">畫風／線條風格</label>
          <input {...FIELDS.updateProject.style} id="set-style" disabled={!canWrite} className={inputClass} value={style} onChange={(e) => setStyle(e.target.value)} />
        </div>
        <div>
          <label className={labelClass} htmlFor="set-status">狀態</label>
          <select id="set-status" disabled={!canWrite} className={inputClass} value={status} onChange={(e) => setStatus(e.target.value as Status)}>
            {(Object.keys(STATUS_LABELS) as Status[]).map((key) => (
              <option key={key} value={key}>{STATUS_LABELS[key]}</option>
            ))}
          </select>
        </div>
        <button type="submit" disabled={!canWrite} className="rounded-xl bg-[var(--accent)] px-6 py-2.5 font-black text-[var(--on-accent)] disabled:opacity-50">
          儲存設定
        </button>
      </form>

      <div className="rounded-3xl bg-[var(--surface)] p-4 shadow-sm">
        <h3 className="mb-1 font-black">貼圖張數（目前 {project.stickerCount} 張）</h3>
        <p className="mb-3 text-sm text-[var(--dim)]">增加張數會保留既有資料並新增空白格；減少張數會移除尾段格子與圖片。</p>
        <div className="flex gap-2">
          {([8, 16, 24] as const).map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={project.stickerCount === n}
              disabled={project.stickerCount === n || setCount.isPending || !canWrite}
              onClick={() => {
                if (n < project.stickerCount) setConfirmCount(n);
                else setCount.mutate(n);
              }}
              className={`flex-1 rounded-xl py-2 font-black ${project.stickerCount === n ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface-alt)]"} disabled:opacity-60`}
            >
              {n} 張
            </button>
          ))}
        </div>
      </div>

      <div className="rounded-3xl bg-[var(--surface)] p-4 shadow-sm">
        <h3 className="mb-1 font-black text-[var(--coral)]">刪除專案</h3>
        <p className="mb-3 text-sm text-[var(--dim)]">會連同所有貼圖格與上傳圖片一起刪除，不可復原。</p>
        <button type="button" onClick={() => setConfirmDelete(true)} disabled={!canWrite} className="rounded-xl bg-[var(--coral)] px-5 py-2.5 font-black text-white disabled:opacity-50">
          刪除這個專案
        </button>
      </div>

      {confirmCount !== null && (
        <Modal title="確認減少張數" onClose={() => setConfirmCount(null)}>
          <p className="leading-relaxed">
            從 {project.stickerCount} 張改為 {confirmCount} 張，會移除第 {confirmCount + 1}–
            {project.stickerCount} 格的台詞、設定與圖片，不可復原。確定嗎？
          </p>
          <div className="mt-4 flex gap-2">
            <button type="button" onClick={() => setConfirmCount(null)} className="flex-1 rounded-xl bg-[var(--surface-alt)] py-2.5 font-black">
              取消
            </button>
            <button type="button" onClick={() => setCount.mutate(confirmCount)} disabled={setCount.isPending} className="flex-1 rounded-xl bg-[var(--coral)] py-2.5 font-black text-white disabled:opacity-50">
              確定移除尾段
            </button>
          </div>
        </Modal>
      )}

      {confirmDelete && (
        <Modal title="確認刪除專案" onClose={() => setConfirmDelete(false)}>
          <p className="min-w-0 break-words leading-relaxed">
            「{project.title}」會連同 {project.stickerCount} 格貼圖與所有上傳圖片一起刪除，不可復原。確定嗎？
          </p>
          <div className="mt-4 flex gap-2">
            <button type="button" onClick={() => setConfirmDelete(false)} className="flex-1 rounded-xl bg-[var(--surface-alt)] py-2.5 font-black">
              取消
            </button>
            <button type="button" onClick={() => deleteProject.mutate()} disabled={deleteProject.isPending} className="flex-1 rounded-xl bg-[var(--coral)] py-2.5 font-black text-white disabled:opacity-50">
              確定刪除
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
