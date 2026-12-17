import {
  checkOfficeArchive,
  MAX_PREVIEW_CELLS,
  type PreviewCell,
  type PreviewSheet,
  parseDelimited,
} from "./file-preview-data.js";
import { LocalError } from "./i18n/message.js";

const worker = globalThis as unknown as {
  onmessage: (event: MessageEvent<{ data: ArrayBuffer; name: string }>) => void;
  postMessage: (message: unknown) => void;
};
worker.onmessage = (event) => {
  void parse(event.data)
    .then((sheets) => worker.postMessage({ sheets }))
    .catch((error: unknown) =>
      worker.postMessage({
        error: error instanceof LocalError ? error.copy : { key: "spreadsheetParseError" },
      }),
    );
};
async function parse({ data, name }: { data: ArrayBuffer; name: string }): Promise<PreviewSheet[]> {
  if (!name.toLowerCase().endsWith(".xlsx"))
    return [
      parseDelimited(
        new TextDecoder("utf-8", { fatal: true }).decode(data),
        name.toLowerCase().endsWith(".tsv") ? "\t" : ",",
      ),
    ];
  checkOfficeArchive(data);
  const [{ default: ExcelJS }, { default: JSZip }] = await Promise.all([
    import("exceljs"),
    import("jszip"),
  ]);
  const zip = await JSZip.loadAsync(data);
  const drawings = zip.file(/^xl\/drawings\/[^/]+\.xml$/u);
  // ExcelJS 按固定前缀解析绘图。表格预览只用单元格，须同时跳过绘图部件和工作表中的引用。
  for (const drawing of drawings) zip.remove(drawing.name);
  const cellsOnly =
    drawings.length === 0
      ? data
      : await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(cellsOnly, { ignoreNodes: ["drawing"] });
  let count = 0;
  return workbook.worksheets
    .filter((sheet) => sheet.state === "visible")
    .map((sheet) => {
      count += sheet.rowCount * sheet.columnCount;
      if (count > MAX_PREVIEW_CELLS || sheet.columnCount > 16384)
        throw new LocalError("tableCellLimit");
      const rows: PreviewCell[][] = [];
      for (let r = 1; r <= sheet.rowCount; r++) {
        const row: PreviewCell[] = [];
        for (let c = 1; c <= sheet.columnCount; c++) {
          const cell = sheet.getCell(r, c);
          const fill = cell.fill;
          const color = cell.font?.color?.argb;
          const background = fill?.type === "pattern" ? fill.fgColor?.argb : undefined;
          row.push({
            text: cell.text,
            ...(cell.type === ExcelJS.ValueType.Formula && cell.result === undefined
              ? { missingFormulaResult: true }
              : {}),
            ...(cell.font?.bold ? { bold: true } : {}),
            ...(color && /^[A-Fa-f0-9]{8}$/u.test(color) ? { color: `#${color.slice(2)}` } : {}),
            ...(background && /^[A-Fa-f0-9]{8}$/u.test(background)
              ? { background: `#${background.slice(2)}` }
              : {}),
          });
        }
        rows.push(row);
      }
      const merges = (sheet.model.merges ?? []).map((range) => {
        const cells = range.split(":");
        const first = sheet.getCell(cells[0] ?? "A1");
        const last = sheet.getCell(cells[1] ?? cells[0] ?? "A1");
        return {
          top: Number(first.row) - 1,
          left: Number(first.col) - 1,
          bottom: Number(last.row) - 1,
          right: Number(last.col) - 1,
        };
      });
      return { name: sheet.name, rows, merges };
    });
}
