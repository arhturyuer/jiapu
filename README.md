# 有谱

基于微信云开发的家庭协作家谱小程序，包含原生小程序、云函数和 Vue 3/TypeScript 运营后台。

## 开发入口

- [文档索引与处理清单](docs/文档索引.md)：每份文档的用途、有效状态、核验依据和替代入口。
- [当前能力与边界](docs/当前能力与边界.md)：已实现功能及需要核验的事项。
- [开发规范](docs/开发规范.md)：目录职责、接口、兼容性、测试和文档同步要求。
- [设计风格规范](docs/有谱设计风格规范.md)：当前视觉约定及设计目标。
- [环境与 AI 操作规则](AGENTS.md)：后续任务必须遵守的环境和发布职责边界。

## 目录

| 目录 | 职责 |
|---|---|
| `miniprogram/` | 微信小程序；统一通过用户 API 访问业务数据 |
| `cloudfunctions/youpuUserApi/` | 用户 API、家谱权限、事务、内容安全和会员业务 |
| `cloudfunctions/youpuOpsApi/` | 运营 API、白名单、分权和审计 |
| `cloudfunctions/youpuJobs/` | 初始化、维护、导出和审核回调 |
| `cloudfunctions/youpuPaymentNotify/` | 支付通知代码；production 部署目标使用 V2 名称 |
| `cloudfunctions/familyFunctions/` | 遗留代码；调用状态待核验，不作为默认回滚方案 |
| `admin/` | 运营后台 |
| `deployment/` | 环境护栏、部署清单、云端预检 |
| `scripts/`、`tests/` | 本地检查、生成工具和回归测试 |
| `docs/` | 现行规范、验收说明和明确标记的历史资料 |

## 微信开发者工具启动

在微信开发者工具导入仓库根目录并编译。新版无需生成 `env.local.js`，开发版使用共享测试区并要求测试账号名单授权。首次部署和验收见[共享测试区手册](deployment/staging-runbook.md)。

## 本地验证

需要 Node.js 20.19+、pnpm；首次安装后台依赖：

```bash
pnpm --dir admin install --frozen-lockfile
bash scripts/check.sh
```

检查无需云端凭据、微信登录或 `env.local.js`，不会自动安装依赖或访问云端。后台构建必须显式指定环境：

```bash
VITE_CLOUDBASE_ENV=cloud1-d5gs5yj4l283d9c6d VITE_OPS_FUNCTION=youpuOpsApiTest bash scripts/check.sh --build-admin
```

可使用 `NODE_BIN`、`PNPM_BIN` 指定工具路径。直接运行测试也支持无本机环境配置：`node --test tests/*.test.js`。文档检查单独入口：`node scripts/check-docs.mjs`。

## 部署与人工发布

AI 负责服务端部署及验证。完整流程和授权要求见[正式发布运行手册](docs/正式发布运行手册.md)，每次交接使用[版本模板](docs/releases/TEMPLATE.md)。

测试和生产使用 `cloud1-d5gs5yj4l283d9c6d`。仓库源码的开发版和受控 staging 包调用测试用户函数。仓库源码的体验版与正式版、production 送审包调用生产用户函数。首次初始化需要当前请求明确授权 production，并通过原有生产预检。日常测试仅使用[共享测试区手册](deployment/staging-runbook.md)的资源白名单入口。生产密钥和真实资料不用于测试。

详细部署契约见[开发部署说明](docs/有谱开发部署说明.md)，验收按[发布验收清单](docs/发布验收清单.md)选择适用项目。本地检查成功不代表已部署或已发布。

交付状态仅维护服务端的部署、验证、回滚与运维待办；小程序发布生命周期不再登记或追问。开发改动、测试及接口兼容证据仍按现行规范维护。
