import fs from "node:fs";
import path from "node:path";

export function createRunLogger(runDir) {
  fs.mkdirSync(runDir, { recursive: true });
  const logPath = path.join(runDir, "hcropstudio.log");
  const lines = [];

  function line(level, message, details) {
    const payload = {
      time: new Date().toISOString(),
      level,
      message,
      ...(details ? { details } : {}),
    };
    const text = JSON.stringify(payload);
    lines.push(text);
    fs.appendFileSync(logPath, `${text}\n`, "utf8");
  }

  return {
    path: logPath,
    lines,
    info: (message, details) => line("info", message, details),
    warn: (message, details) => line("warn", message, details),
    error: (message, details) => line("error", message, details),
  };
}
