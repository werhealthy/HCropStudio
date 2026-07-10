import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  ArrowLeft,
  Check,
  Download,
  FilePlus2,
  FolderOpen,
  Home,
  Image as ImageIcon,
  Layers3,
  Loader2,
  Maximize2,
  RefreshCw,
  Upload,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { cn, formatBytes } from "@/lib/utils";

type Step = "templates" | "images" | "formats" | "creating" | "review" | "finalizing" | "output";

type MasterFormat = {
  id: string;
  label: string;
  width: number;
  height: number;
  ratio: string;
};

type MasterState = {
  exists: boolean;
  ok: boolean;
  formats: MasterFormat[];
  errors?: string[];
  fileName?: string;
  size?: number;
  analyzedAt?: string;
  message?: string;
  masterFolder?: string;
  availableMasters?: Array<{
    fileName: string;
    size: number;
    active: boolean;
  }>;
};


type MasterSummary = {
  fileName: string;
  size: number;
  modifiedAt?: string;
  analyzed?: boolean;
  ok?: boolean;
  formatCount?: number;
  formats?: MasterFormat[];
  errors?: string[];
};

type MastersResponse = {
  ok: boolean;
  masters: MasterSummary[];
  masterFolder?: string;
  message?: string;
};
type ImageItem = {
  id: string;
  file: File;
  previewUrl: string;
  formats: string[];
};

type WorkPreview = {
  formatId: string;
  formatLabel: string;
  jpgName: string;
  jpgRelativePath: string;
  jpgUrl: string;
  width: number;
  height: number;
  updatedAt?: string;
};

type WorkItem = {
  id: string;
  inputName: string;
  status: "ready" | "error";
  formats: string[];
  workName: string;
  workRelativePath: string | null;
  workUrl?: string;
  previews: WorkPreview[];
  previewUpdatedAt?: string;
  previewErrors?: Array<{ formatId?: string; error: string }>;
  error?: string;
};

type FinalOutput = {
  formatId: string;
  formatLabel: string;
  psdName: string;
  psdRelativePath: string;
  psdUrl?: string;
  psdBytes?: number;
  jpgName: string;
  jpgRelativePath: string;
  jpgUrl: string;
  jpegBytes: number;
  jpegQuality: number;
  width: number;
  height: number;
};

type FinalItem = {
  id: string;
  inputName: string;
  status: "exported" | "error";
  workName: string;
  workRelativePath: string;
  workUrl?: string;
  outputs: FinalOutput[];
  error?: string;
};


type ApiResult<T> = {
  response: Response;
  data: T;
};

function getApiBases() {
  if (typeof window === "undefined") return [""];
  return window.location.port === "4177" ? [""] : ["", "http://127.0.0.1:4177"];
}

function apiHref(endpoint: string) {
  if (typeof window === "undefined" || window.location.port === "4177") return endpoint;
  return `http://127.0.0.1:4177${endpoint}`;
}

async function requestJson<T = Record<string, unknown>>(endpoint: string, init?: RequestInit): Promise<ApiResult<T>> {
  let lastError: Error | null = null;

  for (const base of getApiBases()) {
    try {
      const response = await fetch(`${base}${endpoint}`, init);
      const raw = await response.text();
      const contentType = response.headers.get("content-type") || "";
      const looksLikeHtml = /<!doctype\s+html|<html/i.test(raw);

      if (looksLikeHtml || (!contentType.includes("application/json") && raw.trim().startsWith("<"))) {
        lastError = new Error(
          "Il server HCropStudio non sta rispondendo con l’API aggiornata. Chiudi il vecchio processo, riavvia l’app e riprova.",
        );
        continue;
      }

      let data: T;
      try {
        data = (raw ? JSON.parse(raw) : {}) as T;
      } catch {
        throw new Error("Il server ha restituito una risposta non leggibile.");
      }

      return { response, data };
    } catch (error) {
      lastError = error instanceof Error ? error : new Error("Server HCropStudio non raggiungibile.");
    }
  }

  throw lastError || new Error("Server HCropStudio non raggiungibile.");
}

const navigationSteps = [
  { id: "templates", label: "Template" },
  { id: "images", label: "Immagini" },
  { id: "formats", label: "Formati" },
  { id: "review", label: "Rifinitura" },
  { id: "output", label: "Output" },
] as const;

const titles: Record<Step, string> = {
  templates: "Scegli template",
  images: "Carica immagini",
  formats: "Scegli formati",
  creating: "Creo i PSD",
  review: "Rifinisci i crop",
  finalizing: "Preparo gli output",
  output: "Output",
};

function stepIndex(step: Step) {
  if (step === "templates") return 0;
  if (step === "images") return 1;
  if (step === "formats" || step === "creating") return 2;
  if (step === "review" || step === "finalizing") return 3;
  if (step === "output") return 4;
  return 4;
}

