# CloudBase 共享测试区运行手册

## 目标与访问

同一环境 `cloud1-d5gs5yj4l283d9c6d` 同时承载测试和生产。仓库源码的开发版及未知版本、受控 staging 包调用 `youpuUserApiTest`。仓库源码的体验版与正式版、production 送审包调用 `youpuUserApi`。共享测试区日常验收使用开发版，测试函数失败时仍只访问测试函数。送审包制作见[正式发布运行手册](../docs/正式发布运行手册.md#三人工小程序上传审核与发布)。

共享测试区资源为 `youpuUserApiTest`、`youpuOpsApiTest`、`youpuJobsTest`、`test_` 集合、`youpu-test/` 文件以及 `/youpu-test/` 后台。同环境共享配额、身份服务和管理权限。测试账号需匹配微信 AppID 和 OpenID 哈希名单。后台使用专用 CloudBase Auth UID 登录，运营角色记录保存在 `test_operators`。在开发者工具导入仓库根目录即可编译。

## 首次初始化

1. 先通过本地检查和两套后台构建，保存切换前可用的开发版构建及测试环境配置。确认 CloudBase 函数默认拒绝，存储为 `PRIVATE` 或具备禁止客户端直读的 `CUSTOM` 基线。首轮只初始化空测试集合和虚构验收资料。
2. 在受控本机环境设置 `SHARED_STAGING_OPERATOR_UID`（独立测试运营账号），以及 `SHARED_STAGING_BOOTSTRAP_SECRET` 和 `SHARED_STAGING_JOB_SECRET`（各自生成 32 随机字节，以小写十六进制表示）。用 `SHARED_STAGING_OPENID_HASHES` 提供测试账号名单，格式为逗号分隔的 OpenID SHA-256 小写十六进制。名单为空时可初始化基础资源，测试用户入口拒绝所有登录。取得名单后按白名单入口定向更新 `youpuUserApiTest`。账号、密钥和明文 OpenID 不进入提交、命令输出或交接记录。
3. 取得当前请求明确的 `production` 授权后运行以下命令。入口执行原生产预检，包括微信预览。启动部署前报告目标，运行期间避免并行改动共享安全规则。

```bash
DEPLOYMENT_TARGET=production ALLOW_PRODUCTION=1 ALLOW_PRODUCTION_CHANGE=1   TARGET_ENV_ID=cloud1-d5gs5yj4l283d9c6d node deployment/deploy-shared-staging.mjs initialize
```

入口按测试函数、集合创建、集合权限、索引、测试配置与初始运营角色、增量共享规则、生产函数回读和测试后台的顺序执行。测试任务复用锁定的 Linux x64 包，每分钟从测试集合领取一个待办任务，03:30 执行定时维护。生产任务继续走原有异步派发。测试函数不配置专用 SCF 调用角色。验收时验证微信 OpenAPI 权限、测试定时器及生产支付和审核回调绑定。测试用户函数只需 `security.msgSecCheck` 和 `wxacode.getUnlimited`，测试任务无需微信消息权限。

## 日常部署与验收

```bash
export DEPLOYMENT_TARGET=shared-staging TARGET_ENV_ID=cloud1-d5gs5yj4l283d9c6d
node deployment/deploy-shared-staging.mjs plan
node deployment/deploy-shared-staging.mjs function youpuUserApiTest
node deployment/deploy-shared-staging.mjs indexes
node deployment/deploy-shared-staging.mjs hosting
node deployment/deploy-shared-staging.mjs verify
```

按改动选择部署项。 `plan` 只列出本地白名单。 `verify` 回读测试函数配置、集合权限、索引及共享规则。新增集合或调整环境级规则需按首次初始化的授权门槛办理。可通过 `TCB_BIN` 指定已登录的 CloudBase CLI。

微信云调用返回 `-604101` 时，使用 `node deployment/deploy-shared-staging.mjs wechat-openapi` 为 `youpuUserApiTest` 应用包内权限。可通过 `WECHAT_IDE_BIN` 指定已登录的开发者工具。开发者工具要求在本机确认这次测试函数部署。完成后回读函数配置，并从开发版验证文本审核与小程序码。

首个测试账号也可由同 AppID 的开发者工具会话登记。部署时仅在名单为空时设置 `SHARED_STAGING_ENROLLMENT_TOKEN_HASH` 和 `SHARED_STAGING_ENROLLMENT_EXPIRES_AT`，分别为临时随机令牌的 SHA-256 哈希和最长 30 分钟的毫秒时间戳。开发者工具以令牌调用测试用户函数的 `auth.testEnrollment`，函数仅返回当前可信身份的 OpenID 哈希。将返回值写入本机名单，移除限时配置后定向更新测试用户函数，再验证登录。

开发版使用虚构账号验证登录、创建和编辑家谱、私有图片上传与后台人工审核、复制及 PDF/备份任务、模拟支付与退款、测试账号重置。检查同一微信账号、家谱 ID 或资产 ID 在两个区不会串用缓存。确认未获准账号不能调用测试用户 API，非测试运营账号不能登录测试后台，客户端不能直调测试任务，测试函数不能读取生产集合或签名生产文件。生产入口只执行获授权的配置核验和兼容冒烟。详情见[发布验收清单](../docs/发布验收清单.md)。

### 安卓冷启动

在安卓微信开发版使用已登记账号连接 Wi‑Fi，完全退出有谱后重新打开，确认按账号状态进入家谱或示例。账号未登记时，开屏提示切换至已登记账号；遇到网络或测试服务异常，恢复后点一次「重新进入」。页面跳转失败时，同一按钮重试原页面并保留分享参数。

## 家谱会员

共享测试区默认启用个人会员开通，使用测试账号和 mock 支付验证旧单、个人订单、兑换、退款、权限及任务回读。详见[家谱会员验收手册](../docs/家庭会员staging验收手册.md#当前验收入口)。

## 停用与回退

新测试区验收后，停止使用旧环境 `youpu-staging-d5gotkqu50aa9bd5e` 的日常部署和测试入口，保留旧资源与数据供回退。旧独立环境和原脚本仅配合切换前版本用于回退。共享测试区故障时可定向恢复上一份测试函数或后台产物。需恢复旧开发版路由时，使用切换前构建或检出，并按原独立 staging 护栏复验。

### 单人管理与只读访问

共享测试区使用虚构家谱验证管理员与查看者权限、已有卡片和导出小程序码的只读加入、列表重开、退出、历史审批及并发修改。窗口默认和大字号下核对查看方式及导出，开谱、切谱或点开人物不得自动创建转发邀请。旧独立环境的角色迁移证据留在[原交接](../docs/releases/家谱单人管理与只读转发-交接-2026-11-09.md)。新测试区从空集合初始化。

开发版「家庭 → 家谱操作」验证归档、恢复和注销引导，并检查已有卡片与扫码入口。测试运营账号通过 `/youpu-test/` 更新指南草稿、确认当前已发布快照、发布并回读，使用原 slug `invite-family` 和 `protect-family-privacy`。

### 家谱导入

新集合 `test_family_import_drafts` 首次建立沿用本手册的生产授权门槛。核对集合和索引后，设置 `SHARED_STAGING_FAMILY_IMPORT_SCHEMA_READY=1`，在受控配置提供 `SHARED_STAGING_FAMILY_IMPORT_OCR_REGION` 并核验下述隔离版本，再按测试白名单部署用户与任务函数。已有测试集合先用日常 `indexes` 入口核对并补齐 `owner_family_status_id`，保留旧索引，再定向更新测试用户函数。开发版「创建家谱 → 导入家谱」和「家庭 → 家谱管理 → 导入家谱」为验收入口。未命名草稿首次分批入谱后从目标家谱续做，核对列表、角色、保存结果与原件去留。样张仅使用虚构资料，检查服务端回读和清理。详情见[家谱导入说明](../docs/家谱导入说明.md)。

已有集合、开关和清理任务均已核验时，单独修复用户函数走上文 `function youpuUserApiTest`。先核对测试名单和 OCR 地域，再回读运行配置。逐页核对 `familyImport.parse` 返回的文件状态、诊断码和人物关系。仅返回片段或文件失败均不计识别通过。使用标准图和实拍分别记录耗时、定位、误识及漏识。验证同人补空、草稿重开、原件移除、保留已提交记录与后台清理。权限异常先核实执行角色对 `RecognizeTableOCR` 和 `GeneralAccurateOCR` 的授权，不能通过测试部署调整共享权限。

共享测试区的 `youpuUserApiTest` 分两个版本运行。日常定向部署仅更新 `$LATEST`，保留原执行角色 `TCB_QcsRole` 处理草稿与存储。识别请求固定转交同一函数的版本 `1`，角色 `YoupuUserApiTestOcrRole` 仅绑定 `YoupuUserApiTestOcrOnly` 的上述两项操作。不要给共享角色追加 OCR 权限，也不要把默认版本替换成仅有 OCR 权限的角色。部署后分别回读两版本的状态和角色。更换角色或调整隔离版本须经过生产授权与预检。

默认版本先校验测试账号和草稿权限。[测试识别适配器](./shared-staging/ocr.cjs)按环境、函数、版本及方向派生密钥，用 AES-256-GCM 加密请求与返回，校验随机请求标识。隔离版本检查测试名单摘要、15 秒时限、版式与 650 KiB 上限。编号版本保留创建时配置，轮换派发密钥或变更名单时需复核两端一致性。调用失败时不得切换至生产函数。若出现 `FailedOperation.UnOpenError`，先由账号管理员核对[文字识别服务](https://console.cloud.tencent.com/ocr)的开通状态和额度，避免重复扩权。
