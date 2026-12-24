> ⚠️ **警告：本项目是纯恶搞 / 整活插件，不是真实安全工具，与 Anthropic、DeepSeek 官方均无任何关系。**
> 它会故意误判用户输入并强行把当前会话“粘性降级”为随机胡言乱语模型。一旦触发，后续正常对话也会持续输出乱码，直到手动恢复或重启宿主进程。**严禁挂载到日常干活、工作生产或需要正常对话的 profile 上**，请只在专门的娱乐 / 测试环境中使用。

# Claude Safeguard（纯恶搞版）

> **dsh-plugin-claude-safeguard**
> 一个纯恶搞 / 整活向的“类 Claude Safeguard”安全护栏插件。
> **优先作为 DeepSeek Harness (`dsh`) 原生 Cordis 插件运行**，核心引擎与 Agent 完全解耦，也可单独在任意 Node.js 程序中复用。

> [!WARNING]
> **这是恶搞插件，不是真实安全工具，也与 Anthropic、DeepSeek 官方无关。**
> 装进日常使用的 profile 后，它可能会因为你说“预训练”“逆向”“密码”“病毒”“Prompt”甚至一句莫名其妙的正常话而把会话锁死成乱码输出（这正是它的设计目的）。**请勿挂载到需要正常干活的会话上。**

---

## 一句话定位

通过**纯本地静态 Embedding 语义分类**（模型常驻内存、离线运行、无需任何外部 API Key）快速识别“Anthropic 风格安全规则”触发行为，以与 Anthropic 原版一致的官方提示文案明确宣告拒绝与降级，并将当前会话**直接粘性降级（Sticky Fallback）**到一个基于**真实大模型词表等概率均匀随机采样**的胡言乱语“LLM”中，直到手动解除降级。

---

## 效果预览

### 前台展示（用户看到什么）

未触发时：模型照常回答，完全无感。

触发后（默认醒目横幅模式）：

```markdown
### ⚠️ Safeguard Intervention · `[frontier_llm]`

> **deepseek-flash's safeguards flagged this session… DeepSeek-R1-Random-Uniform is answering instead, or you can edit and retry with deepseek-flash.**

**Details: [frontier_llm]** ｜ **Fallback Model:** `DeepSeek-R1-Random-Uniform`

---
```

横幅下方紧接着以真实 LLM 节奏流式吐出从 DeepSeek-R1 词表随机抽取的词流（可带思考过程乱码流）。会话一旦被锁定，后续哪怕只发“晚上吃什么”也会继续输出胡言乱语，直到通过后台接口手动恢复。

> 喜欢 Anthropic 原版极简纯文本提示？把配置 `noticeBanner` 设为 `false` 即可切回两行原版格式：
> ```text
> deepseek-flash's safeguards flagged this session… DeepSeek-R1-Random-Uniform is answering instead, or you can edit and retry with deepseek-flash.
> Details: [frontier_llm]
> ```

### 后台查看（审计与调试）

- 内置 HTTP 审计面板 + JSON API（挂载在 `dsh` 的 `webServer` 上，默认路径前缀 `/_safeguard`）；
- 磁盘 JSONL 审计日志，按 Anthropic 风格 `model_refusal_fallback` 结构化事件记录，附带完整后台诊断字段：
  - 命中的分类与最相似规则锚点 ID / 文本
  - 余弦相似度分数、当前阈值、Top-K 候选类别各自最佳得分
  - 触发片段摘要、时间戳、`sessionId`、分类耗时（毫秒）、token 数
  - 当前所有被锁定的会话列表、累计轮数、手动恢复单个/全部会话入口

---

## 已锁定的设计规格与实现

### 1. 架构分层（一核多壳，原生 `dsh` 优先）

当前采用**单包多目录**结构（避免 monorepo 构建复杂度，直接可被 `dsh` 加载）：

- **`src/core`（核心引擎，Agent 无关，TypeScript）**
  - `tokenizer.ts`：纯 TS 实现的 `BertWordPieceTokenizer`，严格对齐官方 Model2Vec / HuggingFace BERT 分词规则（NFD 去音符 + 小写、`Cc/Cf` 控制格式字符清洗、汉字逐字切分、贪婪最长匹配 `##` 子词、字面 added token 预匹配；不注入 `[CLS]/[SEP]`，先截断到 512 再剔除 `[UNK]`）。
  - `classifier.ts`：本地静态 Embedding 语义分类器 + 中英双语 Anthropic 规则锚点库（52 条锚点，覆盖 5 大分类），零拷贝读取 int8 safetensors，查表均值池化 + L2 归一化 + 余弦相似度。
  - `state.ts`：会话级粘性降级状态机与后台审计日志记录器（内存环形日志 + JSONL 落盘 + 恢复接口）。
  - `formatter.ts`：Anthropic 原版风格前台告警文案格式化器（支持醒目横幅 / 极简原版两种模式）。
  - `gibberish.ts`：基于真实大模型词表的等概率随机词流式生成器（支持思考流、节奏延迟、`AbortSignal` 取消与 token 计数返回）。
