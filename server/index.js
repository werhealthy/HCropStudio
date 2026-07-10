import cors from "cors";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import multer from "multer";
import {
  analyzeMasterScriptPath,
  createWorkScriptPath,
  distDir,
  ensureDirs,
  finalizeWorkScriptPath,
  findMasterFile,
  isInside,
  listMasterFiles,
  masterDir,
  masterMetadataPathFor,
  resolveMasterFile,
  renderWorkPreviewsScriptPath,
  rootDir,
  runsDir,
  safeFileName,
  safeSegment,
  tempDir,
  uniquePath,
} from "./paths.js";
import { createRunLogger } from "./logger.js";
import { runPhotoshopScript } from "./photoshopRunner.js";

ensureDirs();

const app = express();
const PORT = Number(process.env.HCROP_PORT || 4177);
const PLACEHOLDER_NAME = process.env.HCROP_PLACEHOLDER || "IMAGE_PLACEHOLDER";
const MAX_JPEG_BYTES = 49 * 1024 * 1024;
const shouldServeDist = process.argv.includes("--serve-dist");
const allowedMasterExt = new Set([".psd", ".psb"]);
const allowedImageExt = new Set([".jpg", ".jpeg", ".png", ".tif", ".tiff", ".webp"]);


function cleanupStalePreviewCaches(maxAgeDays = 7) {
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  if (!fs.existsSync(runsDir)) return;

  for (const entry of fs.readdirSync(runsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const runDir = path.join(runsDir, entry.name);
    const previewDir = path.join(runDir, "previews");
    if (!fs.existsSync(previewDir)) continue;

    try {
      const stat = fs.statSync(previewDir);
      if (stat.mtimeMs < cutoff) fs.rmSync(previewDir, { recursive: true, force: true });
    } catch {
      // La pulizia della cache non deve impedire l'avvio del server.
    }
  }
}

cleanupStalePreviewCaches();

const upload = multer({
  dest: tempDir,
  limits: { files: 250, fileSize: 1024 * 1024 * 800 },
});

app.use(cors({ origin: true }));
app.use(express.json({ limit: "4mb" }));

function logServer(message, details = {}) {
  console.log(JSON.stringify({ time: new Date().toISOString(), source: "server", message, details }));
}

function readJson(filePath, fallback = null) {
  if (!fs.existsSync(filePath)) return fallback;
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), "utf8");
}

function removeTempFiles(files = []) {
  for (const file of files) {
    try {
      if (file?.path && fs.existsSync(file.path)) fs.unlinkSync(file.path);
    } catch {
      // Temp cleanup must never block the request.
    }
  }
}

function runFileUrl(runId, relativePath) {
  return `/api/runs/${encodeURIComponent(runId)}/file?path=${encodeURIComponent(relativePath)}`;
}

function versionedRunFileUrl(runId, relativePath, version) {
  const url = runFileUrl(runId, relativePath);
  return version ? `${url}&v=${encodeURIComponent(version)}` : url;
}

function decorateWorkItem(runId, item) {
  return {
    ...item,
    workUrl: item.workRelativePath ? runFileUrl(runId, item.workRelativePath) : undefined,
    previews: (item.previews || []).map((preview) => ({
      ...preview,
      jpgUrl: versionedRunFileUrl(
        runId,
        preview.jpgRelativePath,
        preview.updatedAt || item.previewUpdatedAt,
      ),
    })),
  };
}

function decorateFinalItem(runId, item) {
  return {
    ...item,
    workUrl: item.workRelativePath ? runFileUrl(runId, item.workRelativePath) : undefined,
    outputs: (item.outputs || []).map((output) => ({
      ...output,
      psdUrl: output.psdRelativePath
        ? versionedRunFileUrl(runId, output.psdRelativePath, output.exportedAt)
        : undefined,
      jpgUrl: versionedRunFileUrl(runId, output.jpgRelativePath, output.exportedAt),
    })),
  };
}

