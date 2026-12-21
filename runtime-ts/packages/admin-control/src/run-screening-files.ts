import { filePreviewKind } from "@hoox/protocol/file-references";
import { protectScreeningText } from "./run-screening-context.js";

const googleHost = "generativelanguage.googleapis.com";
const maxDocumentCharacters = 12_000;
const maxPdfSourcePages = 30;

export interface ScreeningFile {
  readonly role: "attachment" | "deliverable";
  readonly mediaType: string;
  readonly bytes: Uint8Array;
  readonly previewName?: string;
  readonly factIndex?: number;
}

export function canInspectScreeningFile(mediaType: string, name?: string) {
  if (
    /^(?:text\/(?:plain|csv|markdown|tab-separated-values)|application\/(?:pdf|json))(?:;|$)/iu.test(
      mediaType,
    )
  )
    return true;
  if (!name || mediaType.split(";")[0]?.toLowerCase() !== "application/octet-stream") return false;
  const kind = filePreviewKind(name, mediaType);
  return (
    kind === "text" ||
    kind === "markdown" ||
    kind === "code" ||
    (kind === "table" && /\.(?:csv|tsv)$/iu.test(name))
  );
}

export class ScreeningFileRequestError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfter: string | null,
  ) {
    super("Screening file request failed");
  }
}

async function extractText(file: ScreeningFile) {
  if (!canInspectScreeningFile(file.mediaType, file.previewName)) return undefined;
  if (file.mediaType.split(";")[0]?.toLowerCase() !== "application/pdf") {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(file.bytes);
    for (const point of text) {
      const code = point.charCodeAt(0);
      if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127) return undefined;
    }
    return { text, reduced: false };
  }
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const job = getDocument({
    data: file.bytes.slice(),
    stopAtErrors: true,
    enableXfa: false,
    useWorkerFetch: false,
    verbosity: 0,
  });
  try {
    const document = await job.promise;
    const parts: string[] = [];
    let reduced = document.numPages > maxPdfSourcePages;
    let count = 0;
    for (let index = 1; index <= Math.min(document.numPages, maxPdfSourcePages); index++) {
      const page = await document.getPage(index);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : " ") : ""))
        .join("");
      if (!text.trim()) reduced = true;
      count += text.length;
      parts.push(text);
      if (count > maxDocumentCharacters) {
        reduced = true;
        break;
      }
    }
    return { text: parts.join("\n\n"), reduced };
  } finally {
    await job.destroy();
  }
}

// Files API 的 Decisions 文档只接受 PDF。重新排版脱敏正文，原文件对象、元数据和二进制层不出站。
function pdfFromText(text: string) {
  const lines = text.split("\n").flatMap((line) => line.match(/.{1,54}/gu) ?? [""]);
  const pages = Array.from({ length: Math.ceil(lines.length / 50) }, (_, index) =>
    lines.slice(index * 50, index * 50 + 50),
  );
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, index) => `${6 + index * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type0 /BaseFont /ScreeningUnicode /Encoding /Identity-H /DescendantFonts [4 0 R] /ToUnicode 5 0 R >>",
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /ScreeningUnicode /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /CIDToGIDMap /Identity /DW 1000 >>",
    "",
  ];
  const unicodeMap = `/CIDInit /ProcSet findresource begin
12 dict begin begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /ScreeningUnicode def /CMapType 2 def
1 begincodespacerange <0000> <FFFF> endcodespacerange
1 beginbfrange <0000> <FFFF> <0000> endbfrange
endcmap CMapName currentdict /CMap defineresource pop end end`;
  objects[4] = `<< /Length ${unicodeMap.length} >>\nstream\n${unicodeMap}\nendstream`;
  for (const [index, page] of pages.entries()) {
    const stream = `BT /F1 10 Tf 14 TL 30 790 Td\n${page
      .map((line) => `<${Buffer.from(line, "utf16le").swap16().toString("hex")}> Tj T*`)
      .join("\n")}\nET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${7 + index * 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    );
  }
  let pdf = "%PDF-1.4\n";
  const positions = ["0000000000 65535 f "];
  for (const [index, object] of objects.entries()) {
    positions.push(`${String(pdf.length).padStart(10, "0")} 00000 n `);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  return Buffer.from(
    `${pdf}xref\n0 ${positions.length}\n${positions.join("\n")}\ntrailer\n<< /Size ${positions.length} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`,
    "ascii",
  );
}

export async function prepareScreeningFile(
  file: ScreeningFile,
  key: string,
  redact: boolean,
  platformSecrets?: readonly string[],
) {
  try {
    const source = await extractText(file);
    if (!source) return undefined;
    const cleaned = protectScreeningText(source.text, key, redact, platformSecrets);
    if (!cleaned.trim()) return undefined;
    const utf8 = Buffer.from(cleaned);
    const reduced = source.reduced || utf8.length > maxDocumentCharacters;
    const content = utf8.subarray(0, maxDocumentCharacters).toString("utf8");
    return { document: pdfFromText(content), reduced };
  } catch {
    return undefined;
  }
}

export async function uploadScreeningFile(
  document: Buffer,
  role: ScreeningFile["role"],
  key: string,
  request: typeof fetch,
  signal: AbortSignal,
) {
  const start = await request(`https://${googleHost}/upload/v1beta/files`, {
    method: "POST",
    redirect: "error",
    signal,
    headers: {
      "x-goog-api-key": key,
      "content-type": "application/json",
      "x-goog-upload-protocol": "resumable",
      "x-goog-upload-command": "start",
      "x-goog-upload-header-content-type": "application/pdf",
      "x-goog-upload-header-content-length": String(document.length),
    },
    body: JSON.stringify({ file: { display_name: role } }),
  });
  const address = start.headers.get("x-goog-upload-url");
  await start.body?.cancel().catch(() => undefined);
  if (!start.ok)
    throw new ScreeningFileRequestError(start.status, start.headers.get("retry-after"));
  const upload = address ? new URL(address) : undefined;
  if (
    upload?.origin !== `https://${googleHost}` ||
    !upload.pathname.startsWith("/upload/v1beta/files") ||
    upload.username ||
    upload.password
  )
    throw new Error("Invalid Files API upload URL");
  const response = await request(upload, {
    method: "POST",
    redirect: "error",
    signal,
    headers: {
      "content-type": "application/pdf",
      "x-goog-upload-command": "upload, finalize",
      "x-goog-upload-offset": "0",
    },
    body: new Uint8Array(document),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new ScreeningFileRequestError(response.status, response.headers.get("retry-after"));
  }
  const result = (await response.json()) as { file?: { name?: string; uri?: string } };
  const name = result.file?.name;
  const uri = result.file?.uri;
  if (
    typeof name !== "string" ||
    !/^files\/[A-Za-z0-9_-]{1,128}$/u.test(name) ||
    (uri !== `https://${googleHost}/v1beta/${name}` && uri !== `https://${googleHost}/v1/${name}`)
  )
    throw new Error("Invalid Files API response");
  return { name, uri };
}

export async function deleteScreeningFile(name: string, key: string, request: typeof fetch) {
  const response = await request(`https://${googleHost}/v1beta/${name}`, {
    method: "DELETE",
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
    headers: { "x-goog-api-key": key },
  });
  await response.body?.cancel().catch(() => undefined);
}