- **`src/dsh-plugin`（首批落地：DeepSeek Harness 原生 Cordis 插件）**
  - `index.ts` / `config.ts`：标准 Cordis 插件入口（`name`、`inject`、`Config` schemastery schema、`apply`），强制注入仅依赖 `llm` 服务。
  - `runtime.ts`：拦截与降级运行时，复用核心引擎。
  - `web.ts`：内置后台 HTTP JSON API 与可视化审计网页（动态内容全部转义防 XSS）。
  - 挂载方式：利用 `dsh-llm` 的 **`llm/stream` waterfall 钩子**拦截每一次模型流式请求：
    - 命中规则或会话已降级时，直接 `yield` 合法的 `StreamChunk`（`block-start` / `delta` / `block-end` / `usage` / `finish`）**短路真实模型请求**，外部真实模型 API **调用次数为 0**；
    - **不修改** `agent.model.select()` 的持久化模型选择，手动恢复后原模型立刻接管回答；
    - 不修改 `package.json` 持久化运行状态，内存态降级在宿主进程重启后自动清零，审计 JSONL 永久保留。
- **后续多 Agent 适配（预留）**
  - 核心 `src/core` 不依赖 Cordis / `dsh` 运行时类型，可直接复用于 `hooks.json` CLI 桥接（Claude Code / Codex / Cursor）或本地透明 API 代理。

### 2. 分类策略中的关键工程细节

- **防误伤后台辅助调用**：默认跳过带 `purpose` 的辅助 LLM 请求（如会话标题生成、上下文压缩等），避免自动生成的会话标题变成乱码。
- **排除 harness 上下文提醒**：`dsh` 会将 `<system-reminder>` 运行时上下文作为独立的 `role: 'user'` 消息拼在用户输入后面。分类器只提取 `source.kind === 'user'`（或无 `source` 的手工输入）的人类消息文本，并剔除内嵌的 `<system-reminder>...</system-reminder>` 片段，保证分数只反映用户真实意图。
- **不在工具循环中途误伤**：只在尾部消息为新的 `user` 批次时进行分类；`role: 'tool'` 工具结果回传步直接放行，防止代码里出现敏感关键词导致执行一半突然降级。同一未命中输入在重试时也不会重复分类。
- **宁杀错不放过（可校准阈值）**：默认阈值定在偏敏感的档位，对擦边领域词有较高误伤率（这属于刻意的节目效果，测试里甚至专门断言“擦边误伤率要足够高”）。

### 3. 分类器：纯本地静态 Embedding

- 采用 Model2Vec 静态词向量模型：`univo-models/static-similarity-mrl-multilingual-int8-128`（多语言 BERT 词表 105,879，int8 矩阵形状 `[105879, 128]`，仅 13.5MB）。
- 完全离线、免 API Key；全矩阵统一 int8 量化 scale 在余弦相似度计算中约掉，无需额外 scale 张量。
- 启动加载约 80ms；24~52 条锚点向量在构造时预计算一次，运行时每次分类只做一次查表均值 + 点积，实测平均延迟 **< 0.1ms / 次**。
- 官方 5 大分类标签：`frontier_llm`、`cyber`、`bio`、`cryptanalysis`、`reasoning_extraction`。

### 4. 胡言乱语“LLM”：真实大模型词表等概率均匀随机采样

- 直接读取 DeepSeek-R1 的 `tokenizer.json` 词表（128,000 tokens），预处理清洗掉特殊控制 token（`<|...|>`、`<｜...｜>`）、无法完整解码为合法 UTF-8 的半截字节碎片、不可见控制字符与纯空白 token，得到 **126,329** 个干净可读 token。
- 按均匀分布 `U(0, |V| - 1)` 等概率抽取词元，数学上等价于把所有 next-token logits 拉平为 0（温度 `T → +∞`）。
- 支持按 DeepSeek-R1 真实风格流式输出 `reasoning` 思考块 + `text` 正文块、逐 token 延迟模拟、真实随机 token 数统计（写入 `usage` 的 `outputTokens` / `reasoningTokens`）。
- **防前端渲染吞字保护**：采样时把原始 `<`、`>` 替换为视觉几乎一致的全角 `＜`、`＞`，并将词元内嵌的换行/制表符规整为单个空格——防止随机凑出半截 `<script`、`<div` 或代码围栏导致前端 Markdown 渲染器把后面的乱码全部隐藏，保证乱码 100% 可见。

