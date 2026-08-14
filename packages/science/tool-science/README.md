# dsh-tool-science

English | [中文](README.zh.md)

`@deepseek-ai/dsh-tool-science` is the model-facing Consumer for the durable Science Session domain and optional Host-local `ctx.scienceRuntime` provider.

## Configuration

`profileId` and `modeRevision` are required explicit strings.

`profileId` selects a Runtime allowlist profile, uses the Science durable safe-id grammar, and is at most 128 characters.

`modeRevision` is trimmed, non-empty, and at most 128 characters; it is recorded when a Science session first binds its mode.

## Behavior

The package registers `get_science_state`, `run_python`, and `run_r` with generic cards.

At the first real Science prompt assembly, it records a matching `science/mode-bound` value, asks `ctx.scienceRuntime` to bind the configured environment if none is durable, then replaces `science:environment` with the replayed durable context before request construction.

Diagnostic prompt assembly without an agent and turn signal performs no Host I/O.

The two run tools accept only non-empty source code and forward the exact agent session, tool call id, request-header sequence, and cancellation signal to the Runtime.

Each execution starts a fresh process; models persist reusable data through `SCIENCE_STATE_DIR` or `SCIENCE_ARTIFACT_DIR`.

Terminal run statuses are ordinary tool values; Runtime failures before a trustworthy terminal record reject the tool call.

## Model Experience

### Static guidance

#### What the model sees

The stable prompt section says every Python or R call is a fresh process, reusable state belongs in files, terminal failures are results to inspect, and `get_science_state` reports durable facts.

#### Token effect

Fixed text is included whenever this Consumer is registered in an agent scope.

#### KV Cache effect

Prefix-stable while the Consumer configuration and guidance text are unchanged.

### Environment context

#### What the model sees

`science:environment` shows replayed mode, environment, interpreter, safe failure reason, and one bounded latest-run summary; it omits source, streams, credentials, and Host scratch paths.

#### Token effect

The compact context changes only after a durable Science event.

#### KV Cache effect

Append-only request history can reuse the stable prefix; the current context is rebuilt from the exact Session projection.

### Tool schemas and results

#### What the model sees

[`get_science_state`, `run_python`, and `run_r`](../../../docs/tool-catalog.md#deepseek-aidsh-tool-science) read durable state or each accept one source string and return one terminal Runtime value with bounded stdout and stderr.

#### Token effect

Three fixed tool schemas are included while this Consumer is visible; run output is bounded by the Runtime capture policy.

#### KV Cache effect

Tool schemas are prefix-stable until Consumer registration changes; tool results append after the request prefix.

## Known Limitations and Deferred Work

- The shipped `science` preset composes this Consumer. Its Runtime remains explicit deployment configuration; the assembled transcript proves composition with a fake Runtime, not real Python/R acceptance.
- It does not save charts, publish Outcomes, manage environments or packages, maintain kernels, spawn directly, or provide network isolation.
