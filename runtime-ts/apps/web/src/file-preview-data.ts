import { LocalError } from "./i18n/message.js";
import { zhCN } from "./i18n/zh-CN.js";
export type PreviewCell = {
  text: string;
  missingFormulaResult?: true;
  bold?: boolean;
  background?: string;
  color?: string;
};
export type PreviewSheet = {
  defaultName?: true;
  name: string;
  rows: PreviewCell[][];
  merges: { top: number; left: number; bottom: number; right: number }[];
};
export const MAX_PREVIEW_CELLS = 100000;

export function parseDelimited(text: string, delimiter: string): PreviewSheet {
  const rows: PreviewCell[][] = [];
  let row: PreviewCell[] = [];
  let value = "";
  let quoted = false;
  let count = 0;
  const cell = () => {
    if (++count > MAX_PREVIEW_CELLS) throw new LocalError("tableCellLimit");
    row.push({ text: value });
    value = "";
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') {
        value += '"';
        i++;
      } else if (quoted || value.length === 0) quoted = !quoted;
      else value += ch;
    } else if (!quoted && ch === delimiter) cell();
    else if (!quoted && (ch === "\n" || ch === "\r")) {
      cell();
      rows.push(row);
      row = [];
      if (ch === "\r" && text[i + 1] === "\n") i++;
    } else value += ch;
  }
  if (quoted) throw new LocalError("unclosedTableQuote");
  if (value.length > 0 || row.length > 0) {
    cell();
    rows.push(row);
  }
  return { name: zhCN.tableData, defaultName: true, rows, merges: [] };
}

/** 解压前检查 ZIP 中央目录预算；拒绝加密和 ZIP64，避免在浏览器中无界展开 Office 文件。 */
export function checkOfficeArchive(bytes: ArrayBuffer): void {
  const view = new DataView(bytes);
  let end = -1;
  for (let i = bytes.byteLength - 22; i >= Math.max(0, bytes.byteLength - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new LocalError("officeFileDamaged");
  const count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  let total = 0;
  if (count > 5000 || count === 65535) throw new LocalError("officeFileEntryLimit");
  for (let i = 0; i < count; i++) {
    if (
      offset + 46 > end ||
      view.getUint32(offset, true) !== 0x02014b50 ||
      (view.getUint16(offset + 8, true) & 1) !== 0
    )
      throw new LocalError("unsupportedOfficeStructure");
    total += view.getUint32(offset + 24, true);
    if (total > 96 * 1024 * 1024) throw new LocalError("officeFileExpandedLimit");
    offset +=
      46 +
      view.getUint16(offset + 28, true) +
      view.getUint16(offset + 30, true) +
      view.getUint16(offset + 32, true);
  }
}
