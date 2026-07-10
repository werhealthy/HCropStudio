import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
export const serverDir = path.dirname(__filename);
export const rootDir = path.resolve(serverDir, "..");
export const workspaceDir = path.join(rootDir, "workspace");
export const masterDir = path.join(workspaceDir, "master");
export const masterCacheDir = path.join(masterDir, ".metadata");
export const masterPsdPath = path.join(masterDir, "master.psd");
export const masterMetadataPath = path.join(masterCacheDir, "master.json");
export const runsDir = path.join(workspaceDir, "runs");
export const tempDir = path.join(workspaceDir, "_tmp");
export const scriptsDir = path.join(serverDir, "scripts");
export const analyzeMasterScriptPath = path.join(scriptsDir, "analyze-master.jsx");
export const createWorkScriptPath = path.join(scriptsDir, "create-work.jsx");
export const renderWorkPreviewsScriptPath = path.join(scriptsDir, "render-work-previews.jsx");
export const finalizeWorkScriptPath = path.join(scriptsDir, "finalize-work.jsx");
export const distDir = path.join(rootDir, "dist");

const masterExtensions = new Set([".psd", ".psb"]);

export function ensureDirs() {
  [workspaceDir, masterDir, masterCacheDir, runsDir, tempDir].forEach((dir) =>
    fs.mkdirSync(dir, { recursive: true }),
  );
}

export function listMasterFiles() {
  ensureDirs();
  return fs
    .readdirSync(masterDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(masterDir, entry.name))
    .filter((filePath) => masterExtensions.has(path.extname(filePath).toLowerCase()))
    .filter((filePath) => !path.basename(filePath).toLowerCase().includes("candidate"))
    .sort((a, b) => path.basename(a).localeCompare(path.basename(b), "it"));
}

export function resolveMasterFile(fileName) {
  const cleanName = path.basename(String(fileName || ""));
  if (!cleanName) return null;
  const candidate = path.resolve(masterDir, cleanName);
  const relative = path.relative(masterDir, candidate);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  if (!masterExtensions.has(path.extname(candidate).toLowerCase())) return null;
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) return null;
  return candidate;
}

export function findMasterFile(fileName) {
  if (fileName) return resolveMasterFile(fileName);

  const files = listMasterFiles();
  if (files.length === 0) return null;

  const preferred = files.find((filePath) => {
    const name = path.basename(filePath).toLowerCase();
    return name === "master.psd" || name === "master.psb";
  });

  return preferred || files[0];
}

export function masterMetadataPathFor(filePath) {
  const stat = fs.existsSync(filePath) ? fs.statSync(filePath) : null;
  const key = `${path.basename(filePath)}-${stat?.size || 0}-${Math.round(stat?.mtimeMs || 0)}`
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-");
  return path.join(masterCacheDir, `${key}.json`);
}

export function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

export function safeFileName(name) {
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  const safeBase = base
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90) || "file";
  const safeExt = ext.toLowerCase().replace(/[^a-z0-9.]/g, "");
  return `${safeBase}${safeExt}`;
}

export function safeSegment(name) {
  return safeFileName(String(name || "item").replace(/\.[^.]+$/, ""));
}

export function uniquePath(dir, desiredName) {
  const parsed = path.parse(safeFileName(desiredName));
  let candidate = path.join(dir, `${parsed.name}${parsed.ext}`);
  let counter = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${parsed.name}-${counter}${parsed.ext}`);
    counter += 1;
  }
  return candidate;
}
