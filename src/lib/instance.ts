import path from "node:path";
import { byteLength, readTextFileOrNull, splitLogLines } from "./util.ts";

export interface LoadedTextFile {
  relative_path: string;
  path: string;
  exists: boolean;
  bytes: number;
  lines: number;
  text: string;
}

export function loadTextFile(instanceDir: string, relativePath: string): LoadedTextFile {
  const fullPath = path.join(instanceDir, relativePath);
  const textOrNull = readTextFileOrNull(fullPath);
  if (textOrNull === null) {
    return {
      relative_path: relativePath,
      path: fullPath,
      exists: false,
      bytes: 0,
      lines: 0,
      text: "",
    };
  }
  return {
    relative_path: relativePath,
    path: fullPath,
    exists: true,
    bytes: byteLength(textOrNull),
    lines: splitLogLines(textOrNull).length,
    text: textOrNull,
  };
}

export interface InstanceLogs {
  latest_log: LoadedTextFile;
  debug_log: LoadedTextFile;
}

export function loadInstanceLogs(instanceDir: string): InstanceLogs {
  return {
    latest_log: loadTextFile(instanceDir, "logs/latest.log"),
    debug_log: loadTextFile(instanceDir, "logs/debug.log"),
  };
}
