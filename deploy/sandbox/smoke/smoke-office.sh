#!/usr/bin/env bash
# Hoox 文档版沙箱（hoox-office-base）中文全格式冒烟验收脚本。
# 验证：
#   1. 空工作区基线（/workspace 必须完全为空且对运行账号可写）、合规约束（无 Ghostscript / 无 PyMuPDF）与中文字体别名映射
#   2. 中文 DOCX（docx npm + python-docx + pandoc + LibreOffice PDF + pdftoppm）
#   3. 中文 PPTX（pptxgenjs + react-icons/sharp + python-pptx + LibreOffice PDF + pdftoppm）
#   4. 清洗中文 CSV、写入 XLSX 并用 LibreOffice 重算公式
#   5. 中文 PDF（WeasyPrint + ReportLab CID + pypdf 合并 + qpdf 校验 + pdfplumber + pypdfium2 + pdf2image）
#   6. 用清洗后的数据渲染 Matplotlib 中文图表
#   7. 可选：设置 MANAGED_SKILLS_DIR=/path/to/runtime-ts/managed-skills 时，顺带验证内置文档 Skills 脚本
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/hoox-office-smoke.XXXXXX")"
cleanup() {
  rm -rf -- "${WORK_DIR}"
}
trap cleanup EXIT

cd "${WORK_DIR}"
echo "==> [1/6] 空工作区基线、合规红线与中文字体映射检查"
if [ ! -d /workspace ] || [ ! -w /workspace ]; then
  echo "FAIL: /workspace 不存在或对当前用户不可写" >&2
  ls -ld /workspace >&2 || true
  exit 1
fi
if [ -n "$(ls -A /workspace)" ]; then
  echo "FAIL: /workspace 镜像基线非空，将导致运行期 assertEmptyWorkspaceBaseline() 失败" >&2
  ls -la /workspace >&2
  exit 1
fi
if command -v gs >/dev/null 2>&1; then
  echo "FAIL: 检测到 AGPL 组件 ghostscript (gs)" >&2
  exit 1
fi

python3 - <<'PY'
import importlib.util
assert importlib.util.find_spec("fitz") is None, "检测到 AGPL 组件 PyMuPDF (fitz)"
for mod in [
    "docx", "openpyxl", "pptx", "pypdf", "pdfplumber", "reportlab",
    "weasyprint", "markitdown", "defusedxml", "lxml", "PIL",
    "pypdfium2", "pdf2image", "pandas", "numpy", "matplotlib",
]:
    __import__(mod)
print("OK: Python 核心文档依赖完整且无 PyMuPDF")
PY

# envd 的 stderr 可能是不可重新打开的管道，直接使用继承的文件描述符。
echo_to_stderr() {
  local output
  output="$(cat)"
  printf '%s\n' "$output" >&2
  printf '%s\n' "$output"
}
fc-match "Microsoft YaHei" | echo_to_stderr | grep -qi "Noto Sans CJK"
fc-match "SimSun" | echo_to_stderr | grep -qi "Noto Serif CJK"
fc-match "Calibri" | echo_to_stderr | grep -qi "Carlito"

echo "==> [2/6] 中文 DOCX 生成、转换与渲染验证"
node - "${WORK_DIR}/chinese-report.docx" <<'NODE'
const fs = require("node:fs");
const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, HeadingLevel } = require("docx");

async function main() {
  const outPath = process.argv[2];
  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({
            heading: HeadingLevel.HEADING_1,
            children: [
              new TextRun({
                text: "2026 年度季度营收报告",
                bold: true,
                font: { name: "Noto Sans CJK SC", eastAsia: "Noto Sans CJK SC" },
              }),
            ],
          }),
          new Paragraph({
            children: [
              new TextRun({
                text: "北京研发中心与上海团队顺利完成第一季度目标，核心指标保持稳健增长。",
                font: { name: "Noto Serif CJK SC", eastAsia: "Noto Serif CJK SC" },
              }),
            ],
          }),
          new Table({
            columnWidths: [4500, 4500],
            rows: [
              new TableRow({
                children: [
                  new TableCell({
                    width: { size: 4500, type: WidthType.DXA },
                    children: [new Paragraph("部门")],
                  }),
                  new TableCell({
                    width: { size: 4500, type: WidthType.DXA },
                    children: [new Paragraph("营收（人民币）")],
                  }),
                ],
              }),
              new TableRow({
                children: [
                  new TableCell({
                    width: { size: 4500, type: WidthType.DXA },
                    children: [new Paragraph("云沙箱产品线")],
                  }),
                  new TableCell({
                    width: { size: 4500, type: WidthType.DXA },
                    children: [new Paragraph("¥1,280,000")],
                  }),
                ],
              }),
            ],
          }),
        ],
      },
    ],
  });
  const buffer = await Packer.toBuffer(doc);
  fs.writeFileSync(outPath, buffer);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