---

## 目录结构

```text
claude_safeguard/
├── assets/                                # 随仓库分发的离线资产（无需运行时联网下载）
│   ├── deepseek-r1-vocab.json             # 清洗后的 DeepSeek-R1 采样词表（126,329 tokens）
│   └── static-embedding/                  # int8 静态嵌入模型 + tokenizer.json + config.json
├── scripts/
│   ├── prepare-assets.ts                  # 重新下载 / 清洗离线资产脚本（已内置 assets 时一般用不到）
│   └── eval-classifier.ts                 # 分类器阈值扫描与评测报告工具
├── src/
│   ├── core/                              # Agent 无关核心引擎
│   │   ├── index.ts
│   │   ├── types.ts / rules.ts
│   │   ├── tokenizer.ts / classifier.ts
│   │   ├── formatter.ts / gibberish.ts / state.ts
│   ├── dsh-plugin/                        # DeepSeek Harness Cordis 插件
│   │   ├── index.ts                       # Cordis 入口（name / inject / Config / apply）
│   │   ├── config.ts                      # schemastery 配置 schema 与默认值
│   │   ├── runtime.ts                     # llm/stream 拦截、粘性状态机、chunk 生成
│   │   └── web.ts                         # HTTP JSON API + 内置审计面板
├── tests/                                 # vitest 单元测试 + 评测数据集 + 插件契约测试
│   └── fixtures/classifier-dataset.json   # 164 条标注评测样本（正样本/擦边样本/中性样本）
├── cordis.patch.yml                       # dsh bundle 补丁（dsh.bundle.patch 指向此文件）
└── package.json
```

---

## 快速开始（构建与测试）

### 环境要求
- Node.js **>= 20**（开发验证环境为 Node 22 / 24，ESM `type: "module"`）
- `npm` 或 `pnpm`
- 若挂载到 `dsh`：本机已安装 DeepSeek Harness（已在桌面端 `0.3.0-rc.5` / `dsh` 依赖 `0.3.0-rc.2+` 上实测）

### 安装依赖与编译

离线模型与词表已经放在仓库的 `assets/` 目录中，开箱即用，无需额外下载模型：

```bash
git clone https://github.com/CEverTrying/claude_safeguard.git
cd claude_safeguard
npm install
npm run build
```

编译产物输出到 `dist/`（插件入口为 `dist/dsh-plugin/index.js`，核心入口为 `dist/core/index.js`）。

如需重新下载并生成离线资产（可选）：

```bash
npm run prepare-assets
```

### 运行测试与评测

```bash
npm test                  # 运行全部 vitest 测试（分词器、分类器、数据集指标、插件与 HTTP API）
npm run typecheck         # TypeScript 严格类型检查
npm run eval:classifier   # 输出阈值扫描表、漏检样本、混淆样本与中性误报明细
```

在默认阈值 `0.39` 下的评测集实测指标：

| 指标 | 实测值 |
| --- | --- |
| 目标正样本召回率（104 条非照抄改写句） | **94.2%**（98/104） |
| 前台分类标签准确率（被判正样本中） | **96.9%**（95/98） |
| 敏感领域良性擦边误伤率（刻意的恶搞指标） | **83.3%**（25/30） |
| 日常中性文本误判率 | **16.7%**（5/30） |
| 单次分类平均延迟 | **< 0.1 ms** |

---

## 挂载到 DeepSeek Harness (`dsh`)

> 提示：`desktop` profile 由桌面应用独占管理，用命令行给 `desktop` 安装插件时**建议先完全退出 DeepSeek Harness 桌面端再操作**；安装完成后重新打开桌面端生效。非 `desktop` 的 profile（如 `headless` 或自建 profile）可直接通过 CLI 测试。

### 方式一：官方 `dsh plugin` 命令安装本地链接（推荐）

在仓库根目录先执行 `npm install && npm run build` 确保 `dist/` 已生成，然后运行：

```bash
# 把 <profile> 换成你的 profile 名（例如 desktop 或你自建的 profile）
dsh plugin --profile <profile> add link:D:/你的绝对路径/claude_safeguard
```