export default function App() {
  const [step, setStep] = useState<Step>("templates");
  const [masters, setMasters] = useState<MasterSummary[]>([]);
  const [masterFolder, setMasterFolder] = useState("workspace/master");
  const [master, setMaster] = useState<MasterState | null>(null);
  const [loadingMaster, setLoadingMaster] = useState(true);
  const [uploadingMaster, setUploadingMaster] = useState(false);
  const [images, setImages] = useState<ImageItem[]>([]);
  const [runId, setRunId] = useState<string>("");
  const [workItems, setWorkItems] = useState<WorkItem[]>([]);
  const [selectedWorkIds, setSelectedWorkIds] = useState<string[]>([]);
  const [refreshingPreviews, setRefreshingPreviews] = useState(false);
  const [finalItems, setFinalItems] = useState<FinalItem[]>([]);
  const [uiError, setUiError] = useState("");
  const imageInputRef = useRef<HTMLInputElement>(null);
  const openedWorkIdsRef = useRef<string[]>([]);
  const leftAppRef = useRef(false);
  const previewRefreshInFlightRef = useRef(false);

  const currentStepIndex = stepIndex(step);
  const totalSelectedOutputs = useMemo(
    () => images.reduce((total, item) => total + item.formats.length, 0),
    [images],
  );
  const allFormatsSelected = useMemo(
    () =>
      Boolean(master?.formats.length) &&
      images.length > 0 &&
      images.every((item) => item.formats.length === master?.formats.length),
    [images, master],
  );

  useEffect(() => {
    loadMasters();
  }, []);

  useEffect(() => {
    function handleBlur() {
      if (previewRefreshInFlightRef.current) return;
      if (step === "review" && openedWorkIdsRef.current.length > 0) leftAppRef.current = true;
    }

    function handleFocus() {
      if (
        step !== "review" ||
        previewRefreshInFlightRef.current ||
        !leftAppRef.current ||
        openedWorkIdsRef.current.length === 0
      ) return;

      // Consuma la richiesta una sola volta prima di avviare Photoshop.
      // In questo modo il focus usato per rigenerare le preview non crea un loop.
      const ids = [...openedWorkIdsRef.current];
      openedWorkIdsRef.current = [];
      leftAppRef.current = false;
      window.setTimeout(() => refreshWorkPreviews(ids), 450);
    }

    window.addEventListener("blur", handleBlur);
    window.addEventListener("focus", handleFocus);
    return () => {
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("focus", handleFocus);
    };
  }, [step, runId]);

  async function loadMasters() {
    setLoadingMaster(true);
    setUiError("");
    try {
      const { response, data } = await requestJson<MastersResponse>("/api/masters");
      if (!response.ok) throw new Error(data.message || "Non riesco a leggere i template.");
      const nextMasters = data.masters || [];
      const nextMasterFolder = data.masterFolder || "workspace/master";
      setMasters(nextMasters);
      setMasterFolder(nextMasterFolder);

      const rememberedFileName = window.localStorage.getItem("hcrop-last-template");
      const remembered = nextMasters.find(
        (item) =>
          item.fileName === rememberedFileName &&
          item.analyzed &&
          item.ok &&
          Array.isArray(item.formats) &&
          item.formats.length > 0,
      );
      if (remembered?.formats) {
        setMaster({
          exists: true,
          ok: true,
          fileName: remembered.fileName,
          size: remembered.size,
          formats: remembered.formats,
          analyzedAt: remembered.modifiedAt,
          masterFolder: nextMasterFolder,
        });
      }
    } catch (error) {
      setUiError(error instanceof Error ? error.message : "Non riesco a leggere i template.");
    } finally {
      setLoadingMaster(false);
    }
  }

  async function selectTemplate(fileName: string) {
    if (master?.fileName === fileName && master.ok) return;
    setLoadingMaster(true);
    setUiError("");

    const cachedTemplate = masters.find(
      (item) =>
        item.fileName === fileName &&
        item.analyzed &&
        item.ok &&
        Array.isArray(item.formats) &&
        item.formats.length > 0,
    );

    if (cachedTemplate?.formats) {
      setMaster({
        exists: true,
        ok: true,
        fileName: cachedTemplate.fileName,
        size: cachedTemplate.size,
        formats: cachedTemplate.formats,
        analyzedAt: cachedTemplate.modifiedAt,
        masterFolder,
      });
      window.localStorage.setItem("hcrop-last-template", cachedTemplate.fileName);
      setImages((current) => current.map((item) => ({ ...item, formats: [] })));
      setLoadingMaster(false);
      return;
    }

    try {
      const { response, data } = await requestJson<MasterState>(
        `/api/masters/${encodeURIComponent(fileName)}`,
      );
      if (!response.ok || !data.ok) {
        const detail = data.errors?.[0] || data.message || "Template non valido.";
        throw new Error(detail);
      }
      setMaster(data);
      window.localStorage.setItem("hcrop-last-template", data.fileName || fileName);
      setImages((current) => current.map((item) => ({ ...item, formats: [] })));
      setMasters((current) =>
        current.map((item) =>
          item.fileName === data.fileName
            ? { ...item, analyzed: true, ok: true, formatCount: data.formats.length, formats: data.formats }
            : item,
        ),
      );
    } catch (error) {
      setMaster(null);
      setUiError(error instanceof Error ? error.message : "Analisi del template non riuscita.");
    } finally {
      setLoadingMaster(false);
    }
  }

  async function uploadTemplate(file: File | null) {
    if (!file) return;
    setUploadingMaster(true);
    setUiError("");
    try {
      const formData = new FormData();
      formData.append("master", file);
      const { response, data } = await requestJson<MasterState & { masters?: MasterSummary[] }>(
        "/api/masters",
        { method: "POST", body: formData },
      );
      if (!response.ok || !data.ok) throw new Error(data.errors?.[0] || data.message || "Import non riuscito.");
      setMaster(data);
      if (data.fileName) window.localStorage.setItem("hcrop-last-template", data.fileName);
      setMasters(data.masters || []);
      setImages((current) => current.map((item) => ({ ...item, formats: [] })));
    } catch (error) {
      setUiError(error instanceof Error ? error.message : "Import del template non riuscito.");
    } finally {
      setUploadingMaster(false);
    }
  }

  function handleImagesUpload(fileList: FileList | null) {
    if (!fileList || !master?.ok) return;
    setUiError("");

    const incoming = Array.from(fileList);
    const valid = incoming.filter((file) => /\.(jpg|jpeg|png|tif|tiff|webp)$/i.test(file.name));
    if (valid.length !== incoming.length) {
      setUiError("Alcuni file sono stati ignorati. Usa JPG, PNG, TIFF o WEBP.");
    }

    setImages((current) => {
      const existingKeys = new Set(
        current.map((item) => `${item.file.name}:${item.file.size}:${item.file.lastModified}`),
      );
      const newItems = valid
        .filter((file) => !existingKeys.has(`${file.name}:${file.size}:${file.lastModified}`))
        .map((file, index) => ({
          id: `image-${Date.now()}-${index + 1}`,
          file,
          previewUrl: URL.createObjectURL(file),
          formats: [],
        }));
      return [...current, ...newItems];
    });
  }

  function removeImage(imageId: string) {
    setImages((current) => {
      const target = current.find((item) => item.id === imageId);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return current.filter((item) => item.id !== imageId);
    });
  }

  function toggleAllImageFormats() {
    if (!master?.formats.length || images.length === 0) return;
    const nextFormats = allFormatsSelected ? [] : master.formats.map((format) => format.id);
    setImages((current) => current.map((item) => ({ ...item, formats: [...nextFormats] })));
    setUiError("");
  }

  function toggleImageFormat(imageId: string, formatId: string) {
    setImages((current) =>
      current.map((item) => {
        if (item.id !== imageId) return item;
        const formats = item.formats.includes(formatId)
          ? item.formats.filter((id) => id !== formatId)
          : [...item.formats, formatId];
        return { ...item, formats };
      }),
    );
  }

  async function createWorkFiles() {
    if (images.some((item) => item.formats.length === 0)) {
      setUiError("Ogni immagine deve avere almeno un formato.");
      return;
    }

    setStep("creating");
    setUiError("");
    try {
      if (!master?.fileName) throw new Error("Seleziona un template prima di creare i PSD.");
      const formData = new FormData();
      formData.append("masterFileName", master.fileName);
      formData.append(
        "selectionPlan",
        JSON.stringify(images.map((item) => ({ id: item.id, formats: item.formats }))),
      );
      images.forEach((item) => formData.append("images", item.file));
      const { response, data } = await requestJson<any>("/api/work-runs", {
        method: "POST",
        body: formData,
      });
      const firstItemError = data.errors?.[0];
      const detailedError = firstItemError
        ? `${firstItemError.inputName || "Immagine"}: ${firstItemError.error || "creazione del PSD non riuscita."}`
        : data.message;
      if (!response.ok) throw new Error(detailedError || "Creazione dei PSD non riuscita.");
      if (!data.workItems?.length) throw new Error(detailedError || "Photoshop non ha restituito PSD di lavorazione.");

      setRunId(data.runId);
      setWorkItems(data.workItems);
      setSelectedWorkIds([]);
      if (data.errors?.length) setUiError(`${data.workItems.length} PSD creati. ${data.errors.length} immagini non sono state elaborate.`);
      setStep("review");
    } catch (error) {
      setUiError(error instanceof Error ? error.message : "Creazione dei PSD non riuscita.");
      setStep("formats");
    }
  }

  async function openFile(relativePath: string | null | undefined) {
    if (!runId || !relativePath) return;
    setUiError("");
    try {
      const { response, data } = await requestJson<any>("/api/open", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId, relativePath }),
      });
      if (!response.ok) throw new Error(data.message || "Non riesco ad aprire il file.");
    } catch (error) {
      setUiError(error instanceof Error ? error.message : "Apertura del PSD non riuscita.");
    }
  }

  async function openWorkItem(item: WorkItem) {
    if (!item.workRelativePath) return;
    openedWorkIdsRef.current = [item.id];
    await openFile(item.workRelativePath);
  }

  async function openSelectedWorkItems() {
    const selectedItems = workItems.filter(
      (item) => selectedWorkIds.includes(item.id) && item.workRelativePath,
    );
    if (selectedItems.length === 0) {
      setUiError("Seleziona almeno un PSD da aprire.");
      return;
    }

    setUiError("");
    openedWorkIdsRef.current = selectedItems.map((item) => item.id);
    try {
      const { response, data } = await requestJson<any>("/api/open-many", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          runId,
          relativePaths: selectedItems.map((item) => item.workRelativePath),
        }),
      });
      if (!response.ok) throw new Error(data.message || "Non riesco ad aprire i PSD selezionati.");
    } catch (error) {
      setUiError(error instanceof Error ? error.message : "Apertura dei PSD non riuscita.");
    }
  }

  async function refreshWorkPreviews(ids: string[]) {
    if (!runId || ids.length === 0 || previewRefreshInFlightRef.current) return;
    previewRefreshInFlightRef.current = true;
    setRefreshingPreviews(true);
    setUiError("");
    try {
      const { response, data } = await requestJson<any>(
        `/api/runs/${encodeURIComponent(runId)}/previews`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids }),
        },
      );
      if (!response.ok) throw new Error(data.message || "Aggiornamento anteprime non riuscito.");
      const updated = new Map<string, WorkItem>((data.workItems || []).map((item: WorkItem) => [item.id, item]));
      setWorkItems((current) => current.map((item) => updated.get(item.id) || item));
    } catch (error) {
      setUiError(error instanceof Error ? error.message : "Aggiornamento anteprime non riuscito.");
    } finally {
      previewRefreshInFlightRef.current = false;
      setRefreshingPreviews(false);
    }
  }

  function toggleWorkSelection(id: string) {
    setSelectedWorkIds((current) =>
      current.includes(id) ? current.filter((itemId) => itemId !== id) : [...current, id],
    );
  }

  async function exportAllJpegs() {
    if (!runId) return;
    setStep("finalizing");
    setUiError("");
    try {
      const { response, data } = await requestJson<any>(
        `/api/runs/${encodeURIComponent(runId)}/finalize`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        },
      );
      if (!response.ok) throw new Error(data.message || "Esportazione non riuscita.");
      setFinalItems(data.finalItems || []);
      if (data.errors?.length) setUiError(`${data.errors.length} PSD non sono stati esportati.`);
      setStep("output");
    } catch (error) {
      setUiError(error instanceof Error ? error.message : "Esportazione JPEG non riuscita.");
      setStep("review");
    }
  }

  function goBack() {
    setUiError("");
    if (step === "images") setStep("templates");
    if (step === "formats") setStep("images");
    if (step === "review") setStep("formats");
    if (step === "output") setStep("review");
  }

  function reset() {
    if (runId) {
      void requestJson(`/api/runs/${encodeURIComponent(runId)}/previews`, { method: "DELETE" }).catch(() => undefined);
    }
    images.forEach((item) => URL.revokeObjectURL(item.previewUrl));
    setMaster(null);
    setImages([]);
    setWorkItems([]);
    setSelectedWorkIds([]);
    setFinalItems([]);
    setRunId("");
    setUiError("");
    setStep("templates");
    loadMasters();
  }

  const showBack = step !== "templates" && step !== "creating" && step !== "finalizing";

  return (
    <main className="min-h-screen bg-white px-5 py-7 md:px-10 md:py-8">
      <div className="relative mx-auto flex w-full max-w-[76rem] items-center justify-center">
        <div className="absolute left-0 flex items-center gap-2">
          {showBack ? (
            <IconButton label="Torna indietro" onClick={goBack}>
              <ArrowLeft className="h-4 w-4" />
            </IconButton>
          ) : null}
          <IconButton label="Torna alla home" onClick={reset}>
            <Home className="h-4 w-4" />
          </IconButton>
        </div>
        <button type="button" onClick={reset} className="rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Logo />
        </button>
      </div>

      <section className="mx-auto flex w-full max-w-[76rem] justify-center pb-10 pt-8 md:pt-10">
        <Card className="flex min-h-[38rem] w-full flex-col overflow-hidden rounded-[2.25rem] border bg-white shadow-2xl">
          <CardHeader className="shrink-0 border-b px-7 py-6 md:px-9 md:py-7">
            <div className="flex flex-col gap-5 md:flex-row md:items-center md:justify-between">
              <CardTitle className="font-title text-3xl md:text-4xl">{titles[step]}</CardTitle>
              <Stepper index={currentStepIndex} />
            </div>
          </CardHeader>

          <CardContent className="flex min-h-0 flex-1 flex-col px-7 py-6 md:px-9 md:py-8">
            {uiError ? <ErrorBanner>{uiError}</ErrorBanner> : null}

            {step === "templates" ? (
              <TemplateStep
                masters={masters}
                selectedFileName={master?.fileName}
                masterFolder={masterFolder}
                loading={loadingMaster}
                uploading={uploadingMaster}
                onSelect={selectTemplate}
                onUpload={uploadTemplate}
                onContinue={() => setStep("images")}
              />
            ) : null}

            {step === "images" ? (
              <ImagesStep
                images={images}
                inputRef={imageInputRef}
                onImagesUpload={handleImagesUpload}
                onRemoveImage={removeImage}
                onContinue={() => setStep("formats")}
              />
            ) : null}

            {step === "formats" && master ? (
              <FormatsStep
                formats={master.formats}
                images={images}
                totalSelectedOutputs={totalSelectedOutputs}
                allFormatsSelected={allFormatsSelected}
                onToggleAll={toggleAllImageFormats}
                onToggleImage={toggleImageFormat}
                onBack={() => setStep("images")}
                onContinue={createWorkFiles}
              />
            ) : null}

            {step === "creating" ? <LoadingState title="Creo un PSD per ogni immagine" text="Mantengo solo le artboard selezionate." /> : null}

            {step === "review" ? (
              <ReviewStep
                items={workItems}
                selectedIds={selectedWorkIds}
                refreshing={refreshingPreviews}
                onToggleSelection={toggleWorkSelection}
                onOpen={openWorkItem}
                onOpenSelected={openSelectedWorkItems}
                onRefresh={refreshWorkPreviews}
                onContinue={exportAllJpegs}
              />
            ) : null}

            {step === "finalizing" ? <LoadingState title="Esporto i JPEG" text="Uso i crop salvati e mantengo ogni file sotto 50 MB." /> : null}

            {step === "output" ? (
              <OutputStep
                items={finalItems}
                runId={runId}
                onOpen={openFile}
                onBackToReview={() => setStep("review")}
                onNewRun={reset}
              />
            ) : null}
          </CardContent>
        </Card>
      </section>
    </main>
  );
}

