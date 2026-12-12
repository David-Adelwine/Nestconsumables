import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";

export type XlsxRow = {
  rowNumber: number;
  cells: string[];
};

export type XlsxSheet = {
  name: string;
  rows: XlsxRow[];
};

const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 2500;
const MAX_UNCOMPRESSED_BYTES = 32 * 1024 * 1024;

function decodeXml(value: string) {
  return value
    .replace(/&#x([\da-f]+);/gi, (_, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 16)),
    )
    .replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 10)),
    )
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function xmlAttribute(xml: string, attribute: string) {
  const escaped = attribute.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = xml.match(new RegExp(`(?:^|\\s)${escaped}="([^"]*)"`));
  return match ? decodeXml(match[1]) : null;
}

function findEndOfCentralDirectory(archive: Buffer) {
  const signature = 0x06054b50;
  const minimum = Math.max(0, archive.length - 65_557);
  for (let offset = archive.length - 22; offset >= minimum; offset -= 1) {
    if (archive.readUInt32LE(offset) === signature) return offset;
  }
  throw new Error("This file is not a supported Excel workbook (.xlsx).");
}

function unzipSelectedFiles(archive: Buffer) {
  if (archive.length > MAX_UPLOAD_BYTES) {
    throw new Error("The workbook is larger than the 4 MB upload limit.");
  }

  const eocd = findEndOfCentralDirectory(archive);
  const entryCount = archive.readUInt16LE(eocd + 10);
  const directoryOffset = archive.readUInt32LE(eocd + 16);
  if (entryCount > MAX_ARCHIVE_ENTRIES) {
    throw new Error("The workbook contains too many files to import safely.");
  }

  const selected = new Map<string, Buffer>();
  let cursor = directoryOffset;
  let totalExpandedBytes = 0;
  const wanted = new Set([
    "xl/workbook.xml",
    "xl/_rels/workbook.xml.rels",
    "xl/sharedStrings.xml",
  ]);

  for (let index = 0; index < entryCount; index += 1) {
    if (archive.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("The workbook archive directory is invalid.");
    }

    const method = archive.readUInt16LE(cursor + 10);
    const compressedSize = archive.readUInt32LE(cursor + 20);
    const uncompressedSize = archive.readUInt32LE(cursor + 24);
    const filenameLength = archive.readUInt16LE(cursor + 28);
    const extraLength = archive.readUInt16LE(cursor + 30);
    const commentLength = archive.readUInt16LE(cursor + 32);
    const localOffset = archive.readUInt32LE(cursor + 42);
    const name = archive.toString(
      "utf8",
      cursor + 46,
      cursor + 46 + filenameLength,
    );

    if (uncompressedSize > MAX_UNCOMPRESSED_BYTES) {
      throw new Error("A workbook component exceeds the import size limit.");
    }
    totalExpandedBytes += uncompressedSize;
    if (totalExpandedBytes > MAX_UNCOMPRESSED_BYTES) {
      throw new Error("The expanded workbook exceeds the import size limit.");
    }

    if (wanted.has(name) || /^xl\/worksheets\/sheet\d+\.xml$/.test(name)) {
      if (archive.readUInt32LE(localOffset) !== 0x04034b50) {
        throw new Error("A workbook component has an invalid header.");
      }
      const localNameLength = archive.readUInt16LE(localOffset + 26);
      const localExtraLength = archive.readUInt16LE(localOffset + 28);
      const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
      const compressed = archive.subarray(dataOffset, dataOffset + compressedSize);
      let expanded: Buffer;
      if (method === 0) expanded = compressed;
      else if (method === 8) {
        expanded = inflateRawSync(compressed, {
          maxOutputLength: MAX_UNCOMPRESSED_BYTES,
        });
      } else {
        throw new Error("This workbook uses an unsupported compression method.");
      }
      selected.set(name, expanded);
    }

    cursor += 46 + filenameLength + extraLength + commentLength;
  }

  return selected;
}

function parseSharedStrings(xml: string | undefined) {
  if (!xml) return [] as string[];
  const strings: string[] = [];
  for (const item of xml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)) {
    const text = [...item[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
      .map((part) => decodeXml(part[1]))
      .join("");
    strings.push(text);
  }
  return strings;
}

function columnIndex(reference: string) {
  const letters = reference.match(/^[A-Z]+/i)?.[0]?.toUpperCase();
  if (!letters) return -1;
  let column = 0;
  for (const letter of letters) {
    column = column * 26 + letter.charCodeAt(0) - 64;
  }
  return column - 1;
}

function parseSheetRows(xml: string, sharedStrings: string[]): XlsxRow[] {
  const rows: XlsxRow[] = [];
  for (const rowMatch of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const rowNumber = Number(xmlAttribute(rowMatch[1], "r"));
    if (!Number.isInteger(rowNumber) || rowNumber < 1) continue;
    const cells: string[] = [];

    for (const cellMatch of rowMatch[2].matchAll(
      /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g,
    )) {
      const reference = xmlAttribute(cellMatch[1], "r");
      const index = reference ? columnIndex(reference) : -1;
      if (index < 0 || index > 500) continue;

      const type = xmlAttribute(cellMatch[1], "t");
      const body = cellMatch[2] ?? "";
      const value = body.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/)?.[1];
      const inlineText = [...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
        .map((part) => decodeXml(part[1]))
        .join("");

      if (type === "s" && value !== undefined) {
        cells[index] = sharedStrings[Number(value)] ?? "";
      } else if (type === "inlineStr") {
        cells[index] = inlineText;
      } else if (value !== undefined) {
        cells[index] = decodeXml(value);
      } else {
        cells[index] = inlineText;
      }
    }
    rows.push({ rowNumber, cells });
  }
  return rows;
}

export function parseXlsxWorkbook(bytes: Uint8Array): XlsxSheet[] {
  const archive = unzipSelectedFiles(Buffer.from(bytes));
  const workbookXml = archive.get("xl/workbook.xml")?.toString("utf8");
  const relationshipsXml = archive
    .get("xl/_rels/workbook.xml.rels")
    ?.toString("utf8");
  if (!workbookXml || !relationshipsXml) {
    throw new Error("The workbook is missing its sheet index.");
  }

  const sharedStrings = parseSharedStrings(
    archive.get("xl/sharedStrings.xml")?.toString("utf8"),
  );
  const relationships = new Map<string, string>();
  for (const relationship of relationshipsXml.matchAll(
    /<Relationship\b([^>]*)\/?\s*>/g,
  )) {
    const id = xmlAttribute(relationship[1], "Id");
    const target = xmlAttribute(relationship[1], "Target");
    if (!id || !target) continue;
    const normalized = target.startsWith("/")
      ? target.slice(1)
      : `xl/${target}`;
    relationships.set(id, normalized.replace(/^xl\/\.\//, "xl/"));
  }

  const sheets: XlsxSheet[] = [];
  for (const sheet of workbookXml.matchAll(/<sheet\b([^>]*)\/?\s*>/g)) {
    const name = xmlAttribute(sheet[1], "name");
    const relationId = xmlAttribute(sheet[1], "r:id");
    const target = relationId ? relationships.get(relationId) : null;
    const xml = target ? archive.get(target)?.toString("utf8") : null;
    if (!name || !xml) continue;
    sheets.push({ name, rows: parseSheetRows(xml, sharedStrings) });
  }

  if (!sheets.length) throw new Error("No readable worksheets were found.");
  return sheets;
}

export function workbookSha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function workbookColumnToIndex(column: string) {
  return columnIndex(column);
}
