import calendar
import os
import csv
import io
import json
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
from docx import Document
from docx.shared import Inches, Pt, RGBColor

root = Path(__file__).resolve().parent
csv_bytes = (root / "rides.csv").read_bytes()
catalog = json.loads(
    (root.parents[4] / "packages/landing-demo/src/copy.json").read_text(encoding="utf-8")
)
rows = [tuple(map(int, row)) for row in list(csv.reader(io.StringIO(csv_bytes.decode("utf-8-sig"))))[1:]]
def report(locale):
    def t(value):
        return catalog[value] if locale == "en" else value

    img = Image.new("RGB", (1160, 530), "white")
    draw = ImageDraw.Draw(img)
    def font(size):
        return ImageFont.truetype(os.environ.get("HOOX_CHART_FONT", "/System/Library/Fonts/Hiragino Sans GB.ttc"), size)

    ink, grey = "#12352C", "#546B62"
    line_colors = ["#5C746D", "#146B5A"]
    draw.text((42, 20), t("每月共享单车租借次数"), fill=ink, font=font(33))
    draw.text((42, 72), t("单位：万次"), fill=grey, font=font(20))
    for idx, color in enumerate(line_colors):
        x = 844 + 128 * idx
        draw.line([(x, 55), (x + 24, 55)], fill=color, width=6)
        draw.text((x + 31, 42), str(2011 + idx), fill=ink, font=font(19))
    first, last, bottom, top = 110, 1091, 460, 106
    for value in range(0, 25, 5):
        y = bottom - (bottom - top) * value / 24
        draw.line([(first, y), (last, y)], fill="#DEE6E0", width=2)
        draw.text((84, y), (str(value) if locale == "zh-CN" else f"{value * 10:,}k" if value else "0"), fill=grey, font=font(19), anchor="rm")
    def xcoord(month):
        return first + (last - first) * (month - 1) / 11
    for month, *_ in rows:
        draw.text((xcoord(month), 476), f"{month}月" if locale == "zh-CN" else calendar.month_abbr[month], fill=grey, font=font(19), anchor="mt")
    for index, color in enumerate(line_colors):
        coords = [(xcoord(row[0]), bottom - (bottom - top) * row[index + 1] / 240000) for row in rows]
        draw.line(coords, fill=color, width=5, joint="curve")
        for x, y in coords:
            draw.ellipse((x - 5, y - 5, x + 5, y + 5), fill=color)
    chart = io.BytesIO()
    img.save(chart, format="PNG")
    chart.seek(0)

    document = Document()
    props = document.core_properties
    props.title = t("共享单车运营复盘报告")
    props.subject = t("2011–2012 年月度租借趋势")
    props.author = t("运营团队")
    props.comments = "Capital Bikeshare data, compiled by Hadi Fanaee-T and published by UCI (https://doi.org/10.24432/C5W894). Monthly aggregates and chart are adapted under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)."
    normal = document.styles["Normal"]
    normal.font.name = "Arial"
    normal.font.size = Pt(10.5)
    normal.font.color.rgb = RGBColor.from_string("21352D")
    section = document.sections[0]
    section.top_margin = Inches(0.7)
    section.bottom_margin = Inches(0.65)
    document.add_heading(props.title, 0)
    document.add_paragraph(t("周五运营复盘会资料｜2011–2012 年租借数据"))
    document.add_heading(t("一、核心结论"), 1)
    document.add_paragraph(t("2011 年租借 124.3 万次，2012 年 205.0 万次，同比增加 80.6 万次，增长 64.9%。每新增 100 次租借，约 84 次来自注册用户。"))
    document.add_heading(t("二、月度趋势"), 1)
    document.add_paragraph(t("2012 年各月租借次数均高于上年同期，9 月达到 21.9 万次，为两年内最高。2011 年的峰值出现在 6 月，为 14.4 万次。"))
    picture = document.add_picture(chart, width=Inches(5.75))
    picture._inline.docPr.set("descr", t("每月共享单车租借次数"))
    document.add_heading(t("三、会上讨论"), 1)
    document.add_paragraph(t("按注册与非注册用户拆分活跃度和复借率，核对增长来自新增用户还是老用户的使用频次。结合 8–10 月的站点周转率安排旺季运力。"))
    document.add_heading(t("数据口径"), 2)
    document.add_paragraph(t("趋势图及年度总量来自《共享单车月度数据.csv》，同比按未四舍五入的年度总量计算。注册用户的贡献比例来自复盘会提供的用户分组汇总，月度 CSV 未按用户类型拆分。"))
    docx = io.BytesIO()
    document.save(docx)
    return docx.getvalue()

logo = Image.new("RGBA", (96, 96))
mark = ImageDraw.Draw(logo)
mark.rounded_rectangle((0, 0, 95, 95), radius=24, fill="#156079")
for x in (28, 68):
    mark.ellipse((x - 13, 46, x + 13, 72), outline="white", width=4)
mark.line([(28, 59), (40, 42), (60, 42), (47, 59), (28, 59)], fill="white", width=4, joint="curve")
mark.line([(47, 59), (39, 35), (33, 35)], fill="white", width=4)
mark.line([(68, 59), (57, 30), (66, 30)], fill="white", width=4)
logo.save(root / "bike-logo.png", format="PNG")
localized_csv = io.StringIO()
writer = csv.writer(localized_csv, lineterminator="\n")
writer.writerow([catalog[value] for value in ("月份", "2011年租车次数", "2012年租车次数")])
writer.writerows(rows)
(root / "rides-en.csv").write_text(localized_csv.getvalue(), encoding="utf-8")
for locale in ("zh-CN", "en"):
    (root / f"report-{locale}.docx").write_bytes(report(locale))