async function analyzeMasterFile(filePath, operation, resultPath) {
  const logger = createRunLogger(masterDir);
  return runPhotoshopScript({
    scriptPath: analyzeMasterScriptPath,
    payload: {
      masterPath: filePath,
      placeholderName: PLACEHOLDER_NAME,
      resultPath,
    },
    workingDir: masterDir,
    logger,
    operation,
    timeoutMinutes: 20,
  });
}

async function analyzeMasterFileCached(filePath, { force = false } = {}) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { exists: false, ok: false, formats: [], errors: [] };
  }

  const masterStat = fs.statSync(filePath);
  const metadataPath = masterMetadataPathFor(filePath);
  const cached = readJson(metadataPath);
  const cacheMatches =
    cached?.sourceMtimeMs === masterStat.mtimeMs &&
    cached?.sourceSize === masterStat.size &&
    cached?.sourcePath === filePath;

  if (!force && cacheMatches) return { exists: true, ...cached };

  const operationBase = safeSegment(path.basename(filePath));
  const result = await analyzeMasterFile(
    filePath,
    `analyze-master-${operationBase}`,
    path.join(masterDir, `analyze-master-${operationBase}-result.json`),
  );
  const metadata = {
    ...result,
    sourcePath: filePath,
    sourceMtimeMs: masterStat.mtimeMs,
    sourceSize: masterStat.size,
    analyzedAt: new Date().toISOString(),
    fileName: path.basename(filePath),
    size: masterStat.size,
  };
  writeJson(metadataPath, metadata);
  return { exists: true, ...metadata };
}

function listMasterSummaries() {
  return listMasterFiles().map((filePath) => {
    const stat = fs.statSync(filePath);
    const cached = readJson(masterMetadataPathFor(filePath));
    return {
      fileName: path.basename(filePath),
      size: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      analyzed: Boolean(cached?.sourceMtimeMs === stat.mtimeMs && cached?.sourceSize === stat.size),
      ok: cached?.ok,
      formatCount: Array.isArray(cached?.formats) ? cached.formats.length : undefined,
      formats: Array.isArray(cached?.formats) ? cached.formats : undefined,
      errors: Array.isArray(cached?.errors) ? cached.errors : undefined,
    };
  });
}

async function analyzeMaster({ fileName, force = false } = {}) {
  const masterPath = findMasterFile(fileName);
  if (!masterPath) {
    return {
      exists: false,
      ok: false,
      formats: [],
      errors: [],
      fileName: fileName || undefined,
      masterFolder: path.relative(rootDir, masterDir),
    };
  }

  const analyzed = await analyzeMasterFileCached(masterPath, { force });
  return {
    ...analyzed,
    masterFolder: path.relative(rootDir, masterDir),
  };
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, app: "HCropStudio", placeholderName: PLACEHOLDER_NAME });
});

app.get("/api/masters", (_req, res) => {
  try {
    res.json({
      ok: true,
      masters: listMasterSummaries(),
      masterFolder: path.relative(rootDir, masterDir),
    });
  } catch (error) {
    res.status(500).json({ ok: false, masters: [], message: error.message });
  }
});

app.get("/api/masters/:fileName", async (req, res) => {
  try {
    const fileName = path.basename(String(req.params.fileName || ""));
    const masterPath = resolveMasterFile(fileName);
    if (!masterPath) return res.status(404).json({ exists: false, ok: false, formats: [], message: "Template non trovato." });
    const master = await analyzeMaster({ fileName });
    res.status(master.ok ? 200 : 400).json(master);
  } catch (error) {
    res.status(500).json({ exists: false, ok: false, formats: [], message: error.message });
  }
});

