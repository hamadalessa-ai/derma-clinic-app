/**
 * Reads a spreadsheet saved as CSV, in the browser. Excel's "CSV UTF-8" is read as is; plain
 * "CSV" from Arabic Windows is in the older Arabic code page (Windows-1256), which would turn
 * every Arabic name into question marks if read as UTF-8 — so that is detected and decoded.
 */
export async function readCsvFile(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return decodeCsv(bytes);
}

export function decodeCsv(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, "");
  } catch {
    return new TextDecoder("windows-1256").decode(bytes);
  }
}
