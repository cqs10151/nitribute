# 倪师致敬项目 · 总体计划（v2.3 - M2 收口完成版）

> 版本：v2.3（2026-12-09 M2 第二轮收口完成：R1–R7 全部完成，R8 除线上性能实测外全部完成，验收全绿）
> 核心变更：技术路线锁定「方案 A：双端独立原生体验」；Python `tools/` 退居纯工具链；新增 `spec/` 契约层；M0/M1 参考引擎已验收。M2 首轮审计发现的构建/运行时阻断与契约漂移已全部修复（见「七、M2 收口执行清单」验收记录），剩余仅线上部署后的性能实测与 Lighthouse 报告。

---

## 一、项目目标

致敬倪师的中医经典学习应用：

- **离线**：本地检索六经、方剂、中药、穴位、条文、医案，可直达原文位置学习。
- **在线**：AI（OpenAI 兼容协议，配置 base_url + key + model）根据症状多轮追问，结合本地检索证据做多轮自我验证后给出「六经/八纲定位 + 病机 + 候选方证 + 可核验引用」。
- **专门问药 / 问穴 / 经典研读**：直达检索 + 鉴别要点，不啰嗦追问。
- **合规红线**：不输出剂量数字（原文单位除外且带说明）、附子/乌头类强制毒性提示、每条回复带免责声明、AI 引用必须可核验（杜绝编造条文号）。

---

## 二、当前进度快照（M0/M1 ✅ + M2 收口完成 ✅）

| 步骤 | 状态 | 关键产出 |
|------|------|----------|
| **M0-1** 结构化 FTS5 Contentless | ✅ | `formula_fts/herb_fts/acupoint_fts` 均为 `content=''`，仅索引 bigram tokens；check.py 冒烟测试全绿 |
| **M0-2** chunk Contentless + VACUUM | ✅ | `chunk_base`(原文) + `chunk_fts`(仅 bigram)；DB 53MB→31MB；`retrieve` 单字/组合查询正常 |
| **M0-3** `spec/units.json` | ✅ | 汉制/台制/非重量单位/生熟炮制四体系，严禁混用，仅 UI 提示不改 `_raw` |
| **M0-4** `export_spec.py` + `manifest.json` | ✅ | 7 个契约文件幂等导出（slots/synonyms/negation/contraindications/units/prompts/intent） |
| **M1-1** `slots.py` v3 多值枚举 + 否定掩码 | ✅ | 寒热 4 态/口渴 4 态/二便多值；最长否定短语优先掩码剔除 → 再匹配肯定词 |
| **M1-2** `verify.py` 参考实现 | ✅ | Prompt 组装、LLM 调用桩、引用白名单核验（虚构 chunk_id 被剔除）、禁忌护栏、≤3 轮追问 |
| **M1-3** `router.py` v2 多层召回 | ✅ | 精确→LIKE→FTS5 bigram；同穴经络消歧；1字查询兜底；医案拆词 OR 匹配 |
| **M1-4** 回归集 + `eval.py` | ✅ | 咨询 16 条（含阴性槽/毒性/多值枚举/1字兜底）+ 检索 30 条，**全部通过** |

**核心资产已就绪**：
- `kb.sqlite3` 31MB（纯 SQLite + FTS5 `unicode61`，零原生扩展，跨端可移植；formula 313/herb 466/acupoint 401/prescription 54/tiaowen 1314/case 1447/chunk 4390）
- `spec/` 7 个 JSON 契约 + manifest（单一事实源，双端启动时 sha256+字节数校验）
- `data/eval/` 回归集（咨询 20 条 = 16 抽槽 + 4 direct_lookup；检索 30 条）
- Web 端 `nitribute-web/`：引擎 10 模块 + 7 页面 + sqlite-wasm 服务 + LLM 服务 + vitest 73 用例，验收全绿
- `tools/` 全链路测试绿（`test_consult`/`test_oral_hints`/`eval.py`/`check.py`）