function TemplateStep({
  masters,
  selectedFileName,
  masterFolder,
  loading,
  uploading,
  onSelect,
  onUpload,
  onContinue,
}: {
  masters: MasterSummary[];
  selectedFileName?: string;
  masterFolder: string;
  loading: boolean;
  uploading: boolean;
  onSelect: (fileName: string) => void;
  onUpload: (file: File | null) => void;
  onContinue: () => void;
}) {
  return (
    <div className="flex flex-1 flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="font-semibold">Template disponibili</p>
          <p className="text-sm text-muted-foreground">Letti automaticamente da {masterFolder}</p>
        </div>
        <label>
          <input
            type="file"
            accept=".psd,.psb"
            className="hidden"
            onChange={(event) => onUpload(event.target.files?.[0] || null)}
          />
          <span
            className={cn(
              "inline-flex h-10 cursor-pointer items-center justify-center rounded-md border bg-white px-4 text-sm font-medium shadow-sm transition hover:bg-muted",
              uploading && "pointer-events-none opacity-50",
            )}
          >
            {uploading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FilePlus2 className="mr-2 h-4 w-4" />}
            Aggiungi template
          </span>
        </label>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        {loading && masters.length === 0 ? (
          <div className="flex min-h-[18rem] items-center justify-center rounded-[1.75rem] border border-dashed">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : masters.length ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {masters.map((item) => {
              const selected = selectedFileName === item.fileName;
              return (
                <button
                  key={item.fileName}
                  type="button"
                  onClick={() => onSelect(item.fileName)}
                  className={cn(
                    "group flex min-h-[12rem] flex-col rounded-[1.5rem] border p-5 text-left transition hover:border-foreground/30 hover:shadow-md",
                    selected && "border-foreground ring-1 ring-foreground",
                  )}
                >
                  <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-muted/50 text-muted-foreground">
                    {loading && selected ? <Loader2 className="h-6 w-6 animate-spin" /> : <Layers3 className="h-6 w-6" />}
                  </div>
                  <div className="mt-auto pt-6">
                    <div className="flex items-start justify-between gap-3">
                      <p className="min-w-0 truncate font-semibold">{item.fileName}</p>
                      {selected ? <Check className="h-5 w-5 shrink-0" /> : null}
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {item.formatCount ? `${item.formatCount} formati · ` : ""}{formatBytes(item.size)}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="flex min-h-[18rem] flex-col items-center justify-center rounded-[1.75rem] border border-dashed px-6 text-center">
            <Layers3 className="mb-4 h-8 w-8 text-muted-foreground" />
            <p className="font-semibold">Nessun template nella cartella</p>
            <p className="mt-1 max-w-md text-sm text-muted-foreground">
              Aggiungi un PSD qui oppure copialo manualmente in {masterFolder}.
            </p>
          </div>
        )}
      </div>

      <div className="flex justify-end border-t pt-5">
        <Button disabled={!selectedFileName || loading} onClick={onContinue}>Continua</Button>
      </div>
    </div>
  );
}

function ImagesStep({
  images,
  inputRef,
  onImagesUpload,
  onRemoveImage,
  onContinue,
}: {
  images: ImageItem[];
  inputRef: RefObject<HTMLInputElement>;
  onImagesUpload: (files: FileList | null) => void;
  onRemoveImage: (imageId: string) => void;
  onContinue: () => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5">
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        className={cn(
          "flex flex-col items-center justify-center rounded-[1.75rem] border border-dashed bg-muted/20 px-6 text-center transition hover:bg-muted/40",
          images.length ? "min-h-[10rem]" : "min-h-[20rem] flex-1",
        )}
      >
        <Upload className="mb-3 h-7 w-7 text-muted-foreground" />
        <p className="font-semibold">{images.length ? "Aggiungi immagini" : "Carica immagini"}</p>
        <p className="mt-1 text-sm text-muted-foreground">JPG, PNG, TIFF o WEBP</p>
        {images.length ? <Badge variant="secondary" className="mt-3">{images.length} caricate</Badge> : null}
      </button>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept=".jpg,.jpeg,.png,.tif,.tiff,.webp"
        className="hidden"
        onChange={(event) => {
          onImagesUpload(event.target.files);
          event.currentTarget.value = "";
        }}
      />

      {images.length ? (
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {images.map((item) => (
              <article key={item.id} className="relative overflow-hidden rounded-2xl border bg-white">
                <button
                  type="button"
                  onClick={() => onRemoveImage(item.id)}
                  className="absolute right-2 top-2 z-10 flex h-7 w-7 items-center justify-center rounded-full border bg-white/95 shadow-sm transition hover:bg-muted"
                  aria-label={`Rimuovi ${item.file.name}`}
                >
                  <X className="h-4 w-4" />
                </button>
                <div className="flex aspect-[4/5] items-center justify-center bg-muted/20 p-2">
                  <img
                    src={item.previewUrl}
                    alt={item.file.name}
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
                <p className="truncate border-t px-3 py-2.5 text-sm font-medium">{item.file.name}</p>
              </article>
            ))}
          </div>
        </div>
      ) : null}

      <div className="flex justify-end border-t pt-5">
        <Button disabled={images.length === 0} onClick={onContinue}>Continua</Button>
      </div>
    </div>
  );
}

function FormatsStep({
  formats,
  images,
  totalSelectedOutputs,
  allFormatsSelected,
  onToggleAll,
  onToggleImage,
  onBack,
  onContinue,
}: {
  formats: MasterFormat[];
  images: ImageItem[];
  totalSelectedOutputs: number;
  allFormatsSelected: boolean;
  onToggleAll: () => void;
  onToggleImage: (imageId: string, formatId: string) => void;
  onBack: () => void;
  onContinue: () => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5">
      <div className="flex items-center justify-end">
        <Button variant="outline" size="sm" onClick={onToggleAll}>
          {allFormatsSelected ? "Deseleziona tutto" : "Seleziona tutto"}
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        <div className="grid gap-4 md:grid-cols-2">
          {images.map((item) => (
            <article key={item.id} className="grid grid-cols-[6.5rem_1fr] gap-4 rounded-2xl border bg-white p-4">
              <div className="flex aspect-[4/5] items-center justify-center overflow-hidden rounded-xl bg-muted/20 p-2">
                <img src={item.previewUrl} alt={item.file.name} className="max-h-full max-w-full object-contain" />
              </div>
              <div className="min-w-0 self-center">
                <div className="mb-3">
                  <p className="truncate font-semibold">{item.file.name}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {item.formats.length === 1 ? "1 formato" : `${item.formats.length} formati`}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {formats.map((format) => (
                    <FormatChip
                      key={format.id}
                      format={format}
                      selected={item.formats.includes(format.id)}
                      compact
                      onClick={() => onToggleImage(item.id, format.id)}
                    />
                  ))}
                </div>
              </div>
            </article>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4 border-t pt-5">
        <Button variant="ghost" onClick={onBack}><ArrowLeft className="mr-2 h-4 w-4" />Indietro</Button>
        <div className="flex items-center gap-4">
          <p className="text-sm text-muted-foreground">{totalSelectedOutputs} output finali</p>
          <Button onClick={onContinue}>Crea PSD</Button>
        </div>
      </div>
    </div>
  );
}

function ReviewStep({
  items,
  selectedIds,
  refreshing,
  onToggleSelection,
  onOpen,
  onOpenSelected,
  onRefresh,
  onContinue,
}: {
  items: WorkItem[];
  selectedIds: string[];
  refreshing: boolean;
  onToggleSelection: (id: string) => void;
  onOpen: (item: WorkItem) => void;
  onOpenSelected: () => void;
  onRefresh: (ids: string[]) => void;
  onContinue: () => void;
}) {
  const [lightbox, setLightbox] = useState<{ preview: WorkPreview; inputName: string } | null>(null);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="font-semibold">{items.length} PSD da controllare</p>
        <Button variant="outline" onClick={onOpenSelected} disabled={selectedIds.length === 0}>
          <FolderOpen className="mr-2 h-4 w-4" />
          Apri selezionati{selectedIds.length ? ` (${selectedIds.length})` : ""}
        </Button>
      </div>

      {refreshing ? (
        <div className="flex items-center gap-2 rounded-xl bg-muted/50 px-4 py-3 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Aggiorno le anteprime…
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        <div className="space-y-5">
          {items.map((item) => {
            const selected = selectedIds.includes(item.id);
            return (
              <article
                key={item.id}
                className={cn(
                  "overflow-hidden rounded-2xl border bg-white transition",
                  selected && "border-foreground ring-1 ring-foreground",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <button
                      type="button"
                      onClick={() => onToggleSelection(item.id)}
                      className={cn(
                        "flex h-6 w-6 shrink-0 items-center justify-center rounded-md border transition",
                        selected ? "border-foreground bg-foreground text-background" : "bg-white hover:bg-muted",
                      )}
                      aria-label={selected ? "Deseleziona PSD" : "Seleziona PSD"}
                    >
                      {selected ? <Check className="h-4 w-4" /> : null}
                    </button>
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{item.inputName}</p>
                      <p className="text-xs text-muted-foreground">
                        {item.formats.length === 1 ? "1 formato" : `${item.formats.length} formati`}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onRefresh([item.id])}
                      disabled={refreshing}
                    >
                      <RefreshCw className={cn("mr-2 h-4 w-4", refreshing && "animate-spin")} />
                      Aggiorna
                    </Button>
                    <Button size="sm" onClick={() => onOpen(item)}>
                      <FolderOpen className="mr-2 h-4 w-4" />
                      Apri PSD
                    </Button>
                  </div>
                </div>

                {item.previewErrors?.length ? (
                  <div className="mx-4 mt-4 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                    {item.previewErrors.map((previewError, index) => (
                      <p key={`${previewError.formatId || "preview"}-${index}`}>
                        {previewError.formatId ? `${previewError.formatId}: ` : ""}{previewError.error}
                      </p>
                    ))}
                  </div>
                ) : null}

                {item.previews?.length ? (
                  <div className="columns-1 gap-3 p-4 sm:columns-2 lg:columns-3">
                    {item.previews.map((preview) => (
                      <button
                        key={preview.formatId}
                        type="button"
                        onClick={() => setLightbox({ preview, inputName: item.inputName })}
                        className="group relative mb-3 block w-full break-inside-avoid overflow-hidden rounded-xl border bg-muted/10 text-left"
                      >
                        <img
                          src={preview.jpgUrl}
                          alt={`${item.inputName} ${preview.formatLabel}`}
                          width={preview.width}
                          height={preview.height}
                          className="block h-auto w-full object-contain"
                        />
                        <div className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full bg-black/65 text-white opacity-0 transition group-hover:opacity-100">
                          <Maximize2 className="h-4 w-4" />
                        </div>
                        <p className="truncate border-t bg-white px-3 py-2 text-xs font-medium">
                          {preview.formatLabel}
                        </p>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="flex min-h-[12rem] items-center justify-center bg-muted/20">
                    <ImageIcon className="h-8 w-8 text-muted-foreground" />
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </div>

      <div className="flex justify-end border-t pt-5">
        <Button onClick={onContinue}>Continua</Button>
      </div>

      {lightbox ? (
        <PreviewLightbox
          src={lightbox.preview.jpgUrl}
          alt={`${lightbox.inputName} ${lightbox.preview.formatLabel}`}
          title={`${lightbox.inputName} · ${lightbox.preview.formatLabel}`}
          onClose={() => setLightbox(null)}
        />
      ) : null}
    </div>
  );
}

function OutputStep({
  items,
  runId,
  onOpen,
  onBackToReview,
  onNewRun,
}: {
  items: FinalItem[];
  runId: string;
  onOpen: (relativePath: string) => void;
  onBackToReview: () => void;
  onNewRun: () => void;
}) {
  const [lightbox, setLightbox] = useState<FinalOutput & { inputName: string } | null>(null);
  const outputs = items.flatMap((item) =>
    item.outputs.map((output) => ({ ...output, inputName: item.inputName })),
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="font-semibold">{outputs.length} JPEG pronti</p>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={apiHref(`/api/runs/${encodeURIComponent(runId)}/download-jpegs`)}
            className="inline-flex h-10 items-center justify-center rounded-md bg-foreground px-4 text-sm font-medium text-background hover:bg-foreground/90"
          >
            <Download className="mr-2 h-4 w-4" />
            Scarica tutti
          </a>
          <Button variant="outline" onClick={onBackToReview}>Torna alla rifinitura</Button>
          <Button variant="outline" onClick={onNewRun}>Nuova run</Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        <div className="columns-1 gap-4 sm:columns-2 lg:columns-3 xl:columns-4">
          {outputs.map((output) => (
            <article
              key={`${output.inputName}-${output.formatId}`}
              className="mb-4 break-inside-avoid overflow-hidden rounded-2xl border bg-white"
            >
              <button
                type="button"
                onClick={() => setLightbox(output)}
                className="group relative block w-full bg-muted/10"
              >
                <img
                  src={output.jpgUrl}
                  alt={`${output.inputName} ${output.formatLabel}`}
                  width={output.width}
                  height={output.height}
                  className="block h-auto w-full object-contain"
                />
                <div className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full bg-black/65 text-white opacity-0 transition group-hover:opacity-100">
                  <Maximize2 className="h-4 w-4" />
                </div>
              </button>
              <div className="space-y-3 p-4">
                <div>
                  <p className="truncate font-semibold">{output.inputName}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{output.formatLabel}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {output.width} × {output.height} · {formatBytes(output.jpegBytes)}
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Button variant="outline" onClick={() => onOpen(output.psdRelativePath)}>
                    <FolderOpen className="mr-2 h-4 w-4" />Apri PSD
                  </Button>
                  <a
                    href={output.jpgUrl}
                    download={output.jpgName}
                    className="inline-flex h-10 items-center justify-center rounded-md bg-foreground px-3 text-sm font-medium text-background hover:bg-foreground/90"
                  >
                    <Download className="mr-2 h-4 w-4" />JPEG
                  </a>
                </div>
              </div>
            </article>
          ))}
        </div>
      </div>

      {lightbox ? (
        <PreviewLightbox
          src={lightbox.jpgUrl}
          alt={`${lightbox.inputName} ${lightbox.formatLabel}`}
          title={`${lightbox.inputName} · ${lightbox.formatLabel}`}
          onClose={() => setLightbox(null)}
        />
      ) : null}
    </div>
  );
}

function PreviewLightbox({
  src,
  alt,
  title,
  onClose,
}: {
  src: string;
  alt: string;
  title: string;
  onClose: () => void;
}) {
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-5 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div
        className="relative flex max-h-full max-w-[min(96vw,90rem)] flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4 border-b px-4 py-3">
          <p className="truncate font-semibold">{title}</p>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition hover:bg-muted"
            aria-label="Chiudi anteprima"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-neutral-950 p-4">
          <img src={src} alt={alt} className="max-h-[82vh] max-w-full object-contain" />
        </div>
      </div>
    </div>
  );
}

function LoadingState({ title, text }: { title: string; text: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center text-center">
      <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-full bg-muted"><Loader2 className="h-6 w-6 animate-spin" /></div>
      <p className="text-lg font-semibold">{title}</p>
      <p className="mt-1 text-sm text-muted-foreground">{text}</p>
    </div>
  );
}

function FormatChip({ format, selected, compact = false, onClick }: { format: MasterFormat; selected: boolean; compact?: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={cn("rounded-full border transition", compact ? "px-3 py-1.5 text-xs" : "px-4 py-2 text-sm", selected ? "border-foreground bg-foreground text-background" : "bg-white hover:bg-muted")}>
      {format.label}
      {!compact ? <span className={cn("ml-2", selected ? "text-background/60" : "text-muted-foreground")}>{format.width}×{format.height}</span> : null}
    </button>
  );
}

function Stepper({ index }: { index: number }) {
  return (
    <div className="min-w-[280px]">
      <div className="mb-2 grid grid-cols-[repeat(5,minmax(0,1fr))] gap-2 text-xs text-muted-foreground">
        {navigationSteps.map((step, stepPosition) => <span key={step.id} className={cn("min-w-0 whitespace-nowrap text-center", stepPosition <= index && "font-semibold text-foreground")}>{step.label}</span>)}
      </div>
      <Progress value={((index + 1) / navigationSteps.length) * 100} />
    </div>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return <Button variant="ghost" className="h-10 w-10 rounded-full border bg-white p-0 shadow-sm hover:bg-muted" onClick={onClick} aria-label={label}>{children}</Button>;
}

function ErrorBanner({ children }: { children: ReactNode }) {
  return <div className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{children}</div>;
}

function Logo() {
  return <img src="/logo.png" alt="HCropStudio" className="h-10 w-auto object-contain md:h-11" />;
}
