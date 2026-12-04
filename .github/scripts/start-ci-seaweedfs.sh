#!/usr/bin/env bash
set -e

# 两个 CI 作业需要相同的真实 S3 签名、条件写入和预签名语义；凭据只用于隔离测试。
mkdir -p "$RUNNER_TEMP/seaweedfs"
cat > "$RUNNER_TEMP/seaweedfs/s3.json" <<'JSON'
{"identities":[{"name":"ci","credentials":[{"accessKey":"ci-s3-placeholder","secretKey":"ci-s3-placeholder-secret"}],"actions":["Admin","Read","List","Tagging","Write"]}]}
JSON
docker run -d --name ci-s3 -p 19000:8333 -v "$RUNNER_TEMP/seaweedfs:/etc/seaweedfs-ci:ro" \
  chrislusf/seaweedfs:4.53@sha256:ccad23e18639c8b98cee17e7100b95830a06077b56d8e5b006d6dcf8ec5e94a0 \
  server -dir=/data -s3 -s3.port=8333 -s3.config=/etc/seaweedfs-ci/s3.json
for attempt in $(seq 1 60); do
  code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:19000/ || true)
  [ "$code" != "000" ] && break
  sleep 2
done
for attempt in $(seq 1 30); do
  docker exec ci-s3 sh -c 'echo "s3.bucket.create -name agent-runtime-ci" | weed shell -master=localhost:9333' && break
  sleep 2
done
test "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:19000/agent-runtime-ci)" = "403"