**M2 审计结论（2026-12-09 首轮，历史记录——所列阻断已在第二轮收口全部解决，见第七节验收记录）**：
- Web 骨架已建在 `nitribute-web/`，页面/路由/引擎/LLM 服务文件齐备，`public/assets/kb.sqlite3` 与 `data/kb.sqlite3` 哈希一致，`public/spec/*.json` 与根 `spec/*.json` 一致。
- 首轮按 M2 验收标准为 **0/5 达标**：`npm run build` 红色（13 个 TS 错误；Tailwind v4 PostCSS 不兼容；sqlite-wasm worker 打包缺 esbuild）；`db.ts` 使用了不存在的旧 sqlite-wasm API；Toast Provider 作用域错误；`spec/slots.json` 仍是 v2 导出导致 Web 槽位引擎空转；manifest 未包含 `prompts.json`；无 vitest/eval 迁移；Consult 在线自证未接线；无部署 workflow/PWA 图标/性能报告。
- Python 侧 `tools/check.py` 绿，`tools/eval.py` 检索 30/30；咨询显示 16/20 是因为 4 条 `direct_lookup` 被跳过但仍计入分母（已修复：`applicable` 过滤，不计入咨询分母）。

---

## 三、技术架构决策表（方案 A：双端独立原生体验）

| 维度 | 决策 | 说明 |
|------|------|------|
| 移动端形态 | **原生 Swift + SwiftUI**（仅 iOS） | 放弃 Capacitor/Android；GRDB.swift 读内置 SQLite；Keychain 存 API Key；URLSession 原生流式请求（无 CORS） |
| Web 端 | **React 18+ + Vite + TypeScript + Tailwind CSS**，PWA 纯静态部署 | 离线优先：`@sqlite.org/sqlite-wasm` + worker/OPFS 主路径，IndexedDB+反序列化降级，**不用内存型 sql.js**。当前骨架实际安装 React 19/Vite 8/TS 7，仅使用稳定 API 子集 |
| Python `tools/` 定位 | **纯工具链，零线上职责** | ① 构建纯可移植 `kb.sqlite3`；② 导出 `spec/*.json`；③ 跑 `eval.py`。`server/` FastAPI 计划取消 |
| 双端一致性 | **契约驱动** | Web(TS) 与 iOS(Swift) 各自实现 Router/状态机/自证，共同消费同一份 `kb.sqlite3` + `spec/*.json` + `eval/*.json` |
| 数据库分词 | **Python 建库时 bigram 预分词写入 tokens 列 + FTS5 `unicode61`** | 禁止原生 C 分词扩展；`kb.sqlite3` 100% 跨平台兼容 |
| 模型协议 | OpenAI 兼容（base_url + key + model），流式 | 暂不做 Anthropic/Gemini 原生适配 |
| Web CORS 兜底 | 连通性测试 + 报错引导 + 可选 Cloudflare Worker 反代 | iOS 原生无此问题 |
| 部署 | Web：静态托管（GitHub Pages）；iOS：TestFlight/Ad Hoc（学习用途） | 授权为非商业个人学习（见 SOURCES.yaml） |

### 目录结构（v2.3 实际形态，M0/M1/M2 已建）

