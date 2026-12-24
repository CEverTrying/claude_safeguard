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
