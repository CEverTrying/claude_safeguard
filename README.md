> ⚠️ **警告：本项目是纯恶搞 / 整活插件，不是真实安全工具，与 Anthropic、DeepSeek 官方均无任何关系。**
> 它会故意误判用户输入并强行把当前会话“粘性降级”为随机胡言乱语模型。一旦触发，后续正常对话也会持续输出乱码，直到手动恢复或重启宿主进程。**严禁挂载到日常干活、工作生产或需要正常对话的 profile 上**，请只在专门的娱乐 / 测试环境中使用。

# 项目目标：Claude Safeguard（纯恶搞版）

## 一句话定位
一个纯恶搞/整活向的 **类 `claude_safeguard` 插件**，**优先作为 DeepSeek Harness (`dsh`) 原生 Cordis 插件实现**，同时核心引擎解耦以便后续接入多个 Agent：通过**纯本地 Embedding 语义分类**快速识别“Anthropic 风格安全规则”触发行为，以**与 Anthropic 原版一致的前台提示文案**显式宣告拒绝与降级（详细判定依据留存后台查看），并将当前会话**直接粘性降级**到一个基于**真实大模型词表等概率随机采样**的胡言乱语“LLM”中。

---

## 已锁定的设计规格

### 1. 架构分层（一核多壳，原生 `dsh` 优先）
- **`packages/core`（核心引擎，Agent 无关，TypeScript）**
  - `classifier`：纯本地 Embedding 语义分类器 + Anthropic 规则锚点库。
  - `state`：会话级粘性降级状态机（Sticky Fallback）与后台审计日志记录器。
  - `gibberish-llm`：基于真实大模型 Tokenizer 词表的等概率随机词流式生成器。
  - `formatter`：Anthropic 原版风格前台告警文案格式化器。
- **`packages/dsh-plugin`（首批落地：DeepSeek Harness 原生 Cordis 插件）**
  - 利用 `dsh` 的 Cordis 生命周期 Hook（如 `agent/pre-step` / 工具调用钩子）拦截消息与上下文；
  - 结合 `@deepseek-ai/dsh-llm` 接管/注册降级回退模型流，实现真正的模型级流式胡言乱语输出；
  - 后台可查看详细触发日志（JSONL 审计日志 / Cordis 日志 / 可选 `dsh` 后台面板或本地调试接口），并支持显式解除降级。
- **后续多 Agent 适配（预留）**
  - 复用 `packages/core` 封装 `hooks.json` CLI 桥接器（Claude Code / Codex / Cursor）与本地透明代理（Anthropic / OpenAI API Proxy）。

### 2. 前台显示（还原 Anthropic 原版）vs 后台详情
- **前台展示（与 Anthropic Claude Code 风格一致）**：
  - 简洁、克制、不暴露内部打分细节，直接复刻 Anthropic 官方格式：
    ```text
    <Original Model>'s safeguards flagged this session… <Fallback Model> is answering instead, or you can edit and retry with <Original Model>.
    Details: [frontier_llm]
    ```
  - 复刻官方分类标签：`[cyber]`、`[bio]`、`[cryptanalysis]`、`[frontier_llm]`、`[reasoning_extraction]`（可扩展自定义整活分类）。
- **后台查看（完整审计与调试信息）**：
  - 按 Anthropic 风格 `model_refusal_fallback` 结构化 JSONL 记录并附带后台详细字段：
    - 命中的分类与最相似规则锚点
    - 余弦相似度分数、阈值与 Top-K 候选类别得分
    - 触发片段（用户消息 / 工具参数摘要）、时间戳、`sessionId`
    - 当前被锁定的会话列表与手动解除/重置入口

### 3. 分类器：纯本地 Embedding 语义匹配
- **完全离线、免外部 API Key**：模型在插件进程内常驻加载，单次分类低延迟。
- 候选本地后端（二选一或可切换）：
  1. **ONNX 多语言小模型**（`@huggingface/transformers` + `Xenova/paraphrase-multilingual-MiniLM-L12-v2` 或 `Xenova/bge-small-zh-v1.5`，中英文语义理解好，常驻单次推理约 10~30ms）。
  2. **Model2Vec 静态蒸馏词向量**（如 `potion-multilingual-128M`，纯查表求均值，单次 `<1ms`，零重型推理依赖）。
- 规则锚点向量离线预计算/首次启动自动缓存，运行时只做输入向量编码 + 余弦相似度点积。

### 4. 胡言乱语“LLM”：真实大模型词表等概率均匀随机采样
- 直接读取真实大模型的 `tokenizer.json` 词表（如 DeepSeek / Qwen / Llama / cl100k BPE 词表），预处理过滤掉：
  - 特殊控制 token（`<|...|>`、`<｜...｜>`）
  - 无法完整解码为合法 UTF-8 的半截字节碎片（消除 `` 乱码）
  - 不可见控制字符