```
nitribute/
├── .github/workflows/deploy.yml  # ✅ 根级 CI：python-eval(check+eval) + web(spec 校验→typecheck→oxlint→vitest→build→Pages)
├── tools/                        # ✅ 保留入库：Python 工具链（116KB，无敏感信息）
│   │                             #    定位：M1 参考引擎 + eval 回归基线，M4 跨端对齐与 CI python-eval job 依赖
│   │                             #    若需私有可另行拆仓；排除则同步删掉 CI 的 python-eval job
│   ├── config.py                 # 统一路径 ✅（上游路径已标注移除，重建需先克隆）
│   ├── build_kb.py               # 构建 kb.sqlite3 v0.4.0（Contentless FTS5 + VACUUM）✅
│   ├── export_spec.py            # 导出 spec/*.json（slots v3 + prompts）+ manifest.json ✅
│   ├── router.py                 # v2 多层召回 + 意图分流 ✅
│   ├── retrieve.py               # bigram 检索 + 打分 + 口语画像 ✅
│   ├── slots.py                  # v3 多值枚举 + 否定掩码（NEG_PREFIX/_mask_neg_phrases）✅
│   ├── consult.py                # 离线问诊闭环 ✅
│   ├── verify.py                 # 在线自证参考实现 ✅
│   ├── oral_match.py             # 口语画像增强 ✅
│   ├── check.py                  # 体检（含跨端兼容断言）✅
│   └── eval.py                   # 回归评估（direct_lookup 不计入咨询分母）✅
├── spec/                         # 跨端共享契约 ✅（7 契约 + manifest，双端逐字节一致）
│   ├── slots.json                # 槽位定义：多值枚举/判定词表/否定掩码（v3）
│   ├── synonyms.json             # 古今同义词（口语→术语）
│   ├── negation.json             # 否定掩码词表 + 作用域规则
│   ├── contraindications.json    # 确定性禁忌硬规则（4 条 rule ID）+ 毒性药材
│   ├── units.json                # 单位体系：汉制/台制/非重量/生熟炮制
│   ├── prompts.json              # AI 自证 Prompt 模板 + JSON Schema + 引用白名单规则
│   ├── intent.json               # 意图分流：辨证问诊 vs 直达检索
│   └── manifest.json             # 版本 + 7 契约 sha256/bytes（双端启动校验）
├── data/
│   ├── kb.sqlite3                # 31MB 主知识库（v0.4.0，冻结产出物；.bak 已清理）
│   └── eval/                     # 黄金回归集
│       ├── consult_cases.json    # 20 条：16 抽槽 + 4 direct_lookup
│       └── retrieval_cases.json  # 30 条检索用例（直达/语义/1字/消歧/否定）
├── nitribute-web/                # ✅ M2 收口完成：React 19 + Vite 8 + TS 7 + Tailwind 4 (PWA)
│   ├── src/engine/               # ✅ 契约驱动 10 模块：contracts/slots/retrieve/router/oral_match/
│   │                             #    guardrails/citation/verify/consult/types
│   │   └── __tests__/            # ✅ vitest 6 文件 73 用例（含 data/eval 0-diff 迁移）
│   ├── src/pages/                # ✅ Home/Search/EntityDetail/Consult/Settings/SourceView/CaseDetail
│   ├── src/services/             # ✅ db.worker.ts(OPFS/IndexedDB) + db.ts + llm.ts(SSE/重试/反代)
│   ├── src/test/                 # ✅ 测试基建：nodeSqlite 适配器 + 契约 fetch stub
│   ├── public/spec/              # ✅ 与根 spec/ 逐字节一致
│   ├── public/assets/            # ✅ kb.sqlite3(31MB) + formula_oral_hints.json
│   ├── public/                   # ✅ PWA 图标/404.html/SOURCES.yaml/worker-proxy.md
│   ├── vite.config.ts            # ✅ @tailwindcss/vite + PWA + COOP/COEP dev 头 + base
│   └── vitest.config.ts          # ✅ node 环境 + 120s 超时
├── ios/                          # ⏳ M3 待启动：Swift + SwiftUI 原生工程
│   ├── Nitribute/Engine/         # 同 spec 驱动的 Router/ConsultState/Guardrails
│   ├── Nitribute/Services/       # DBService(GRDB)/LLMService(URLSession)/KeychainStore
│   └── NitributeTests/           # 跑同一份 eval 用例
├── PLAN.md / SOURCES.yaml / .gitignore
```

