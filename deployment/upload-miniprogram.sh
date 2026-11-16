#!/usr/bin/env bash
set -euo pipefail

PROJECT_PATH="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="${1:-}"
VERSION="${2:-}"
WECHAT_CLI="${WECHAT_CLI:-/Applications/wechatwebdevtools.app/Contents/MacOS/cli}"
NODE_BIN="${NODE_BIN:-node}"

if [[ -z "${VERSION}" || -n "${3:-}" ]]; then
  echo "用法: ./deployment/upload-miniprogram.sh {staging|production} <版本号>"
  exit 2
fi
if [[ ! -x "${WECHAT_CLI}" ]]; then
  echo "未找到微信开发者工具 CLI：${WECHAT_CLI}"
  exit 2
fi

if [[ "${TARGET}" != "staging" && "${TARGET}" != "production" ]]; then
  echo "上传目标只能是 staging 或 production。"
  exit 2
fi

"${NODE_BIN}" -e 'const c=require(process.argv[1]); for (const [version, area, fn] of [["develop","staging","youpuUserApiTest"],["trial","production","youpuUserApi"],["release","production","youpuUserApi"]]) { const r=c.resolveRuntimeEnvironment({getAccountInfoSync:()=>({miniProgram:{envVersion:version}})}); if(r.active!==area||r.environment.cloudEnv!=="cloud1-d5gs5yj4l283d9c6d"||r.environment.userApi!==fn) throw new Error("小程序函数路由不符合上传要求"); }' "${PROJECT_PATH}/miniprogram/config/env"

DESCRIPTION="$("${NODE_BIN}" "${PROJECT_PATH}/deployment/verify-release-note.mjs" "${VERSION}")"
"${WECHAT_CLI}" upload --project "${PROJECT_PATH}" --version "${VERSION}" --desc "${DESCRIPTION}"

echo "已上传同一运行时路由包：开发版连接 staging，体验版/正式版连接 production。"