NODE

python3 - "${WORK_DIR}/chinese-report.docx" <<'PY'
import sys
from docx import Document
doc = Document(sys.argv[1])
full_text = "\n".join(p.text for p in doc.paragraphs)
assert "年度季度营收报告" in full_text, full_text
assert "北京研发中心" in full_text, full_text
assert [cell.text for cell in doc.tables[0].rows[1].cells] == ["云沙箱产品线", "¥1,280,000"]
print("OK: python-docx 读取中文 DOCX 正常")
PY

pandoc -t markdown "${WORK_DIR}/chinese-report.docx" | grep -F "年度季度营收报告" >/dev/null
soffice --headless --nologo --nodefault --nolockcheck --norestore \
  "-env:UserInstallation=file://${WORK_DIR}/lo-docx" \
  --convert-to pdf --outdir "${WORK_DIR}" "${WORK_DIR}/chinese-report.docx"
pdftotext "${WORK_DIR}/chinese-report.pdf" - | grep -F "年度季度营收报告" >/dev/null
test "$(pdfinfo "${WORK_DIR}/chinese-report.pdf" | awk '/^Pages:/ {print $2}')" = 1
pdftoppm -png -r 100 "${WORK_DIR}/chinese-report.pdf" "${WORK_DIR}/docx-page"

echo "==> [3/6] 中文 PPTX 生成（pptxgenjs + react-icons/sharp）、转换与渲染验证"
node - "${WORK_DIR}/chinese-deck.pptx" <<'NODE'
const React = require("react");
const ReactDOMServer = require("react-dom/server");
const { FaChartBar } = require("react-icons/fa");
const sharp = require("sharp");
const PptxGenJS = require("pptxgenjs");

