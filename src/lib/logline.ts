export interface ParsedLogLine {
  line: number;
  raw: string;
  bytes_with_newline: number;
  timestamp: string | null;
  epoch_ms: number | null;
  thread: string | null;
  level: string | null;
  logger: string | null;
  message: string;
}

const LOG_LINE_RE = /^\[([^\]]+)\] \[([^/\]]+)\/([A-Z]+)\](?: \[([^\]]+)\])?: ?(.*)$/;
const MONTHS: Record<string, number> = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};

export function parseLogTimestamp(timestamp: string): number | null {
  const dated = /^(\d{2})([A-Z][a-z]{2})(\d{4}) (\d{2}):(\d{2}):(\d{2})\.(\d{1,3})$/.exec(timestamp);
  if (dated !== null) {
    const day = Number(dated[1]);
    const monthName = dated[2] ?? "";
    const year = Number(dated[3]);
    const hour = Number(dated[4]);
    const minute = Number(dated[5]);
    const second = Number(dated[6]);
    const millisRaw = dated[7] ?? "0";
    const millis = Number(millisRaw.padEnd(3, "0"));
    const month = MONTHS[monthName];
    if (month === undefined) return null;
    return Date.UTC(year, month, day, hour, minute, second, millis);
  }
  return null;
}

export function parseLogLine(rawWithCr: string, lineNumber: number, bytesWithNewline?: number): ParsedLogLine {
  const raw = rawWithCr.endsWith("\r") ? rawWithCr.slice(0, -1) : rawWithCr;
  const bytes = bytesWithNewline ?? Buffer.byteLength(rawWithCr, "utf8");
  const match = LOG_LINE_RE.exec(raw);
  if (match !== null) {
    const timestamp = match[1] ?? null;
    return {
      line: lineNumber,
      raw,
      bytes_with_newline: bytes,
      timestamp,
      epoch_ms: timestamp === null ? null : parseLogTimestamp(timestamp),
      thread: match[2] ?? null,
      level: match[3] ?? null,
      logger: match[4] ?? null,
      message: match[5] ?? "",
    };
  }
  return {
    line: lineNumber,
    raw,
    bytes_with_newline: bytes,
    timestamp: null,
    epoch_ms: null,
    thread: null,
    level: null,
    logger: null,
    message: raw,
  };
}

export function parseLogText(text: string): ParsedLogLine[] {
  const rawLines = text.split("\n");
  const hadTrailingNewline = rawLines.length > 0 && rawLines[rawLines.length - 1] === "";
  if (hadTrailingNewline) rawLines.pop();
  const out: ParsedLogLine[] = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const rawWithCr = rawLines[i] ?? "";
    const hasNewline = i < rawLines.length - 1 || hadTrailingNewline;
    const bytesWithNewline = Buffer.byteLength(rawWithCr, "utf8") + (hasNewline ? 1 : 0);
    out.push(parseLogLine(rawWithCr, i + 1, bytesWithNewline));
  }
  return out;
}

export function logsMessages(lines: ParsedLogLine[]): string[] {
  return lines.map((line) => line.message);
}

export function formatSeconds(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function parseTimestampEpoch(timestamp: string | null): number | null {
  if (timestamp === null) return null;
  return parseLogTimestamp(timestamp);
}
