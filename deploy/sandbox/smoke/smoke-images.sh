#!/usr/bin/env bash
set -euo pipefail

TAG="${1:?请传入镜像标签}"
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
SMOKE_DIR="${REPO_DIR}/deploy/sandbox/smoke"
SKILLS_DIR="${REPO_DIR}/runtime-ts/managed-skills"

docker run --rm --network none --user 1000:1000 \
  -v "${SMOKE_DIR}:/mnt/smoke:ro" \
  -v "${SKILLS_DIR}:/mnt/managed-skills:ro" \
  -e MANAGED_SKILLS_DIR=/mnt/managed-skills \
  "hoox-office-base:${TAG}" bash /mnt/smoke/run-traced-smoke.sh office

docker run --rm --network none --user 1000:1000 \
  -v "${SMOKE_DIR}:/mnt/smoke:ro" \
  "hoox-office-base:${TAG}" python3 /mnt/smoke/test-install-trace.py

docker run --rm --network none --user 0:0 \
  -v "${SKILLS_DIR}/csv-to-pdf/scripts/csv_to_pdf.py:/tmp/csv_to_pdf.py:ro" \
  "hoox-office-base:${TAG}" bash -euo pipefail -c '
    test -z "$(ls -A /workspace)"
    mkdir -p /resources/resource_smoke/version_smoke
    python3 -c "import base64; from pathlib import Path; name=base64.b64decode(\"JCh0b3VjaCBwd25lZClgdG91Y2ggcHduZWQyYC5jc3Y=\").decode(); (Path(\"/resources/resource_smoke/version_smoke\") / name).write_text(\"名称,内容\n公式前缀,=1+1\n\", encoding=\"utf-8\")"
    cd /tmp
    python3 /tmp/csv_to_pdf.py --resource-id resource_smoke --version-id version_smoke
    test ! -e /tmp/pwned
    test ! -e /tmp/pwned2
    test -s /workspace/output/csv-to-pdf-1c16388190c5ac9c33552bef.pdf
    pdftotext /workspace/output/csv-to-pdf-1c16388190c5ac9c33552bef.pdf - | grep -F "=1+1"
  '

docker run --rm --network none --user 1000:1000 --memory=2g \
  -v "${SMOKE_DIR}:/mnt/smoke:ro" \
  "hoox-office-browser:${TAG}" bash /mnt/smoke/run-traced-smoke.sh browser