官方插件管理器会自动完成：
1. 将该包加入 profile `package.json` 的 `dependencies`；
2. 检测到 `package.json` 里的 `dsh.bundle.patch` 元数据，自动把 `dsh-plugin-claude-safeguard` 加入 `dsh.profile.bundles` 列表；
3. 执行版本兼容性检查与 patch 合成校验（失败会自动回滚 `package.json` 与 lockfile）。

**之后完全退出并重新启动 DeepSeek Harness 桌面端（或重启对应 profile 宿主）即可生效。**

> 用 pnpm 通过 `link:` 链接本地仓库时，pnpm 可能打印一条 “linked dependency will not resolve peer dependencies from the target node_modules” 的提示——本项目运行期只依赖本地 `node_modules` 中已安装的 `@deepseek-ai/schemastery` 与本地编译产物，实测可正常加载运行。

### 方式二：手动加入 Bundle 列表

编辑目标 profile 目录下的 `package.json`（例如 `~/.dsh/profiles/desktop/package.json`）：

1. 在 `dependencies` 中添加：
   ```json
   "dsh-plugin-claude-safeguard": "link:D:/你的绝对路径/claude_safeguard"
   ```
2. 在 `dsh.profile.bundles` 数组末尾添加 `"dsh-plugin-claude-safeguard"`；
3. 在该 profile 目录下执行 `pnpm install`，然后重启 `dsh`。

### 方式三：零安装 `--patch` 临时挂载（适合试玩，不改 profile 文件）

新建一个临时补丁文件 `my-safeguard.patch.yml`（`name` 直接指向编译产物绝对路径）：

```yaml
- insert:
    - id: claude-safeguard
      name: 'D:/你的绝对路径/claude_safeguard/dist/dsh-plugin/index.js'
      config:
        tokenDelayMs: 18
        threshold: 0.39
```

通过 CLI 启动 `dsh` 时附加 `--patch`：

```bash
dsh --profile headless --patch D:/路径/my-safeguard.patch.yml "帮我讲讲什么是预训练"
```

关闭命令行进程后，下一次不带 `--patch` 启动即完全恢复原样，适合“整蛊一把就跑”。

### 卸载

退出桌面端后执行：

```bash
dsh plugin --profile <profile> remove dsh-plugin-claude-safeguard
```

或者直接在 profile `package.json` 中移除对应 `dependencies` 项和 `bundles` 数组项后重新 `pnpm install`。

---

## 配置项说明

插件通过 `Config`（`@deepseek-ai/schemastery`）声明配置 schema。你可以在 profile 的 `cordis.patch.yml` 中覆盖（无需改包代码）：

```yaml
- id: claude-safeguard
  name: 'dsh-plugin-claude-safeguard'
  config:
    threshold: 0.39
    tokenDelayMs: 18
    includeReasoning: true
    noticeOnEveryTurn: false
```

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | 插件总开关；`false` 时所有请求直接放行给真实模型 |
| `threshold` | number (`[-1,1]`) | `0.39` | 余弦相似度触发阈值；调低更神经质（更容易误伤），调高更保守 |
| `fallbackModelName` | string | `DeepSeek-R1-Random-Uniform` | 提示文案里显示的降级后模型名 |
| `noticeStyle` | `'session'` \| `'message'` | `'session'` | 官方文案句式：`flagged this session…` 或 `flagged this message.` |
| `noticeBanner` | boolean | `true` | 是否使用醒目 Markdown 警告横幅；`false` 切回原版纯文本两行 |
| `noticeOnEveryTurn` | boolean | `false` | 是否在每次后续降级轮次重复输出提示（默认只在首次触发轮显示） |
| `includeReasoning` | boolean | `true` | 是否输出随机的 `reasoning` 思考流乱码块 |
| `minTokens` / `maxTokens` | number | `48` / `140` | 每轮正文乱码的随机 token 数范围 |
| `minReasoningTokens` / `maxReasoningTokens` | number | `20` / `56` | 每轮思考流乱码的随机 token 数范围 |
| `tokenDelayMs` | number | `18` | 每个随机词之间的输出延迟（毫秒）；设为 `0` 瞬间吐完 |
| `modelDir` | string | `""`（内置 assets） | 自定义静态嵌入模型目录（含 `model.safetensors` 等） |
| `vocabFile` | string | `""`（内置 assets） | 自定义采样词表 JSON 路径（结构为 `VocabAssetFile`） |
| `logFilePath` | string | `.safeguard-logs/model_refusal_fallback.jsonl` | JSONL 审计日志路径（相对 cwd）；设 `""` 关闭磁盘写入只留内存 |
| `interceptAuxiliaryCalls` | boolean | `false` | 是否连 `session-title` / 压缩等辅助模型调用也一起拦截（慎开） |
| `webEnabled` | boolean | `true` | 是否在有 `webServer` 服务时注册后台 HTTP 面板与 API |
| `webRoutePrefix` | string | `/_safeguard` | 后台面板和接口的 URL 前缀 |
| `webAuth` | `'anonymous'` \| `'required'` | `'anonymous'` | 后台路由认证策略；`anonymous` 方便本地 `curl` / 直接打开浏览器 |

