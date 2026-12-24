import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

export interface RunOptions {
  maxBuffer?: number;
  timeout?: number;
}

export interface RunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  error: string | null;
}

/**
 * Run a command without a shell (arguments are passed verbatim; never shell-expanded).
 * Never rejects: a missing binary or non-zero exit is returned as ok=false with the error text.
 */
export function runCommand(command: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        encoding: "utf8",
        maxBuffer: options.maxBuffer ?? 128 * 1024 * 1024,
        timeout: options.timeout ?? 600_000,
      },
      (error, stdout, stderr) => {
        resolve({
          ok: error === null,
          stdout: typeof stdout === "string" ? stdout : String(stdout),
          stderr: typeof stderr === "string" ? stderr : String(stderr),
          error: error === null ? null : error.message,
        });
      },
    );
  });
}

export function fileExists(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function dirExists(dirPath: string): boolean {
  try {
    return statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

export function listDirSorted(dirPath: string): string[] {
  try {
    return readdirSync(dirPath).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  } catch {
    return [];
  }
}

export function readTextFileOrNull(filePath: string): string | null {
  if (!fileExists(filePath)) return null;
  try {
    return readFileSync(filePath, { encoding: "utf8" });
  } catch {
    return null;
  }
}

export function sha256Hex(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = value[key];
      if (v !== undefined) out[key] = canonicalize(v);
    }
    return out;
  }
  return value;
}

/** Deterministic JSON: object keys recursively sorted, 2-space indent, trailing newline. */
export function canonicalJson(value: unknown): string {
  return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

export function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

export function splitLogLines(text: string): string[] {
  const parts = text.split("\n");
  if (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
  return parts;
}

export function relativeOrSelf(fromDir: string, target: string): string {
  const rel = path.relative(fromDir, target);
  return rel === "" ? "." : rel;
}
