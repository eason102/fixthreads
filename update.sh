#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
echo "=== 檢查本機變更 ==="
git status --short
if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "錯誤：有已追蹤檔案的本機變更，請先檢查。"
  exit 1
fi
echo "=== 檢查上游更新 ==="
git fetch
LOCAL=$(git rev-parse HEAD)
REMOTE=$(git rev-parse '@{u}')
if [ "$LOCAL" = "$REMOTE" ]; then
  echo "已是最新版本，不需要重建或重啟。"
  exit 0
fi
if ! git merge-base --is-ancestor HEAD '@{u}'; then
  echo "錯誤：本地分支與上游分支無法直接快轉，請手動檢查。"
  exit 1
fi
echo "=== 拉取更新 ==="
git pull --ff-only
echo "=== 重新建置並啟動 FixThreads ==="
docker compose up -d --build
echo "=== 容器狀態 ==="
docker compose ps
echo "=== 最近日誌 ==="
docker compose logs --tail=30 fixthreads
echo "=== 更新完成 ==="