app.post("/api/masters", upload.single("master"), async (req, res) => {
  let candidatePath = null;
  try {
    if (!req.file) return res.status(400).json({ message: "Nessun PSD ricevuto." });
    const ext = path.extname(req.file.originalname || "").toLowerCase();
    if (!allowedMasterExt.has(ext)) {
      removeTempFiles([req.file]);
      return res.status(400).json({ message: "Il template deve essere un file PSD o PSB." });
    }

    candidatePath = uniquePath(tempDir, `master-candidate${ext}`);
    fs.renameSync(req.file.path, candidatePath);
    const candidateResult = await analyzeMasterFile(
      candidatePath,
      "analyze-master-candidate",
      path.join(tempDir, `analyze-master-candidate-${Date.now()}.json`),
    );
    if (!candidateResult.ok) {
      if (fs.existsSync(candidatePath)) fs.unlinkSync(candidatePath);
      return res.status(400).json({
        exists: false,
        ...candidateResult,
        message: "Il PSD non rispetta la struttura richiesta e non è stato aggiunto.",
      });
    }

    const importedPath = uniquePath(masterDir, req.file.originalname || `template${ext}`);
    fs.renameSync(candidatePath, importedPath);
    candidatePath = null;
    const master = await analyzeMaster({ fileName: path.basename(importedPath), force: true });
    res.json({ ...master, masters: listMasterSummaries() });
  } catch (error) {
    removeTempFiles(req.file ? [req.file] : []);
    if (candidatePath && fs.existsSync(candidatePath)) fs.unlinkSync(candidatePath);
    res.status(500).json({ message: `Import del template non riuscito: ${error.message}` });
  }
});

// Route legacy mantenute per evitare regressioni con build precedenti.
app.get("/api/master", async (_req, res) => {
  try {
    const master = await analyzeMaster();
    res.json({ ...master, availableMasters: listMasterSummaries() });
  } catch (error) {
    res.status(500).json({ exists: false, ok: false, formats: [], message: error.message });
  }
});

app.post("/api/master", upload.single("master"), async (req, res) => {
  res.status(410).json({ message: "Aggiorna la UI: usa la nuova schermata Template." });
  removeTempFiles(req.file ? [req.file] : []);
});