async function main() {
  const outPath = process.argv[2];
  const svg = ReactDOMServer.renderToStaticMarkup(
    React.createElement(FaChartBar, { color: "#1E2761", size: 256 }),
  );
  const pngBuffer = await sharp(Buffer.from(svg)).png().toBuffer();

  const pres = new PptxGenJS();
  pres.layout = "LAYOUT_16x9";
  pres.title = "季度产品复盘";

  const slide = pres.addSlide();
  slide.addText("季度产品复盘与下阶段规划", {
    x: 0.6,
    y: 0.5,
    w: 8.8,
    h: 0.9,
    fontSize: 32,
    bold: true,
    fontFace: "Noto Sans CJK SC",
    color: "1E2761",
    isTextBox: true,
  });
  slide.addText("核心指标达成：文档沙箱交付效率提升 60%，支持中文排版与可视化自检。", {
    x: 0.6,
    y: 1.8,
    w: 6.2,
    h: 1.5,
    fontSize: 16,
    fontFace: "Noto Sans CJK SC",
    color: "333333",
    isTextBox: true,
  });
  slide.addImage({
    data: `image/png;base64,${pngBuffer.toString("base64")}`,
    x: 7.4,
    y: 1.8,
    w: 1.6,
    h: 1.6,
  });

  await pres.writeFile({ fileName: outPath });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
NODE

python3 - "${WORK_DIR}/chinese-deck.pptx" <<'PY'
import sys
from pptx import Presentation
prs = Presentation(sys.argv[1])
assert len(prs.slides) == 1
texts = []
for slide in prs.slides:
    for shape in slide.shapes:
        if shape.has_text_frame:
            texts.append(shape.text_frame.text)
joined = "\n".join(texts)
assert "季度产品复盘" in joined, joined
assert "核心指标达成" in joined, joined
print("OK: python-pptx 读取中文 PPTX 正常")
PY

soffice --headless --nologo --nodefault --nolockcheck --norestore \
  "-env:UserInstallation=file://${WORK_DIR}/lo-pptx" \
  --convert-to pdf --outdir "${WORK_DIR}" "${WORK_DIR}/chinese-deck.pptx"
pdftotext "${WORK_DIR}/chinese-deck.pdf" - | grep -F "季度产品复盘" >/dev/null
test "$(pdfinfo "${WORK_DIR}/chinese-deck.pdf" | awk '/^Pages:/ {print $2}')" = 1
pdftoppm -png -r 100 "${WORK_DIR}/chinese-deck.pdf" "${WORK_DIR}/pptx-slide"

echo "==> [4/6] 清洗中文 CSV、生成 XLSX 并重算公式"
python3 - "${SCRIPT_DIR}/sales.csv" "${WORK_DIR}/chinese-budget.xlsx" <<'PY'
import sys
import openpyxl
import pandas as pd
from openpyxl.styles import Font

raw = pd.read_csv(sys.argv[1])
clean = raw.drop_duplicates()
assert len(raw) == 4 and len(clean) == 3
wb = openpyxl.Workbook()
ws = wb.active
ws.title = "财务汇总"
title_font = Font(name="Noto Sans CJK SC", bold=True)
ws.append([*clean.columns, "合计"])
for cell in ws[1]:
    cell.font = title_font
for row_number, values in enumerate(clean.itertuples(index=False, name=None), start=2):
    ws.append([*values, f"=SUM(B{row_number}:C{row_number})"])
last_item = ws.max_row
ws.append(["总计", *(f"=SUM({column}2:{column}{last_item})" for column in "BCD")])
for row in ws.iter_rows(min_row=2, min_col=2, max_col=4):
    for cell in row:
        cell.number_format = "¥#,##0"
wb.save(sys.argv[2])
PY

mkdir -p "${WORK_DIR}/recalc"
soffice --headless --nologo --nodefault --nolockcheck --norestore \
  "-env:UserInstallation=file://${WORK_DIR}/lo-xlsx" \
  --convert-to xlsx --outdir "${WORK_DIR}/recalc" "${WORK_DIR}/chinese-budget.xlsx"

python3 - "${WORK_DIR}/recalc/chinese-budget.xlsx" <<'PY'
import sys
import openpyxl
import pandas as pd

wb = openpyxl.load_workbook(sys.argv[1], data_only=True)
ws = wb["财务汇总"]
assert ws.max_row == 5
assert [ws[f"D{row}"].value for row in range(2, 6)] == [300, 450, -15, 735]
formulas = openpyxl.load_workbook(sys.argv[1])["财务汇总"]
assert all(formulas[f"D{row}"].data_type == "f" for row in range(2, 6))

df = pd.read_excel(sys.argv[1], sheet_name="财务汇总")
assert "项目" in df.columns and "基础设施" in df["项目"].values
print("OK: openpyxl 公式重算与 pandas 读取中文 XLSX 正常")
PY

markitdown "${WORK_DIR}/recalc/chinese-budget.xlsx" | grep -F "财务汇总" >/dev/null

echo "==> [5/6] 中文 PDF 生成（WeasyPrint + ReportLab）、合并（pypdf）、校验（qpdf）与提取（pdfplumber）"
python3 - "${WORK_DIR}" <<'PY'
import csv, pathlib, sys
import pdfplumber
import pypdfium2
from pdf2image import convert_from_path
from pypdf import PdfReader, PdfWriter
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen import canvas
from weasyprint import HTML

work = pathlib.Path(sys.argv[1])

weasy_pdf = work / "chinese-weasy.pdf"
HTML(
    string="""
    <!doctype html>
    <html lang="zh-CN">
      <head>
        <meta charset="utf-8" />
        <style>
          body { font-family: "Noto Sans CJK SC", sans-serif; padding: 24px; color: #111; }
          h1 { font-family: "Noto Serif CJK SC", serif; color: #1e2761; }
          table { border-collapse: collapse; width: 100%; margin-top: 16px; }
          th, td { border: 1px solid #999; padding: 8px; text-align: left; }
        </style>
      </head>
      <body>
        <h1>中文排版验证报告</h1>
        <p>使用 WeasyPrint 与思源字体渲染中文段落与表格。</p>
        <table>
          <tr><th>指标</th><th>数值</th></tr>
          <tr><td>响应时间</td><td>120ms</td></tr>
        </table>
      </body>
    </html>
    """
).write_pdf(weasy_pdf)

rl_pdf = work / "chinese-reportlab.pdf"
pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
c = canvas.Canvas(str(rl_pdf), pagesize=A4)
c.setFont("STSong-Light", 14)
c.drawString(72, 760, "ReportLab 中文 CID 字体验证页")
c.save()

merged_pdf = work / "chinese-merged.pdf"
writer = PdfWriter()
for part in (weasy_pdf, rl_pdf):
    reader = PdfReader(str(part))
    for page in reader.pages:
        writer.add_page(page)
with merged_pdf.open("wb") as fh:
    writer.write(fh)

with pdfplumber.open(str(merged_pdf)) as pdf:
    assert len(pdf.pages) == 2, len(pdf.pages)
    first_text = pdf.pages[0].extract_text() or ""
    assert "中文排版验证报告" in first_text, first_text
    tables = pdf.pages[0].extract_tables()
    assert tables == [[["指标", "数值"], ["响应时间", "120ms"]]], tables
    with (work / "pdf-table.csv").open("w", encoding="utf-8", newline="") as output:
        csv.writer(output, lineterminator="\n").writerows(tables[0])

# 验证 pypdfium2 与 pdf2image 渲染能力
doc = pypdfium2.PdfDocument(str(merged_pdf))
bitmap = doc[0].render(scale=1.5)
pil_img = bitmap.to_pil()
assert pil_img.width > 400 and pil_img.height > 400
doc.close()

imgs = convert_from_path(str(merged_pdf), first_page=1, last_page=1, dpi=100)
assert len(imgs) == 1 and imgs[0].width > 400
print("OK: WeasyPrint + ReportLab + pypdf + pdfplumber + pypdfium2 + pdf2image 验证通过")
PY

qpdf --check "${WORK_DIR}/chinese-merged.pdf" >/dev/null
pdftotext "${WORK_DIR}/chinese-merged.pdf" - | grep -F "中文排版验证报告" >/dev/null
grep -Fx '响应时间,120ms' "${WORK_DIR}/pdf-table.csv" >/dev/null

echo "==> [6/6] Matplotlib 中文图表与已渲染页面像素自检"
python3 - "${WORK_DIR}" <<'PY'
import pathlib, sys, warnings
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import pandas as pd
from PIL import Image, ImageStat

work = pathlib.Path(sys.argv[1])
chart_path = work / "chinese-chart.png"
cleaned = pd.read_excel(work / "recalc" / "chinese-budget.xlsx", sheet_name="财务汇总")
items = cleaned.iloc[:-1]
warnings.filterwarnings("error", message=r"Glyph .* missing from font")

fig, ax = plt.subplots(figsize=(6, 4))
ax.bar(items["项目"], items["合计"])
ax.set_title("项目收支合计")
ax.set_ylabel("数值")
fig.tight_layout()
fig.savefig(chart_path, dpi=120)
plt.close(fig)

for pattern in ("docx-page-*.png", "pptx-slide-*.png", "chinese-chart.png"):
    files = sorted(work.glob(pattern))
    assert files, f"未生成预期渲染图：{pattern}"
    img = Image.open(files[0]).convert("RGB")
    assert img.width >= 300 and img.height >= 200, (files[0], img.size)
    stddev = max(ImageStat.Stat(img).stddev)
    assert stddev > 3.0, f"渲染图疑似空白：{files[0]} stddev={stddev}"
print("OK: Matplotlib 中文图表与 DOCX/PPTX 渲染图像均非空白")
PY

if [ -n "${MANAGED_SKILLS_DIR:-}" ] && [ -d "${MANAGED_SKILLS_DIR}" ]; then
  echo "==> [附加] 使用仓库内置文档 Skills 脚本验证中文产物"
  python3 "${MANAGED_SKILLS_DIR}/pptx/scripts/slide_text.py" "${WORK_DIR}/chinese-deck.pptx" \
    | grep -F "季度产品复盘" >/dev/null
  python3 "${MANAGED_SKILLS_DIR}/pptx/scripts/office/validate.py" "${WORK_DIR}/chinese-deck.pptx"
  python3 "${MANAGED_SKILLS_DIR}/xlsx/scripts/recalc.py" "${WORK_DIR}/chinese-budget.xlsx" \
    | echo_to_stderr | grep -F '"status": "success"' >/dev/null
  python3 "${MANAGED_SKILLS_DIR}/docx/scripts/office/validate.py" "${WORK_DIR}/chinese-report.docx"
  echo "OK: Anthropic 文档 Skills 脚本在沙箱内运行通过"
fi

python3 "${SCRIPT_DIR}/smoke-web.py"
echo "==> hoox-office-base 全部中文冒烟验收通过"
