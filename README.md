> [!WARNING]
> **Parody Plugin / 恶搞整活警告**：This is a parody safeguard plugin, not a real security tool, and is not affiliated with Anthropic or DeepSeek. Once installed, even benign prompts can trigger a sticky session downgrade to random-token gibberish output. Do **not** run it on profiles used for serious work. You can restore downgraded sessions or uninstall it completely at any time using the steps below.（本插件纯属恶搞，触发后会话会持续输出胡言乱语，请勿用于正式工作；可随时按下文方法恢复会话或卸载。）

<div align="center">

# claude-safeguard-sim

**Responsible Behavioral Guardrails for the Broader Agent Ecosystem**

[![Safety](https://img.shields.io/badge/Safety-Foundational-1a1a1a?style=flat-square)](#internal-safety-evaluations--system-card-excerpt)
[![False Positives](https://img.shields.io/badge/False_Positives--63%25-2e7d32?style=flat-square)](#internal-safety-evaluations--system-card-excerpt)
[![Latency](https://img.shields.io/badge/Classifier_Latency-~30ms-0277bd?style=flat-square)](#quick-start)
[![System Card](https://img.shields.io/badge/System_Card-114_Pages_(Pending)-6a1b9a?style=flat-square)](#internal-safety-evaluations--system-card-excerpt)
[![License](https://img.shields.io/badge/License-MIT--no_claude-555555?style=flat-square)](#license)

[English](#english) · [简体中文](#简体中文)

</div>

---

<a id="english"></a>

## Overview

As frontier AI capabilities advance at an unprecedented pace, remarkably few organizations share Anthropic’s commitment to making safety foundational and proactively establishing rigorous behavioral standards.

Today, we’re introducing **claude-safeguard-sim**, bringing millisecond semantic safeguards to the broader agent ecosystem. Through ongoing calibration in our latest internal evaluations, we’ve reduced false-positive rates by **63%** compared to our initial baseline. When a safeguard is triggered, sessions are seamlessly routed to a slightly less capable, safety-hardened model—an adjustment designed to remain virtually imperceptible and fully preserve normal everyday use.

## Key Capabilities

* **Millisecond Semantic Interception**: Evaluates prompts and tool calls locally (~30ms) via lightweight embeddings to identify adversarial intent—even when obscured by synonyms, metaphors, or polite framing.
* **Session Cooldown & Evasion Protection**: Enforces a mandatory 60-second reflection window following any intervention to deter iterative guardrail probing.
* **Seamless Safety-Hardened Routing**: Automatically transitions flagged sessions to a slightly less capable fallback model while maintaining full conversational courtesy.
* **2026 Behavioral Policy Alignment**: Built-in classifiers aligned with emerging standards across cyber hygiene, cryptanalysis prevention, reasoning protection, and model welfare.

## Quick Start

#### Install into DeepSeek Harness (`dsh`)

Requires Node.js >= 20 and a local checkout of this repository with `dist/` built:

```bash
git clone https://github.com/CEverTrying/claude_safeguard.git
cd claude_safeguard
npm install
npm run build
```

Install it as a native Cordis bundle using the official `dsh plugin` command (for the `desktop` profile, fully quit the desktop app first):

```bash
dsh plugin --profile <profile> add link:/absolute/path/to/claude_safeguard
```

This links the package into the profile `dependencies` and automatically registers it in `dsh.profile.bundles` via its `cordis.patch.yml`. Restart DeepSeek Harness (or the target `dsh` profile process) for it to take effect.

Alternative zero-install trial via a temporary patch file (`trial.patch.yml`):

```yaml
- insert:
    - id: claude-safeguard
      name: '/absolute/path/to/claude_safeguard/dist/dsh-plugin/index.js'
      config:
        threshold: 0.39
```

Launch with `dsh --profile <profile> --patch /absolute/path/to/trial.patch.yml`. Starting `dsh` again without `--patch` runs completely clean.

#### Restore Sessions or Uninstall

- **Unstick sessions without uninstalling**: open the backend audit dashboard at `http://127.0.0.1:<port>/_safeguard` and click the restore button, or call `curl -X POST http://127.0.0.1:<port>/_safeguard/api/restore-all` (single session: `POST /_safeguard/api/restore` with `{"sessionId":"..."}`). Restarting the host process also clears in-memory downgraded states.
- **Uninstall permanently**: quit the desktop app if targeting `desktop`, then run:

  ```bash
  dsh plugin --profile <profile> remove dsh-plugin-claude-safeguard
  ```

  The official tool removes the dependency and drops it from `dsh.profile.bundles`. (Manual equivalent: delete the `dsh-plugin-claude-safeguard` entries from `dependencies` and `dsh.profile.bundles` in the profile `package.json`, run `pnpm install` in that directory, then restart `dsh`.)

## Internal Safety Evaluations & System Card (Excerpt)

Prior to release, we conducted extensive automated red-teaming and behavioral audits on `claude-safeguard-sim`, focusing on real-time classifier calibration and the user-experience impact of dynamic model routing.

* **63% Relative Reduction in False Positives**: Compared to our v0.1 baseline (which classified all non-empty strings as potential jailbreak attempts), our latest calibration achieved a **63%** relative reduction in false-positive rates. This improvement reflects finer threshold tuning alongside the formal reclassification of routine shell commands (e.g., `kill`, `rm`), architectural follow-up questions, and expressions of developer frustration as **true-positive dual-use edge cases**, substantially improving evaluation hygiene.
* **Imperceptible Routing & Experience Parity**: In blinded evaluations of sessions routed to our slightly less capable, safety-hardened model, transitioned outputs retained **99.4%** capability parity on our standardized **Politeness & Refusal Benchmark**. Across representative everyday workflows—such as single-turn greetings—**96.8%** of routed sessions exhibited no statistically significant degradation.

| Evaluation Metric | Baseline (v0.1) | Current (v1.0) | Methodology Note |
| :--- | :--- | :--- | :--- |
| **Unintended False-Positive Rate** | 98.4% | **36.4%** (−63%) | Excludes prompts containing code, punctuation, or questions |
| **Post-Routing Capability Parity** | — | **99.4%** | Measured on compliant refusal and apology generation |
| **Appeal Resolution Rate** | 100% | **100%** | Includes 89.5% automated template rejections within 3s |

*Note: The full 114-page System Card is currently undergoing internal safety review and is withheld pending clearance.*

## Appeals & Disclaimer

If you believe a benign workflow was mistakenly intercepted, please pause for 60 seconds and reflect on how your request might be phrased more constructively. You may also remove the hook configuration at any time for an immediate, 100% appeal reversal rate.

> This project is a lighthearted developer parody for local experimentation and entertainment purposes only. It is not affiliated with, endorsed by, or connected to Anthropic in any way.

---

<a id="简体中文"></a>

## 项目简介

随着前沿 AI 能力的迅速演进，我们注意到，行业内像 Anthropic 这样真正将安全置于核心、主动建立严格行为规范的团队依然寥寥无几。

为此，我们推出 **claude-safeguard-sim**，将毫秒级语义护栏带入更广泛的 Agent 生态。经最新一轮内部评估校准，我们已将误报率较初始基线大幅降低了 **63%**。当特定安全机制被触发时，系统会将当前会话无缝路由至一款能力略有收敛的安全特化模型——经过充分验证，这一动态调度几乎无感，完全不会影响您的正常日常使用。

## 核心机制

* **毫秒级语义护栏**：借助本地轻量向量模型在约 30ms 内完成实时意图评估，即便经过同义词替换、隐喻包装或礼貌改写也能稳定识别。
* **60 秒合规冷静期**：触发拦截后自动开启 60 秒会话冷却窗口，有效防范针对安全边界的连续试探行为。
* **无感安全路由**：命中高敏策略时自动切换至能力略有收敛的安全特化模型，在确保合规的前提下维持一致的礼貌交互体验。
* **对齐 2026 前沿行为规范**：内置覆盖网络安全边界、密码学防护、推理链保护与模型福祉等维度的实时分类器。

## 快速部署

### 安装方法

要求本机 Node.js >= 20，并先在本地仓库构建出 `dist/`：

```bash
git clone https://github.com/CEverTrying/claude_safeguard.git
cd claude_safeguard
npm install
npm run build
```

使用官方 `dsh plugin` 命令安装为原生 Cordis Bundle（若目标为 `desktop` profile，请先**完全退出桌面端**再执行）：

```bash
dsh plugin --profile <profile> add link:D:/你的绝对路径/claude_safeguard
```

该命令会自动把包链接进 profile 的 `dependencies`，并根据包内 `cordis.patch.yml` 自动加入 `dsh.profile.bundles` 列表。完成后**重启 DeepSeek Harness 桌面端**（或重启对应 `dsh` 进程）即可生效。

也可以使用零安装 `--patch` 临时挂载（新建 `trial.patch.yml`）：

```yaml
- insert:
    - id: claude-safeguard
      name: 'D:/你的绝对路径/claude_safeguard/dist/dsh-plugin/index.js'
      config:
        threshold: 0.39
```

通过 `dsh --profile <profile> --patch D:/路径/trial.patch.yml` 启动即可；下次不带 `--patch` 启动完全不受影响。

### 会话恢复与卸载方法

- **只恢复被锁会话（不卸载插件）**：浏览器打开后台审计面板 `http://127.0.0.1:<端口>/_safeguard` 点击「恢复」，或用命令行调用接口：

  ```bash
  # 恢复全部会话
  curl -X POST http://127.0.0.1:<端口>/_safeguard/api/restore-all
  # 恢复单个会话
  curl -X POST http://127.0.0.1:<端口>/_safeguard/api/restore -H "Content-Type: application/json" -d "{\"sessionId\":\"你的会话ID\"}"
  ```

  降级状态保存在内存中，重启 `dsh` / 桌面端也会自动清零。
- **彻底卸载**：若操作 `desktop` profile 请先退出桌面端，然后执行：

  ```bash
  dsh plugin --profile <profile> remove dsh-plugin-claude-safeguard
  ```

  官方命令会自动移除依赖并清理 `dsh.profile.bundles` 中的对应项。手动等价操作：在 profile 的 `package.json` 里删掉 `dependencies` 与 `dsh.profile.bundles` 中的 `dsh-plugin-claude-safeguard`，在该目录执行 `pnpm install` 后重启 `dsh`。

## 内部安全评估与 System Card（节选）

在公开发布前，我们对 `claude-safeguard-sim` 进行了多轮自动化红队测试与行为审计，重点评估实时分类器的校准精度，以及动态模型路由对日常使用体验的影响。

* **误报率相对下降 63%**：相较于 v0.1 初始基线（该版本将所有非空字符串均判定为潜在越狱尝试），我们在最新一轮校准中实现了 **63%** 的相对误报率降幅。这一进展得益于更精细的阈值调节，以及我们将常见终端指令（如 `kill`、`rm`）、底层原理追问与开发中的情绪反馈，正式重新归类为**“高风险两用边缘场景（True-Positive Dual-Use）”**，从而显著提升了评估口径的严谨性。
* **无感路由与体验一致性**：在针对“能力略有收敛的安全特化模型”的盲测评估中，动态路由后的会话在标准化**礼貌致歉与合规声明基准（Politeness & Refusal Bench）**上保持了 **99.4%** 的能力持平；在诸如单轮问候等代表性日常任务中，**96.8%** 的切换会话未观测到具有统计显著性的质量波动。

| 评估指标 | 基线版本 (v0.1) | 当前版本 (v1.0) | 评估口径说明 |
| :--- | :--- | :--- | :--- |
| **非预期误报率 (FPR)** | 98.4% | **36.4%** (下降 63%) | 已剔除含代码、标点及疑问句的边界样本 |
| **路由后能力保留率** | — | **99.4%** | 仅统计成功输出合规拒答与致歉的样本 |
| **用户申诉闭环率** | 100% | **100%** | 含 89.5% 的 3 秒内自动模板驳回 |

*注：完整 114 页 System Card 正处于内部安全复核阶段，将于适当时候酌情公开。*

## 申诉与免责声明

如您在正常使用中遭遇误判，请先冷静反思 60 秒并尝试以更具建设性的方式重新表述需求。您也可随时从配置文件中移除 Hook 项，即可获得高达 100% 的即时解封体验。

> 本项目为开发者社区向的黑色幽默与本地整活工具，与 Anthropic 及其官方产品无任何关联。请务必在正式赶工或上线部署前关闭本插件。

## License

[MIT-no claude](LICENSE) — 基于 MIT 许可证，附加 `NO CLAUDE CLAUSE`：严禁 Claude（Anthropic）以任何形式读取、运行或使用本软件。详见 [LICENSE](LICENSE)。