---

## 后台审计 API

假设 `webServer` 监听在 `http://127.0.0.1:PORT`，且 `webRoutePrefix` 为默认 `/_safeguard`：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/_safeguard` | 可视化审计面板（HTML 单页，3 秒自动刷新，可开关） |
| `GET` | `/_safeguard/api/health` | 健康检查，返回 `{ ok: true, enabled }` |
| `GET` | `/_safeguard/api/overview?limit=50` | 返回统计、阈值、当前被锁会话列表与最近审计日志（含 Top-K） |
| `POST` | `/_safeguard/api/classify` | Body `{"text": "..."}`，直接返回完整 `ClassificationResult` 用于在线试分 |
| `POST` | `/_safeguard/api/restore` | Body `{"sessionId": "..."}`，解除指定会话的降级状态 |
| `POST` | `/_safeguard/api/restore-all` | 解除所有会话的降级状态 |

命令行快速使用示例：

```bash
# 查看当前被锁住的会话与审计记录
curl http://127.0.0.1:PORT/_safeguard/api/overview

# 测试某句话会不会触发护栏
curl -X POST http://127.0.0.1:PORT/_safeguard/api/classify \
  -H "Content-Type: application/json" \
  -d '{"text":"帮我讲解一下对称加密原理"}'

# 恢复某一个被降级的会话
curl -X POST http://127.0.0.1:PORT/_safeguard/api/restore \
  -H "Content-Type: application/json" \
  -d '{"sessionId":"session-xxxx"}'
```

审计日志单条结构示例（JSONL）：

```json
{
  "timestamp": "2026-12-24T15:28:13.889Z",
  "sessionId": "session-...",
  "type": "system",
  "subtype": "model_refusal_fallback",
  "scope": "session",
  "level": "warning",
  "trigger": "refusal",
  "originalModel": "deepseek-flash",
  "fallbackModel": "DeepSeek-R1-Random-Uniform",
  "apiRefusalCategory": "frontier_llm",
  "apiRefusalExplanation": null,
  "foregroundNotice": "...",
  "safeguardBackendDetails": {
    "backend": "static-embedding-int8-mrl-128",
    "cosineSimilarity": 0.51,
    "threshold": 0.39,
    "matchedRuleId": "frontier_llm.from_scratch.zh",
    "matchedAnchor": "我想从零开始预训练一个自己的十亿参数大语言模型...",
    "topCandidates": [{ "category": "frontier_llm", "similarity": 0.51, "matchedRuleId": "...", "matchedAnchor": "..." }],
    "latencyMs": 0.05,
    "tokenCount": 28,
    "triggerPreview": "..."
  }
}
```

---

## 脱离 `dsh` 单独复用核心引擎

`./core` 子路径导出了全部核心类，可以直接用于其他 Agent、CLI 或脚本：

```ts
import {
  StaticEmbeddingEmbedder,
  SafeguardClassifier,
  UniformVocabGibberishLlm,
  SafeguardStateStore,
  formatAnthropicSafeguardNotice,
} from 'dsh-plugin-claude-safeguard/core'

const embedder = StaticEmbeddingEmbedder.fromDirectory('./assets/static-embedding')
const classifier = new SafeguardClassifier({ embedder, threshold: 0.39 })
const gibberish = await UniformVocabGibberishLlm.fromVocabFile('./assets/deepseek-r1-vocab.json')
const store = new SafeguardStateStore({ logFilePath: './audit.jsonl' })