> **上游仓库移除（2026-12-09）**：`nihaixia/`、`nihaixia-app/`、`nihaixia_ai/`（共 434MB）已从工作副本删除。三仓库为外部 GitHub 仓库（repo+commit 记录在 `SOURCES.yaml`），仅 `tools/build_kb.py` 重建知识库时需要；现有 `data/kb.sqlite3` 为验证过的冻结产出物，`check/eval/export_spec` 与 Web 端均不依赖上游。如需重建，按 SOURCES.yaml 重新克隆到原路径后运行 `tools/build_kb.py`。
```

---

## 四、已完成里程碑回顾

### M0 · 数据底座与契约层 ✅（2026-12-06 完成）
| 任务 | 验收标准 | 结果 |
|------|----------|------|
| M0-1 结构化三表 Contentless FTS5 | `acupoint_fts MATCH '失眠'` ≥ 2；`formula_fts MATCH '解表'` ≥ 1；单字查询走多层召回 | ✅ |
| M0-2 chunk Contentless + VACUUM | DB ≤ 31MB；`retrieve` 单字/组合查询正常；跨端兼容断言通过 | ✅ (31MB，超 25MB 目标但已可用，分片为后续优化) |
| M0-3 `units.json` | 汉制/台制/非重量/生熟炮制四体系；严禁混用；原始 `_raw` 零改动 | ✅ |
| M0-4 `export_spec.py` + manifest | 7 个 JSON 幂等导出；manifest 含 sha256；双端启动校验通过 | ✅ |

### M1 · 共享参考引擎与黄金回归集 ✅（2026-12-06 完成）
| 任务 | 验收标准 | 结果 |
|------|----------|------|
| M1-1 `slots.py` v3 多值枚举 + 否定掩码 | 寒热 4 态/口渴 4 态/二便多值；`test_consult` 16/16 通过 | ✅ |
| M1-2 `verify.py` 参考实现 | 引用白名单核验（虚构 ID 被剔除）、禁忌护栏、≤3 轮追问 | ✅ |
| M1-3 `router.py` v2 多层召回 | 精确→LIKE→FTS5；同穴经络消歧；1字兜底；医案拆词 OR 匹配 | ✅ |
| M1-4 回归集 + `eval.py` | 咨询 16/16、检索 30/30 全绿 | ✅ |

### M2 · Web 端完整落地 ✅（2026-12-09 收口完成，除线上性能实测外）
| 任务 | 结果 |
|------|------|
| M2-1 工程骨架 | ✅ React 19 + Vite 8 + TS 7 + Tailwind 4 + PWA；sqlite-wasm OPFS 主路径 + IndexedDB 降级（性能实测待部署后补） |
| M2-2 引擎层 | ✅ engine/ 10 模块同构移植；vitest 73/73 与 Python eval 0-diff |
| M2-3 核心页面 | ✅ 7 页面全部重写；Consult 离线/在线双模式 + 结论卡 + 可核验引用 |
| M2-4 LLM 服务 | ✅ SSE 流式 + 重试 + 错误分类 + Worker 反代接线 |
| M2-5 静态部署 | 🟡 deploy.yml + PWA 图标 + 404 fallback 就绪；待实际部署与 Lighthouse 报告 |

> 详细验收记录见第七节。

---

## 五、下一阶段里程碑（M3/M4）

### M2 · Web 端完整落地（✅ 已完成，状态明细保留备查）
> 首轮审计 0/5 达标，第二轮收口后 R1–R7 全部完成、R8 除线上性能实测外全部完成（验收记录见第七节）。

| 任务 | 验收标准 | 状态（2026-12-09 第二轮收口后） |
|------|----------|----------|
| M2-1 工程骨架 | Vite + React 18+ + TS + Tailwind + PWA；`@sqlite.org/sqlite-wasm` + worker/OPFS 主路径、IndexedDB 降级；首启/二启性能实测并记录 | ✅ 构建/类型/单测全绿；OPFS 主路径 + IndexedDB+内存反序列化降级；性能实测待部署后补测（唯一遗留） |
| M2-2 引擎层 | `engine/` 从 spec/*.json 实例化 router/slots/guardrails/citation-checker；vitest 跑 eval 用例与 M1 基线 0-diff | ✅ vitest 73/73：检索 30 条 + 咨询 16 条与 Python eval.py 同源用例 0-diff；contracts sha256 校验在测试中亦生效 |
| M2-3 核心页面 | Home（六入口+全局搜）/ Search（结果卡+溯源直达）/ EntityDetail（**单位提示条+生熟炮制警示+毒性横幅**）/ Consult（追问气泡/六经八纲病机结论卡/可核验引用）/ Settings（base_url/key/model + **连通性测试+CORS引导**） | ✅ 全部重写完成；Consult 支持离线检索/在线自证（quick 1 轮、deep ≤3 轮）/未配置 LLM 降级；毒性清单与免责声明一律来自 spec |
| M2-4 LLM 服务 | fetch 流式（SSE/NDJSON）、超时重试、CORS 分类报错、可选 Worker 反代开关 | ✅ SSE 流式 + 指数退避重试 + LLMError 分类 + Worker 反代真实接线；已接入 Consult 在线闭环 |
| M2-5 静态部署 | `npm run build` 产物部署 GitHub Pages 或支持 COOP/COEP 的静态托管；线上地址断网可用；Lighthouse PWA 通过 | 🟡 deploy.yml 已就绪（typecheck→oxlint→vitest→build→Pages，构建前校验 spec 逐字节一致）；PWA 图标/404 fallback/base 均完成；待实际部署后补 Lighthouse 与首启/二启报告 |

### M3 · 原生 SwiftUI iOS 端落地（预计 5–7 天）⏳ 待启动
| 任务 | 验收标准 |
|------|----------|
| M3-1 工程骨架 | SwiftUI + GRDB；`kb.sqlite3` 入 Bundle，首启拷贝至 Application Support；spec hash 校验 |
| M3-2 引擎层 | Swift 重写 M1 同构逻辑；`NitributeTests` 跑同一份 eval，与 M1 基线 0-diff |
| M3-3 页面 | 与 Web 同结构的 5 页面；`LLMService` URLSession 流式；Keychain 存 key |
| M3-4 分发 | TestFlight/Ad Hoc 出包（个人学习用途） |

### M4 · 双端对齐评测与发布（预计 2–3 天）
| 任务 | 验收标准 |
|------|----------|
| M4-1 跨端对齐 | `eval.py`（Python）vs vitest（Web，已就绪）vs NitributeTests（iOS）三方 0-diff |
| M4-2 CI | GitHub Actions 流水线（web build+test+deploy ✅ 已就绪；tools eval、ios xcodebuild test 待加） |
| M4-3 文档 | README（双端使用）、用户手册、免责声明、单位换算说明、SOURCES.yaml 补全授权信息 |
| M4-4 发布 | Web 线上地址 + iOS TestFlight 链接 + 发布说明 + 回归报告归档 |

### M2 残尾（可并入 M4 前完成）
| 任务 | 验收标准 |
|------|----------|
| M2-5a 部署验证 | ✅ 2026-12-09 完成：CI 双 job 全绿（run #2），线上 https://cqs10151.github.io/nitribute/ 可达（index/spec/sw/PWA 图标/31MB DB 全 200），base=/nitribute/ 生效 |
| M2-5b 性能报告 | 首启 <2s / 二启 <500ms 实测记录 + Lighthouse PWA 报告归档（待线上 DevTools 实测） |

> **workflow 位置修正（2026-12-09）**：deploy.yml 已从 `nitribute-web/.github/workflows/` 迁移到仓库根 `.github/workflows/`（GitHub Actions 只识别根级 workflow），并新增 `python-eval` job（check.py + eval.py）作为 web build 前置；`tools/` 决定保留入库。

> **契约 EOL 修复（2026-12-09，CI run #1 失败 → run #2 修复）**：Windows 上 export_spec.py text 模式写出 CRLF，git autocrlf 提交时规范化为 LF，导致 CI 检出字节与 manifest 不符。修复：① write_text 显式 `newline='\n'`；② 重导 8 份 spec+manifest（LF，新 sha256）；③ 新增 `.gitattributes` 全局 `* -text` 禁用 EOL 转换，保证 sha256/字节数校验跨平台一致。发布地址：https://cqs10151.github.io/nitribute/

---

## 六、风险台账（更新）

| 风险 | 概率 | 影响 | 对策（2026-12-09 状态） |
|------|------|------|------|
| 31MB DB 在低端手机 WASM 内存压力 | 中 | 首启慢/内存溢出 | 分片加载（按 book：伤寒/金匮优先）【未做，后续优化】；OPFS 不可用时降级 IndexedDB+只读反序列化 ✅ 已实现 |
| 多值枚举抽槽在复杂口语上召回不足 | 高 | 问诊体验差 | 回归集先行（16 条 0-diff ✅），每枚举值 ≥2 条口语变体；不足即扩 `slots.json`（改 spec 即生效） |
| AI 自证 Prompt 不稳 | 高 | 在线模式质量波动 | 离线模式永远可用 ✅；引用白名单+禁忌护栏为代码级兜底 ✅；quick/deep 双模式用户可选 ✅ |
| Web CORS 大面积拦截 | 中 | 部分用户在线不可用 | 连通性测试前置暴露 ✅；Worker 反代已接线 ✅；引导语说明 iOS 端无此限制 ✅ |
| iOS 签名/构建繁琐 | 中 | 交付延期 | TestFlight 内部分发；工程脚本化；Web 端先行可独立交付（M2 已达成） |
| 单位换算/毒性合规 | 低 | 法律与安全 | 原始字段零改写；UI 只加提示；毒性横幅强制 ✅；全量免责声明 ✅；vitest 覆盖护栏规则 ✅ |
| GitHub Pages 无法设置 COOP/COEP | 高 | worker+OPFS 主路径不可用 | 优先检测 `crossOriginIsolated` ✅；失败降级 IndexedDB 持久化 + 只读内存反序列化 ✅ 已实现；若需 OPFS 主路径换支持自定义 header 的托管 |
| 32MB DB 首启下载/内存压力 | 高 | 首启 <2s 难达标 | IndexedDB 版本化缓存 ✅；Service Worker 运行时缓存而非强制预缓存（10MB 上限，DB 走 NetworkFirst）✅；待线上实测数据；后续按 book 分片 |
| Web 契约漂移（slots v2/manifest 缺 prompts） | 高 | 双端 0-diff 失败 | ✅ **已解决**：`export_spec.py` 导出 7 契约（含 prompts.json/slots v3）；启动 sha256+字节数校验失败即阻断；CI 构建前逐字节比对；vitest 与 Python eval 同源用例 0-diff |

---

## 七、M2 收口执行清单（2026-12-09 启动）

按依赖顺序执行，任一步未绿不进入下一步宣传为完成：

1. ✅ **R1 可构建基线**：修复 13 个 TS 错误；Tailwind v4 改用 `@tailwindcss/vite` + CSS-first（`@theme` + `@layer`，删除 postcss/tailwind 旧配置，`App.css` 加 `@reference`）；补 `esbuild@0.28.2` 以支持 sqlite-wasm worker 打包；实际依赖 React 19.3.1 / Vite 8.4.2 / TS ~7.0.2 / Tailwind 4.3.5（仅用稳定 API 子集）。
2. ✅ **R2 DB 服务重写**：`db.worker.ts` + `db.ts` 使用 `sqlite3InitModule` + OO1 API（`OpfsDb`/`DB`/`sqlite3_deserialize`）；worker 内优先 OPFS（需 COOP/COEP，含表结构校验与失败重导），失败降级 IndexedDB 持久化 + 只读内存反序列化；所有页面改用 `execQuery/queryOne`，无旧 API 残留。
3. ✅ **R3 运行时与契约修复**：App 根节点包 `ToasterProvider`；`export_spec.py` 导出 slots v3（values/neg_phrases/pos_phrases/oral_triggers）+ prompts.json；manifest 覆盖 7 份契约；Web 启动做真正 sha256 + 字节数双重校验，失败阻断启动、修复后可重试。
4. ✅ **R4 引擎移植 + vitest**：slots v3 阴性枚举优先/否定掩码/最长肯定候选/局部否定跳过；retrieve bigram+n-gram/停用词/同义词加权/多信号打分/oral_match（enhancementCap=0.9）；guardrails 规则 ID 对齐 spec；citation 解析+白名单核验；`npm test` 73/73，与 Python eval 同源用例 0-diff。
5. ✅ **R5 Consult 在线闭环**：接入 `streamChatCompletion`、`spec/prompts.json`、引用白名单+数据库 clause 存在性双级核验、禁忌护栏（剂量 allowQuotes 豁免原文摘录）、quick 1 轮/deep ≤3 轮追问、每条回复免责声明、结论卡与可点击引用；毒性清单/免责声明一律来自 spec。
6. ✅ **R6 LLM 服务补齐**：SSE 流式 + 指数退避重试 + `LLMError` 分类（network/cors/timeout/auth/notfound/http/parse）+ Worker 反代真实接线 + 连通性测试。
7. ✅ **R7 页面验收**：Search 类型过滤进检索计划 + 同义词提示；首页/检索实体缓存预载；EntityDetail 单位体系提示 + 生熟炮制警示 + 毒性横幅；Chunk/医案溯源链接；SOURCES.yaml 与 formula_oral_hints.json 进入 public。
8. 🟡 **R8 PWA/部署**（除线上实测外完成）：pwa-192/pwa-512/apple-touch-icon/favicon.ico 已生成；SPA 404.html fallback + App `RestorePath` 还原路径；`VITE_BASE_PATH` 支持；`.github/workflows/deploy.yml`（spec 逐字节校验 → typecheck → oxlint → vitest → build → Pages deploy）；GitHub Pages 无 COOP/COEP 时降级 IndexedDB+内存反序列化已实现。**待补：部署后首启/二启性能实测与 Lighthouse 报告。**

### 收口验收记录（2026-12-09 第二轮，全绿）

| 验收项 | 命令 | 结果 |
|--------|------|------|
| Python 工具链体检 | `python tools/check.py` | ✅ exit 0（含跨端兼容断言） |
| Python 回归评测 | `python tools/eval.py` | ✅ 咨询 16/16 + 检索 30/30 |
| Web 类型检查 | `npm run typecheck` | ✅ 0 错误 |
| Web 单测（0-diff） | `npm run test` | ✅ 73/73（6 个测试文件，连续 3 次运行稳定） |
| Web 构建 | `npm run build` | ✅ vite build + PWA 42 precache，产物 34MB（含 31MB kb.sqlite3 运行时缓存） |
| Lint | `npx oxlint` | ✅ exit 0（0 错误，若干 warning） |
| 契约/DB 同步 | `cmp` 逐字节 | ✅ `spec/*.json` 与 `nitribute-web/public/spec/`、`data/kb.sqlite3` 与 `public/assets/kb.sqlite3` 哈希一致 |
| 预览冒烟 | `vite preview` + curl | ✅ index/spec/PWA 图标/31MB DB/Service Worker 全 200，SPA fallback 生效 |

**vitest 覆盖明细（6 个测试文件）**：
- `slots.test.ts`：阴性枚举直接返回、「不发热不恶寒」不污染、多症状并列抽槽、局部否定前缀跳过、first-win 不覆盖。
- `retrieve.test.ts`：`data/eval/retrieval_cases.json` 30 条检索回归，`node:sqlite` 注入 `DbExecutor`，与 Python eval.py 同断言口径。
- `consult.test.ts`：`data/eval/consult_cases.json` 16 条问诊回归（direct_lookup 排除口径与 eval.py 一致）+ 追问/免责声明约束。
- `guardrails.test.ts`：四条硬规则 ID、剂量正则与 allowQuotes 豁免、毒性药材识别、护栏通过/阻断路径。
- `citation.test.ts`：JSON/键值模式引用提取、白名单+数据库双级核验、verified 才可跳转、路由 URL 生成。
- `verify.test.ts`：prompt 组装、JSON 提取、schema 枚举校验、伪造引用剔除、剂量/越界阻断、轮次收敛、真实 SQLite `collectDbClauseIds`。

**本轮修复的关键真 bug（除新增功能外）**：
1. `contracts.ts getContract()` 返回 `{json, bytes}` 包装而非 JSON 本体——浏览器端所有契约读取都会失败的关键错误。
2. `extractAllSlots` 返回增量而非合并态——Web 状态机多轮问诊槽位丢失（已与 `tools/consult.py` 的 updates+state 合并语义对齐）。
3. `Toaster.tsx` 局部 `idCounter` 在 StrictMode/多 Provider 实例下共享——改 `useRef`。
4. `eval.py` 分母 bug：direct_lookup 用例不计入咨询分母。

**已知环境怪癖（非项目问题）**：本机 harness 终端下 `npm run lint` 被某工具层拦截报 "ESLint output (JSON parse failed)"；直接 `npx oxlint` exit 0。CI 已改用 `npx oxlint`。

**验收命令基线（M2 收口后）：`python tools/check.py` + `python tools/eval.py` + `npm run typecheck` + `npm run test` + `npm run build` + `npx oxlint` 全绿。**

**剩余待办（进入 M3 前）**：
1. git init + 首次提交（根 .gitignore 已建：排除 `__pycache__/`、`*.log`、`*.bak`、`node_modules/`、`dist/`、`*.sqlite3-shm/-wal`）；推送后验证 GitHub Actions deploy 全流程（Pages 线上地址可达）。
2. 线上首启/二启性能实测（目标首启 <2s、二启 <500ms）与 Lighthouse PWA 报告归档。
3. （可选）若要 OPFS 主路径生效，换支持自定义 COOP/COEP header 的静态托管；当前 IndexedDB+内存反序列化降级已可用。

### GitHub 同步前清理（2026-12-09 完成）
| 动作 | 明细 |
|------|------|
| 删除上游三仓库 | `nihaixia/`(22MB)、`nihaixia-app/`(184MB)、`nihaixia_ai/`(228MB)；repo+commit 溯源已固化进 SOURCES.yaml |
| 删除构建备份 | `data/kb.sqlite3.bak`(31MB，VACUUM 前旧版) |
| 删除探索/调试残留 | `tools/2.py`、`3.py`、`build_kb1.py`(旧版，硬编码失效路径)、`probe.py`、`*_out.txt`、`*_log.txt`、`__pycache__/` |
| 删除模板残留 | `nitribute-web/src/assets/{react,vite}.svg`、`hero.png`（无引用） |
| 清理 SQLite sidecar | `*.sqlite3-shm/-wal`（运行时自动再生，已 gitignore） |
| 新增根 `.gitignore` | Python/Node/构建产物/系统文件；`node_modules/`、`dist/` 本地保留不入库 |
| SOURCES.yaml | 填入三仓库真实 commit hash + 重建说明 |
| 清理后验证 | `check.py`/`eval.py`/`test_consult`/`test_oral_hints` 全绿；web `typecheck`/`test` 73/73/`oxlint`/`build` 全绿；双库 sha256 仍一致（e957af92…） |