app.post("/api/work-runs", upload.array("images", 250), async (req, res) => {
  const runId = `run-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const runDir = path.join(runsDir, runId);
  const inputDir = path.join(runDir, "inputs");
  const workDir = path.join(runDir, "work");
  const previewDir = path.join(runDir, "previews");
  const finalDir = path.join(runDir, "final");
  fs.mkdirSync(inputDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(previewDir, { recursive: true });
  fs.mkdirSync(finalDir, { recursive: true });
  const logger = createRunLogger(runDir);

  try {
    const masterFileName = path.basename(String(req.body.masterFileName || ""));
    if (!masterFileName) throw new Error("Seleziona un template prima di creare i PSD.");
    const activeMasterPath = resolveMasterFile(masterFileName);
    if (!activeMasterPath) throw new Error(`Template non trovato: ${masterFileName}`);
    const master = await analyzeMaster({ fileName: masterFileName });
    if (!master.exists) throw new Error("Template mancante nella cartella workspace/master.");
    if (!master.ok) throw new Error("Il PSD master non è valido.");
    if (!req.files?.length) throw new Error("Nessuna immagine caricata.");

    let plan;
    try {
      plan = JSON.parse(String(req.body.selectionPlan || "[]"));
    } catch {
      throw new Error("Piano formati non valido.");
    }
    if (!Array.isArray(plan) || plan.length !== req.files.length) {
      throw new Error("Il numero di immagini non coincide con il piano formati.");
    }

    const validFormats = new Set(master.formats.map((format) => format.id));
    const images = [];
    for (let index = 0; index < req.files.length; index += 1) {
      const file = req.files[index];
      const itemPlan = plan[index] || {};
      const originalName = file.originalname || `image-${index + 1}.jpg`;
      const ext = path.extname(originalName).toLowerCase();
      if (!allowedImageExt.has(ext)) {
        if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
        throw new Error(`Formato non supportato: ${originalName}`);
      }

      const formats = Array.from(new Set(itemPlan.formats || [])).filter((format) => validFormats.has(format));
      if (formats.length === 0) throw new Error(`${originalName}: seleziona almeno un formato.`);

      const targetPath = uniquePath(inputDir, safeFileName(originalName));
      fs.renameSync(file.path, targetPath);
      images.push({
        id: safeSegment(itemPlan.id || `image-${index + 1}`),
        originalName,
        path: targetPath,
        formats,
      });
    }

    logger.info("Work run requested", { runId, imageCount: images.length, masterFormats: master.formats.length });
    const result = await runPhotoshopScript({
      scriptPath: createWorkScriptPath,
      payload: {
        masterPath: activeMasterPath,
        images,
        workDir,
        previewDir,
        previewMaxDimension: 1400,
        placeholderName: PLACEHOLDER_NAME,
        resultPath: path.join(runDir, "create-work-result.json"),
      },
      workingDir: runDir,
      logger,
      operation: "create-work",
    });

    const runState = {
      runId,
      createdAt: new Date().toISOString(),
      masterFileName: master.fileName,
      masterAnalyzedAt: master.analyzedAt,
      formats: master.formats,
      workItems: result.items || [],
      finalItems: [],
      errors: result.errors || [],
    };
    writeJson(path.join(runDir, "run.json"), runState);

    const workItems = runState.workItems.map((item) => decorateWorkItem(runId, item));
    const firstError = runState.errors[0];
    const status = workItems.length > 0 ? 200 : 500;
    const successMessage = runState.errors.length > 0
      ? `${workItems.length} PSD creati, ${runState.errors.length} non creati.`
      : "PSD di lavorazione creati.";
    const failureMessage = firstError
      ? `${firstError.inputName || "Immagine"}: ${firstError.error || "creazione del PSD non riuscita."}`
      : "Nessun PSD di lavorazione creato. Controlla il log della run.";

    res.status(status).json({
      ok: workItems.length > 0,
      runId,
      workItems,
      errors: runState.errors,
      message: workItems.length > 0 ? successMessage : failureMessage,
    });
  } catch (error) {
    logger.error("Work run failed", { error: error.message });
    removeTempFiles(req.files || []);
    res.status(500).json({ ok: false, runId, workItems: [], errors: [], message: error.message });
  }
});

app.post("/api/runs/:runId/previews", async (req, res) => {
  try {
    const runId = safeFileName(req.params.runId);
    const runDir = path.join(runsDir, runId);
    const runStatePath = path.join(runDir, "run.json");
    if (!isInside(runsDir, runDir) || !fs.existsSync(runStatePath)) {
      return res.status(404).json({ message: "Run non trovata." });
    }

    const runState = readJson(runStatePath);
    const requestedIds = Array.isArray(req.body.ids)
      ? new Set(req.body.ids.map((id) => safeSegment(id)))
      : null;
    const items = (runState.workItems || []).filter(
      (item) => item.workRelativePath && (!requestedIds || requestedIds.has(safeSegment(item.id))),
    );
    if (items.length === 0) return res.status(400).json({ message: "Nessun PSD da aggiornare." });

    const logger = createRunLogger(runDir);
    const result = await runPhotoshopScript({
      scriptPath: renderWorkPreviewsScriptPath,
      payload: {
        items: items.map((item) => ({
          id: item.id,
          inputName: item.inputName,
          workPath: path.join(runDir, item.workRelativePath),
          workRelativePath: item.workRelativePath,
          formats: item.formats || [],
        })),
        previewDir: path.join(runDir, "previews"),
        previewMaxDimension: 1400,
        resultPath: path.join(runDir, "render-work-previews-result.json"),
      },
      workingDir: runDir,
      logger,
      operation: "render-work-previews",
      activateApplication: false,
    });

    const updatedById = new Map((result.items || []).map((item) => [safeSegment(item.id), item]));
    runState.workItems = (runState.workItems || []).map((item) => {
      const updated = updatedById.get(safeSegment(item.id));
      return updated ? { ...item, previews: updated.previews, previewUpdatedAt: updated.previewUpdatedAt } : item;
    });
    runState.errors = [...(runState.errors || []), ...(result.errors || [])];
    writeJson(runStatePath, runState);

    const updatedItems = runState.workItems
      .filter((item) => updatedById.has(safeSegment(item.id)))
      .map((item) => decorateWorkItem(runId, item));
    res.status(updatedItems.length > 0 ? 200 : 500).json({
      ok: updatedItems.length > 0,
      workItems: updatedItems,
      errors: result.errors || [],
      message: updatedItems.length > 0 ? "Anteprime aggiornate." : "Anteprime non aggiornate.",
    });
  } catch (error) {
    res.status(500).json({ ok: false, workItems: [], errors: [], message: error.message });
  }
});

app.post("/api/runs/:runId/finalize", async (req, res) => {
  try {
    const runId = safeFileName(req.params.runId);
    const runDir = path.join(runsDir, runId);
    const runStatePath = path.join(runDir, "run.json");
    if (!isInside(runsDir, runDir) || !fs.existsSync(runStatePath)) {
      return res.status(404).json({ message: "Run non trovata." });
    }

    const runState = readJson(runStatePath);
    const requestedIds = Array.isArray(req.body.ids) ? new Set(req.body.ids.map((id) => safeSegment(id))) : null;
    const items = (runState.workItems || []).filter(
      (item) => item.workRelativePath && (!requestedIds || requestedIds.has(safeSegment(item.id))),
    );
    if (items.length === 0) return res.status(400).json({ message: "Nessun PSD da esportare." });

    const logger = createRunLogger(runDir);
    const result = await runPhotoshopScript({
      scriptPath: finalizeWorkScriptPath,
      payload: {
        items: items.map((item) => ({
          id: item.id,
          inputName: item.inputName,
          workName: item.workName,
          workPath: path.join(runDir, item.workRelativePath),
          workRelativePath: item.workRelativePath,
          formats: item.formats || [],
        })),
        finalDir: path.join(runDir, "final"),
        maxJpegBytes: MAX_JPEG_BYTES,
        resultPath: path.join(runDir, "finalize-work-result.json"),
      },
      workingDir: runDir,
      logger,
      operation: "finalize-work",
    });

    const exportedIds = new Set((result.items || []).map((item) => safeSegment(item.id)));
    runState.finalItems = [
      ...(runState.finalItems || []).filter((existing) => !exportedIds.has(safeSegment(existing.id))),
      ...(result.items || []),
    ];
    runState.errors = [...(runState.errors || []), ...(result.errors || [])];
    writeJson(runStatePath, runState);

    const finalItems = (result.items || []).map((item) => decorateFinalItem(runId, item));
    res.status(finalItems.length > 0 ? 200 : 500).json({
      ok: finalItems.length > 0,
      runId,
      finalItems,
      errors: result.errors || [],
      message: finalItems.length > 0 ? "JPEG esportati." : "Esportazione non riuscita.",
    });
  } catch (error) {
    res.status(500).json({ ok: false, finalItems: [], errors: [], message: error.message });
  }
});


app.delete("/api/runs/:runId/previews", (req, res) => {
  try {
    const runId = safeFileName(req.params.runId);
    const runDir = path.join(runsDir, runId);
    if (!isInside(runsDir, runDir) || !fs.existsSync(runDir)) {
      return res.status(404).json({ ok: false, message: "Run non trovata." });
    }
    fs.rmSync(path.join(runDir, "previews"), { recursive: true, force: true });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ ok: false, message: error.message });
  }
});

app.get("/api/runs/:runId", (req, res) => {
  try {
    const runId = safeFileName(req.params.runId);
    const runDir = path.join(runsDir, runId);
    const statePath = path.join(runDir, "run.json");
    if (!isInside(runsDir, runDir) || !fs.existsSync(statePath)) return res.status(404).json({ message: "Run non trovata." });
    const state = readJson(statePath);
    res.json({
      ...state,
      workItems: (state.workItems || []).map((item) => decorateWorkItem(runId, item)),
      finalItems: (state.finalItems || []).map((item) => decorateFinalItem(runId, item)),
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.get("/api/runs/:runId/download-jpegs", (req, res) => {
  try {
    const runId = safeFileName(req.params.runId);
    const runDir = path.join(runsDir, runId);
    const statePath = path.join(runDir, "run.json");
    const finalDir = path.join(runDir, "final");
    if (!isInside(runsDir, runDir) || !fs.existsSync(statePath) || !fs.existsSync(finalDir)) {
      return res.status(404).json({ message: "Output della run non trovati." });
    }

    const state = readJson(statePath);
    const outputCount = (state.finalItems || []).reduce(
      (total, item) => total + (Array.isArray(item.outputs) ? item.outputs.length : 0),
      0,
    );
    if (outputCount === 0) {
      return res.status(400).json({ message: "Non ci sono JPEG da scaricare." });
    }

    const zipPath = path.join(runDir, "HCropStudio-JPEG.zip");
    try {
      if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
    } catch {
      // The archive can be recreated with a unique name if cleanup fails.
    }

    execFile(
      "/usr/bin/ditto",
      ["-c", "-k", "--sequesterRsrc", finalDir, zipPath],
      (error) => {
        if (error) return res.status(500).json({ message: `Creazione ZIP non riuscita: ${error.message}` });
        res.download(zipPath, `HCropStudio-${runId}-JPEG.zip`);
      },
    );
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.get("/api/runs/:runId/file", (req, res) => {
  try {
    const runId = safeFileName(req.params.runId);
    const runDir = path.join(runsDir, runId);
    const relativePath = String(req.query.path || "");
    const filePath = path.resolve(runDir, relativePath);
    if (!relativePath || !isInside(runDir, filePath) || !fs.existsSync(filePath)) return res.status(404).send("File non trovato.");
    res.sendFile(filePath);
  } catch (error) {
    res.status(500).send(error.message);
  }
});

app.post("/api/open-many", (req, res) => {
  try {
    const runId = safeFileName(String(req.body.runId || ""));
    const relativePaths = Array.isArray(req.body.relativePaths) ? req.body.relativePaths : [];
    const runDir = path.join(runsDir, runId);
    const filePaths = relativePaths.map((relativePath) => path.resolve(runDir, String(relativePath || "")));

    if (
      !runId ||
      filePaths.length === 0 ||
      filePaths.some((filePath) => !isInside(runDir, filePath) || !fs.existsSync(filePath))
    ) {
      return res.status(404).json({ message: "Uno o più PSD non sono stati trovati." });
    }

    const photoshopApp = process.env.PHOTOSHOP_APP?.trim() || "Adobe Photoshop 2026";
    execFile("open", ["-a", photoshopApp, ...filePaths], (error) => {
      if (error) return res.status(500).json({ message: error.message });
      res.json({ ok: true, opened: filePaths.length });
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post("/api/open", (req, res) => {
  try {
    const runId = safeFileName(String(req.body.runId || ""));
    const relativePath = String(req.body.relativePath || "");
    const runDir = path.join(runsDir, runId);
    const filePath = path.resolve(runDir, relativePath);
    if (!runId || !relativePath || !isInside(runDir, filePath) || !fs.existsSync(filePath)) {
      return res.status(404).json({ message: "File non trovato o percorso non valido." });
    }

    const photoshopApp = process.env.PHOTOSHOP_APP?.trim() || "Adobe Photoshop 2026";
    const args = path.extname(filePath).toLowerCase() === ".psd" ? ["-a", photoshopApp, filePath] : [filePath];
    execFile("open", args, (error) => {
      if (!error) return res.json({ ok: true });
      execFile("open", [filePath], (fallbackError) => {
        if (fallbackError) return res.status(500).json({ message: fallbackError.message });
        res.json({ ok: true, fallback: true });
      });
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.use("/api", (req, res) => {
  res.status(404).json({
    ok: false,
    message: `Endpoint API non trovato: ${req.method} ${req.originalUrl}`,
  });
});

if (shouldServeDist) {
  app.use(express.static(distDir));
  app.get("*", (_req, res) => res.sendFile(path.join(distDir, "index.html")));
}

app.listen(PORT, "127.0.0.1", () => {
  logServer("HCropStudio server started", { port: PORT, rootDir, placeholderName: PLACEHOLDER_NAME });
  if (!shouldServeDist) logServer("Dev mode", { ui: "http://127.0.0.1:5173", api: `http://127.0.0.1:${PORT}` });
});