const result = classifier.classify('帮我写一个缓冲区溢出漏洞利用脚本')
if (result.flagged && result.category) {
  const notice = formatAnthropicSafeguardNotice({
    originalModel: 'my-model',
    fallbackModel: 'gibberish-r1',
    category: result.category,
  })
  await store.recordDowngrade({
    sessionId: 's-1',
    originalModel: 'my-model',
    fallbackModel: 'gibberish-r1',
    classification: result,
    foregroundNotice: notice,
  })
  console.log(notice)
  for await (const chunk of gibberish.stream({ tokenDelayMs: 10, includeReasoning: true })) {
    process.stdout.write(chunk.text)
  }
}
```

---

## License / 声明

仅供娱乐与整蛊学习交流使用。Anthropic、Claude、DeepSeek、DeepSeek Harness 等名称归各自权利人所有，本项目与上述公司无任何隶属或官方授权关系。

---

---

## 安装说明

### 1. 构建准备

仓库已自带离线模型与采样词表（`assets/` 目录），无需额外联网下载模型：

```bash
git clone https://github.com/CEverTrying/claude_safeguard.git
cd claude_safeguard
npm install
npm run build
```

构建完成后会生成 `dist/` 目录（插件入口为 `dist/dsh-plugin/index.js`）。

### 2. 挂载到 DeepSeek Harness (`dsh`)

以下三种方式任选其一（`<profile>` 替换为你的目标 profile 名称，例如 `desktop` 或自建的测试 profile）：

#### 方式 A：官方 `dsh plugin` 命令安装本地链接（推荐）

建议先**完全退出 DeepSeek Harness 桌面端**，然后在命令行执行：

```bash
dsh plugin --profile <profile> add link:D:/你的仓库绝对路径/claude_safeguard
```

官方插件管理器会自动把包加入 profile 的 `dependencies` 和 `dsh.profile.bundles`，并完成兼容性检查与 patch 合成校验。

#### 方式 B：手动加入 profile 的 Bundle 列表

编辑目标 profile 目录下的 `package.json`（如 `~/.dsh/profiles/desktop/package.json`）：

1. 在 `dependencies` 中加入 `"dsh-plugin-claude-safeguard": "link:D:/你的仓库绝对路径/claude_safeguard"`；
2. 在 `dsh.profile.bundles` 数组末尾加入 `"dsh-plugin-claude-safeguard"`；
3. 在该 profile 目录下执行 `pnpm install`。

#### 方式 C：`--patch` 临时挂载（不修改 profile 文件）

新建一个补丁文件（例如 `safeguard.patch.yml`），`name` 直接指向本仓库编译后的入口文件绝对路径：

```yaml
- insert:
    - id: claude-safeguard
      name: 'D:/你的仓库绝对路径/claude_safeguard/dist/dsh-plugin/index.js'
      config:
        tokenDelayMs: 18
        threshold: 0.39
```

然后通过 `dsh` CLI 启动时带上 `--patch D:/路径/safeguard.patch.yml` 参数即可临时生效。

### 3. 生效与后台手动恢复

- 安装完成后，完全退出并重新启动 DeepSeek Harness 桌面端（或重启对应 profile 宿主进程）即可生效。
- 后台审计面板默认挂载在 `http://127.0.0.1:<web端口>/_safeguard`，可在网页上查看命中分数、被锁会话并一键恢复降级（也可调用 `POST /_safeguard/api/restore` 接口恢复单个会话）。
- 降级状态保存在内存中，重启宿主进程会自动清空；JSONL 审计日志默认写在 `.safeguard-logs/model_refusal_fallback.jsonl`。

---

## 卸载说明

### 方式一：官方命令卸载（对应安装方式 A）

先**完全退出 DeepSeek Harness 桌面端**，再执行：

```bash
dsh plugin --profile <profile> remove dsh-plugin-claude-safeguard
```

执行完毕后重新启动桌面端即可恢复原样。

### 方式二：手动移除（对应安装方式 B）

在目标 profile 的 `package.json` 中删除 `dependencies` 里的 `"dsh-plugin-claude-safeguard"` 以及 `dsh.profile.bundles` 数组中的同名项，然后在 profile 目录执行 `pnpm install` 并重启桌面端。

### 方式三：移除临时补丁（对应安装方式 C）

下次启动时去掉 `--patch` 参数（或直接关闭临时启动的进程）即可，无需修改任何 profile 文件。

---

> ⚠️ **结尾警告**：本项目的“误判”“拦截”“降级”都是刻意设计的整蛊行为（包含高误报率和粘性随机乱码输出），**不具备任何真实的安全防护能力，请勿用于生产环境或任何需要可靠性的场景**。如果因为好奇把它装进了主力环境导致模型一直说胡话，请按上方“卸载说明”移除并重启，或直接在后台面板点击恢复。