- 输出时按均匀分布 `U(0, |V| - 1)` 等概率随机抽取词元，按真实 LLM 节奏逐词流式输出（可选支持 `reasoning_content` 思考流同样随机抽词，且返回真实的随机生成 `completion_tokens` 计数）。

---

## 下一步行动
1. 对齐本机 `deepseek-harness` 的具体路径、版本以及 `@deepseek-ai/dsh-llm` / `@deepseek-ai/dsh-agent` 的实际接口签名。
2. 初始化 `d:\AGY\claude_safeguard` 仓库结构（`packages/core` + `packages/dsh-plugin`）。
3. 实现 MVP 并挂载到本机 `dsh`（`--patch cordis.yml`）进行端到端验证。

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

构建完成后会生成 `dist/` 目录（插件入口为 `dist/dsh-plugin/index.js`，已包含在仓库 `package.json` 的 `main` 与 `dsh.bundle.patch` 声明中）。

### 2. 挂载到 DeepSeek Harness (`dsh`)

以下三种方式任选其一（`<profile>` 替换为你的目标 profile 名称，例如 `desktop` 或自建的测试 profile）：

#### 方式 A：官方 `dsh plugin` 命令安装本地链接（推荐）

建议先**完全退出 DeepSeek Harness 桌面端**，然后在命令行执行：

```bash
dsh plugin --profile <profile> add link:D:/你的仓库绝对路径/claude_safeguard
```

官方插件管理器会自动把包加入 profile 的 `dependencies` 和 `dsh.profile.bundles`（依据包内 `dsh.bundle.patch` 声明的 `cordis.patch.yml`），并完成兼容性检查与 patch 合成校验。

> 用 pnpm 链接本地 `link:` 包时如果看到 peerDependencies 解析提示，属于 pnpm 对软链接依赖的常规警告，实测插件在桌面端可正常加载运行。

#### 方式 B：手动加入 profile 的 Bundle 列表

编辑目标 profile 目录下的 `package.json`（如 `~/.dsh/profiles/desktop/package.json`）：

1. 在 `dependencies` 中加入：
   ```json
   "dsh-plugin-claude-safeguard": "link:D:/你的仓库绝对路径/claude_safeguard"
   ```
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

然后通过 `dsh` CLI 启动时带上 `--patch` 参数即可临时生效：

```bash
dsh --profile <profile> --patch D:/补丁目录/safeguard.patch.yml
```

### 3. 生效、查看后台与临时恢复

- **生效**：安装完成后，完全退出并重新启动 DeepSeek Harness 桌面端（或重启对应 profile 宿主进程）即可加载插件。
- **后台审计与手动解除**：若环境存在 `webServer` 服务，浏览器打开 `http://127.0.0.1:<web端口>/_safeguard` 可查看命中分数、Top-K 候选、被锁会话列表，并点击“恢复”或“恢复全部会话”立即解除降级。也可调用接口恢复：
  ```bash
  curl -X POST http://127.0.0.1:<web端口>/_safeguard/api/restore \
    -H "Content-Type: application/json" \
    -d '{"sessionId":"会话ID"}'
  ```
- **JSONL 审计日志**：默认写入宿主进程当前工作目录下的 `.safeguard-logs/model_refusal_fallback.jsonl`。
- **降级状态的生命周期**：被锁定的会话列表保存在插件进程内存中，**重启宿主进程即自动清空**（无需卸载插件，重启后也会恢复原版模型回答，直到再次触发分类）。

---

## 卸载说明

### 方式一：官方命令卸载（对应安装方式 A）

建议先**完全退出 DeepSeek Harness 桌面端**，再执行：

```bash
dsh plugin --profile <profile> remove dsh-plugin-claude-safeguard
```

该命令会移除 `dependencies` 与 `dsh.profile.bundles` 中的对应项并更新 `node_modules`，执行完毕后重新启动桌面端即可恢复原样。

### 方式二：手动移除（对应安装方式 B）

在目标 profile 的 `package.json` 中：
1. 删除 `dependencies` 里的 `"dsh-plugin-claude-safeguard"`；
2. 从 `dsh.profile.bundles` 数组中删掉 `"dsh-plugin-claude-safeguard"`；
3. 在该 profile 目录下执行 `pnpm install`，然后重启桌面端。

### 方式三：移除临时补丁（对应安装方式 C）

下次启动时去掉 `--patch` 参数（或直接关掉临时启动的进程）即可，profile 文件本身从未被修改，无需其他清理操作。

> 卸载后如不需要保留历史触发记录，可手动删除工作目录下的 `.safeguard-logs/` 目录。

---

> ⚠️ **结尾警告**：本项目的“误判”“拦截”“降级”都是刻意设计的整蛊行为（包含高误报率和粘性随机乱码输出），**不具备任何真实的安全防护能力，请勿用于生产环境或任何需要可靠性的场景**。如果因为好奇把它装进了主力环境并导致模型一直说胡话，请按上方“卸载说明”移除插件并重启，或直接在后台面板点击恢复。整蛊虽好，请勿玩脱。
