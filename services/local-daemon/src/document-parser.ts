import { extname } from "node:path";
import { inflateRawSync, inflateSync } from "node:zlib";
import type { DocumentAttachment } from "@code-agent/agent-contracts";

const MAX_EXTRACTED_CHARS = 24_000;
const MAX_INFLATE_BYTES = 2 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 256;

interface ZipEntry {
  name: string;
  data: Buffer;
}

/**
 * Minimal pure-Node ZIP reader supporting stored (0) and deflate (8) entries,
 * reading Central Directory headers so data-descriptor entries work reliably.
 */
export function readZipEntries(buf: Buffer): ZipEntry[] {
  // Locate End of Central Directory (PK\x05\x06)
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return [];

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries: ZipEntry[] = [];

  for (let i = 0; i < totalEntries && i < MAX_ZIP_ENTRIES && cdOffset + 46 <= buf.length; i += 1) {
    if (buf.readUInt32LE(cdOffset) !== 0x02014b50) break;
    const method = buf.readUInt16LE(cdOffset + 10);
    const compressedSize = buf.readUInt32LE(cdOffset + 20);
    const nameLen = buf.readUInt16LE(cdOffset + 28);
    const extraLen = buf.readUInt16LE(cdOffset + 30);
    const commentLen = buf.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = buf.readUInt32LE(cdOffset + 42);
    const name = buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString("utf8");
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const rawSlice = buf.subarray(dataStart, dataStart + compressedSize);

    try {
      const data =
        method === 0
          ? rawSlice.subarray(0, MAX_INFLATE_BYTES)
          : method === 8
            ? inflateRawSync(rawSlice, { maxOutputLength: MAX_INFLATE_BYTES })
            : null;
      if (data) entries.push({ name, data });
    } catch {
      // Skip corrupt/unsupported/oversized entry
    }
  }

  return entries;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

export function extractDocxText(buf: Buffer): string {
  const entries = readZipEntries(buf);
  const docEntry = entries.find((e) => e.name === "word/document.xml");
  if (!docEntry) return "";
  const xml = docEntry.data.toString("utf8");
  const withBreaks = xml
    .replace(/<\/w:p>/g, "\n")
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:br[^>]*\/>/g, "\n");
  return decodeXmlEntities(withBreaks.replace(/<[^>]+>/g, ""))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extractXlsxText(buf: Buffer): string {
  const entries = readZipEntries(buf);
  const sharedEntry = entries.find((e) => e.name === "xl/sharedStrings.xml");
  const sharedStrings: string[] = [];
  if (sharedEntry) {
    const sXml = sharedEntry.data.toString("utf8");
    const siMatches = sXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g);
    for (const m of siMatches) {
      const text = decodeXmlEntities((m[1] ?? "").replace(/<[^>]+>/g, ""));
      sharedStrings.push(text);
    }
  }

  const sheetEntries = entries
    .filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name));

  const sections: string[] = [];
  for (const sheet of sheetEntries) {
    const xml = sheet.data.toString("utf8");
    const rows: string[] = [];
    for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: string[] = [];
      for (const cellMatch of (rowMatch[1] ?? "").matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attrs = cellMatch[1] ?? "";
        const body = cellMatch[2] ?? "";
        const typeMatch = attrs.match(/\bt="([^"]+)"/);
        const cellType = typeMatch?.[1] ?? "";
        const vMatch = body.match(/<v>([\s\S]*?)<\/v>/);
        const isMatch = body.match(/<is>([\s\S]*?)<\/is>/);
        let val = "";
        if (cellType === "s" && vMatch?.[1] !== undefined) {
          val = sharedStrings[Number(vMatch[1])] ?? "";
        } else if (cellType === "inlineStr" && isMatch?.[1] !== undefined) {
          val = decodeXmlEntities(isMatch[1].replace(/<[^>]+>/g, ""));
        } else if (vMatch?.[1] !== undefined) {
          val = decodeXmlEntities(vMatch[1]);
        }
        cells.push(val.replace(/\t|\r?\n/g, " "));
      }
      if (cells.some((c) => c.length > 0)) {
        rows.push(cells.join("\t"));
      }
    }
    if (rows.length > 0) {
      sections.push(`[${sheet.name}]\n${rows.join("\n")}`);
    }
  }
  return sections.join("\n\n").trim();
}

function extractPdfStrings(raw: string): string[] {
  const out: string[] = [];
  for (const m of raw.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g)) {
    const unescaped = (m[1] ?? "")
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "")
      .replace(/\\t/g, "\t")
      .replace(/\\([()\\])/g, "$1");
    if (unescaped.trim()) out.push(unescaped);
  }
  for (const m of raw.matchAll(/\[([^\]]+)\]\s*TJ/g)) {
    const inner = m[1] ?? "";
    const parts: string[] = [];
    for (const p of inner.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)) {
      parts.push((p[1] ?? "").replace(/\\([()\\])/g, "$1"));
    }
    const joined = parts.join("");
    if (joined.trim()) out.push(joined);
  }
  return out;
}

export function extractPdfText(buf: Buffer): string {
  const rawLatin = buf.toString("latin1");
  const chunks: string[] = [...extractPdfStrings(rawLatin)];

  for (const streamMatch of rawLatin.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    const streamContent = streamMatch[1] ?? "";
    const streamBuf = Buffer.from(streamContent, "latin1");
    try {
      const inflated = inflateSync(streamBuf, { maxOutputLength: MAX_INFLATE_BYTES }).toString("latin1");
      chunks.push(...extractPdfStrings(inflated));
    } catch {
      // Not zlib-compressed or unsupported filter / exceeded safety cap
    }
  }

  return chunks.join(" ").replace(/\s{2,}/g, " ").trim();
}

export function extractDocumentText(doc: DocumentAttachment): string {
  const base64 = doc.dataBase64.replace(/^data:[^;]+;base64,/, "");
  const buf = Buffer.from(base64, "base64");
  const ext = extname(doc.name).toLowerCase();

  let extracted = "";
  if (ext === ".docx") {
    extracted = extractDocxText(buf);
  } else if (ext === ".xlsx" || ext === ".xlsm") {
    extracted = extractXlsxText(buf);
  } else if (ext === ".pdf") {
    extracted = extractPdfText(buf);
  } else {
    extracted = buf.toString("utf8").trim();
  }

  if (!extracted) {
    return `[Attached Document: ${doc.name} (${buf.length} bytes) — no extractable plain text found]`;
  }
  const clipped = extracted.length > MAX_EXTRACTED_CHARS ? `${extracted.slice(0, MAX_EXTRACTED_CHARS)}\n...[truncated]` : extracted;
  return `[Attached Document: ${doc.name}]\n${clipped}`;
}
