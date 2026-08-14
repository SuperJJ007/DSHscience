# dsh-tool-science

[English](README.md) | 中文

`@deepseek-ai/dsh-tool-science` 是持久 Science Session domain 与可选 Host-local `ctx.scienceRuntime` provider 的面向模型 Consumer。

## 配置

`profileId` 与 `modeRevision` 都是必填显式字符串。

`profileId` 选择 Runtime allowlist profile，使用 Science 持久 safe-id grammar，且最长 128 characters。

`modeRevision` 会被 trim，必须非空且最长 128 characters；Science session 首次绑定 mode 时会记录它。

## 行为

该 package 以 generic card 注册 `get_science_state`、`run_python` 与 `run_r`。

首次真实 Science prompt assembly 时，它记录匹配的 `science/mode-bound` value；若尚无 durable environment，则要求 `ctx.scienceRuntime` 绑定已配置 environment，然后在 request construction 前以 replayed durable context 替换 `science:environment`。

没有 agent 与 turn signal 的 diagnostic prompt assembly 不执行 Host I/O。

两个 run tool 只接受非空 source code，并把确切 agent session、tool call id、request-header sequence 与 cancellation signal 转交 Runtime。

每次 execution 都启动 fresh process；model 通过 `SCIENCE_STATE_DIR` 或 `SCIENCE_ARTIFACT_DIR` 持久化可复用数据。

terminal run status 是普通 tool value；trustworthy terminal record 之前的 Runtime failure 会拒绝 tool call。

## Model Experience

### Static guidance

#### What the model sees

稳定 prompt section 说明每个 Python 或 R call 都是 fresh process、可复用 state 应写入 file、terminal failure 是应检查的 result，以及 `get_science_state` 报告 durable fact。

#### Token effect

该 Consumer 注册在 agent scope 时会包含固定文本。

#### KV Cache effect

Consumer configuration 与 guidance text 不变时，前缀保持稳定。

### Environment context

#### What the model sees

`science:environment` 展示 replayed mode、environment、interpreter、安全 failure reason 与一个 bounded latest-run summary；不含 source、stream、credential 或 Host scratch path。

#### Token effect

该 compact context 只在 durable Science event 后改变。

#### KV Cache effect

append-only request history 可以复用稳定前缀；当前 context 从确切 Session projection 重建。

### Tool schemas and results

#### What the model sees

[`get_science_state`、`run_python` 与 `run_r`](../../../docs/tool-catalog.md#deepseek-aidsh-tool-science) 读取 durable state，或各接收一个 source string，并返回一个带 bounded stdout/stderr 的 terminal Runtime value。

#### Token effect

Consumer 可见时包含三个固定 tool schema；run output 受 Runtime capture policy 限制。

#### KV Cache effect

Consumer registration 不变时 tool schema 前缀稳定；tool result 追加在 request prefix 后。

## Known Limitations and Deferred Work

- 随包交付的 `science` preset 组合该 Consumer。其 Runtime 仍是显式 deployment configuration；assembled transcript 以 fake Runtime 证明 composition，不是 real Python/R acceptance。
- 它不保存 chart、发布 Outcome、管理 environment/package、维持 kernel、直接 spawn，或提供 network isolation。
