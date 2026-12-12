from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread

import requests
from bs4 import BeautifulSoup


class FixtureHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        body = """<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
        <title>季度收支</title></head><body>
        <table><tr><th>项目</th><th>合计</th></tr><tr><td>基础设施</td><td>300</td></tr></table>
        </body></html>""".encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


with HTTPServer(("127.0.0.1", 0), FixtureHandler) as server:
    worker = Thread(target=server.serve_forever)
    worker.start()
    try:
        with requests.Session() as session:
            session.trust_env = False
            response = session.get(f"http://127.0.0.1:{server.server_port}/", timeout=3)
            response.raise_for_status()
        doc = BeautifulSoup(response.text, "html.parser")
        assert doc.title.get_text(strip=True) == "季度收支"
        rows = [[cell.get_text(strip=True) for cell in row.select("th, td")] for row in doc.select("table tr")]
        assert rows == [["项目", "合计"], ["基础设施", "300"]], rows
    finally:
        server.shutdown()
        worker.join()

print("OK: 静态网页中文标题和表格提取正确")
