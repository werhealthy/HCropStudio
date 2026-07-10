import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function escapeAppleScriptString(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function escapeJavaScriptString(value) {
  return String(value)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n");
}

function repairControlCharactersInsideJsonStrings(raw) {
  let output = "";
  let insideString = false;
  let escaped = false;

  for (let index = 0; index < raw.length; index += 1) {
    const character = raw[index];

    if (!insideString) {
      if (character === '"') insideString = true;
      output += character;
      continue;
    }

    if (escaped) {
      output += character;
      escaped = false;
      continue;
    }

    if (character === "\\") {
      output += character;
      escaped = true;
      continue;
    }

    if (character === '"') {
      output += character;
      insideString = false;
      continue;
    }

    const code = character.charCodeAt(0);
    if (code < 32) {
      if (character === "\n") output += "\\n";
      else if (character === "\r") output += "\\r";
      else if (character === "\t") output += "\\t";
      else if (character === "\b") output += "\\b";
      else if (character === "\f") output += "\\f";
      else output += `\\u${code.toString(16).padStart(4, "0")}`;
      continue;
    }

    output += character;
  }

  return output;
}

function readPhotoshopJsonResult(resultPath, logger, operation) {
  const raw = fs.readFileSync(resultPath, "utf8").replace(/^\uFEFF/, "");

  try {
    return JSON.parse(raw);
  } catch (initialError) {
    const repaired = repairControlCharactersInsideJsonStrings(raw);
    if (repaired === raw) {
      throw new Error(
        `Il risultato Photoshop di ${operation} non è un JSON valido: ${initialError.message}`,
      );
    }

    try {
      const parsed = JSON.parse(repaired);
      fs.writeFileSync(resultPath, repaired, "utf8");
      logger.warn("Photoshop result JSON repaired", {
        operation,
        resultPath,
        originalError: initialError.message,
      });
      return parsed;
    } catch (repairError) {
      throw new Error(
        `Il risultato Photoshop di ${operation} non è leggibile: ${repairError.message}`,
      );
    }
  }
}

async function applicationExists(appName) {
  try {
    await execFileAsync("osascript", ["-e", `id of application \"${escapeAppleScriptString(appName)}\"`], {
      timeout: 3000,
    });
    return true;
  } catch {
    return false;
  }
}

async function detectPhotoshopApp(logger) {
  const envApp = process.env.PHOTOSHOP_APP?.trim();
  const candidates = [
    envApp,
    "Adobe Photoshop 2026",
    "Adobe Photoshop 2025",
    "Adobe Photoshop 2024",
    "Adobe Photoshop 2023",
    "Adobe Photoshop",
  ].filter(Boolean);

  for (const appName of candidates) {
    if (await applicationExists(appName)) {
      logger.info("Photoshop app detected", { appName });
      return appName;
    }
  }

  const fallback = envApp || "Adobe Photoshop 2026";
  logger.warn("Photoshop app not detected by AppleScript. Trying fallback anyway.", { fallback });
  return fallback;
}

function createRunnableJsx({ scriptPath, payloadPath, logger, operation }) {
  const source = fs.readFileSync(scriptPath, "utf8");
  const sourceWithoutTarget = source.replace(/^\s*#target\s+photoshop\s*$/m, "");
  logger.info("Building Photoshop JSX", { scriptPath, payloadPath, operation });

  return `#target photoshop\nvar HCROP_PAYLOAD_PATH = "${escapeJavaScriptString(payloadPath)}";\n\n${sourceWithoutTarget}`;
}

export async function runPhotoshopScript({
  scriptPath,
  payload,
  workingDir,
  logger,
  operation,
  timeoutMinutes = 240,
  activateApplication = true,
}) {
  if (os.platform() !== "darwin") {
    throw new Error("HCropStudio richiede macOS perché usa AppleScript per controllare Photoshop.");
  }
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`Script Photoshop non trovato: ${scriptPath}`);
  }

  fs.mkdirSync(workingDir, { recursive: true });
  const payloadPath = path.join(workingDir, `${operation}-payload.json`);
  const resultPath = payload.resultPath || path.join(workingDir, `${operation}-result.json`);
  const runnableJsxPath = path.join(workingDir, `${operation}.jsx`);
  const appleScriptPath = path.join(workingDir, `${operation}.applescript`);
  const completePayload = { ...payload, resultPath, logPath: logger.path };

  fs.writeFileSync(payloadPath, JSON.stringify(completePayload, null, 2), "utf8");
  logger.info("Photoshop payload created", { operation, payloadPath, resultPath });

  const photoshopApp = await detectPhotoshopApp(logger);
  const runnableJsx = createRunnableJsx({ scriptPath, payloadPath, logger, operation });
  fs.writeFileSync(runnableJsxPath, runnableJsx, "utf8");

  const activationLine = activateApplication ? "  activate\n" : "";
  const appleScript = `tell application "${escapeAppleScriptString(photoshopApp)}"\n${activationLine}  do javascript file (POSIX file "${escapeAppleScriptString(runnableJsxPath)}")\nend tell\n`;
  fs.writeFileSync(appleScriptPath, appleScript, "utf8");

  logger.info("Launching Photoshop automation", {
    operation,
    photoshopApp,
    appleScriptPath,
    runnableJsxPath,
    timeoutMinutes,
    activateApplication,
  });

  try {
    const { stdout, stderr } = await execFileAsync("osascript", [appleScriptPath], {
      timeout: timeoutMinutes * 60 * 1000,
      maxBuffer: 1024 * 1024 * 20,
    });
    if (stdout?.trim()) logger.info("AppleScript stdout", { operation, stdout: stdout.trim() });
    if (stderr?.trim()) logger.warn("AppleScript stderr", { operation, stderr: stderr.trim() });
  } catch (error) {
    logger.error("AppleScript failed", {
      operation,
      message: error.message,
      stdout: error.stdout,
      stderr: error.stderr,
      code: error.code,
    });
    throw new Error(
      `Photoshop non ha completato ${operation}. Dettaglio: ${error.stderr || error.stdout || error.message}`,
    );
  }

  if (!fs.existsSync(resultPath)) {
    throw new Error(`Photoshop non ha creato il risultato di ${operation}. Controlla il log della run.`);
  }

  const result = readPhotoshopJsonResult(resultPath, logger, operation);
  logger.info("Photoshop result loaded", {
    operation,
    ok: result.ok,
    itemCount: result.items?.length ?? result.formats?.length ?? 0,
    errorCount: result.errors?.length ?? 0,
  });

  if (result.fatalError) throw new Error(result.fatalError);
  return result;
}
