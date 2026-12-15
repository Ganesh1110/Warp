import { deflateRawSync, deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { extractDocumentText } from "../src/document-parser.ts";

function buildStoredZip(files: { name: string; content: string }[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, "utf8");
    const dataBuf = deflateRawSync(Buffer.from(f.content, "utf8"));

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(Buffer.byteLength(f.content, "utf8"), 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(Buffer.byteLength(f.content, "utf8"), 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    localParts.push(local, dataBuf);
    centralParts.push(central);
    offset += local.length + dataBuf.length;
  }

  const cd = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cd, eocd]);
}

describe("document-parser (PDF, DOCX, XLSX)", () => {
  it("extracts text from DOCX word/document.xml", () => {
    const zip = buildStoredZip([
      {
        name: "word/document.xml",
        content: "<w:document><w:body><w:p><w:r><w:t>Hello DOCX</w:t></w:r></w:p><w:p><w:r><w:t>Second line</w:t></w:r></w:p></w:body></w:document>",
      },
    ]);
    const text = extractDocumentText({ name: "notes.docx", dataBase64: zip.toString("base64") });
    expect(text).toContain("[Attached Document: notes.docx]");
    expect(text).toContain("Hello DOCX");
    expect(text).toContain("Second line");
  });

  it("extracts shared strings and sheet rows from XLSX", () => {
    const zip = buildStoredZip([
      {
        name: "xl/sharedStrings.xml",
        content: "<sst><si><t>Name</t></si><si><t>Score</t></si><si><t>Alice</t></si></sst>",
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content:
          '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>99</v></c></row></sheetData></worksheet>',
      },
    ]);
    const text = extractDocumentText({ name: "grades.xlsx", dataBase64: zip.toString("base64") });
    expect(text).toContain("[Attached Document: grades.xlsx]");
    expect(text).toContain("Name\tScore");
    expect(text).toContain("Alice\t99");
  });

  it("extracts text from compressed PDF streams", () => {
    const compressed = deflateSync(Buffer.from("BT (Hello PDF World) Tj ET", "latin1"));
    const pdf = Buffer.concat([
      Buffer.from("%PDF-1.4\n1 0 obj\n<< /Length 100 /Filter /FlateDecode >>\nstream\n", "latin1"),
      compressed,
      Buffer.from("\nendstream\nendobj\n%%EOF", "latin1"),
    ]);
    const text = extractDocumentText({ name: "report.pdf", dataBase64: pdf.toString("base64") });
    expect(text).toContain("[Attached Document: report.pdf]");
    expect(text).toContain("Hello PDF World");
  });
});
