# Carry memory service

Independent serial maintenance worker for submissions from `carry-memory` and authorized daily transcript scans.
DSH is started only for an actual maintenance batch, through its official ACP
profile. The worker reuses Carry's existing memory prompts, three rounds,
native finish tool and SQLite queue. It does not install a new DSH profile or
change the user's normal chat model.

## Setup and use

Requires Node 24+, a compatible DSH CLI, and the Carry memory source modules in
the sibling `dsh-plugin-carry` directory. From this directory, run
`pnpm install`. The default configuration is
`~/.carry-brain/maintenance.dsh.patch.yml` (or the selected brain root).

The configuration is a DSH patch list. The worker consumes the
`dsh-plugin-carry` row; other rows configure the official ACP child process.

```yaml
- id: dsh-plugin-carry
  config:
    memoryMaintenanceProvider: opencode-go
    memoryMaintenanceModel: deepseek-v4.1-flash
    # memoryMaintenanceCommand: D:/path/to/dsh.cmd
    # memoryMaintenancePermissionPreset: auto
    # memoryMaintenanceTimeoutMs: 240000
- id: llm-pi-ai
  config:
    providers:
      opencode-go:
        apiKeyEnv: OPENCODE_GO_API_KEY
```

The provider must advertise the configured exact model through ACP. Existing
DSH credentials are referenced through its native credential store; do not
put secret values in this file. The worker uses the configured DSH command (or
`CARRY_DSH_COMMAND`, or PATH's `dsh`) and requires the official ACP capability.
The default permission preset is DSH Auto review. A denied request that
requires human approval is cancelled in unattended operation.

```sh
# A one-shot drain, useful for isolated tests:
node bin/carry-memory-service.mjs --brain-root /path/to/test-root --config /path/to/config.yml --once
# Start the worker, polling for submissions:
node bin/carry-memory-service.mjs
# Submit using the sibling CLI:
carry-memory explicit "..." --workspace /absolute/project/path
carry-memory note "..." --no-project
# Request one manual scan with its own capacity:
carry-memory scan
carry-memory status <submission-id> --json
# Retry an admitted failed request when no other worker owns the root:
node bin/carry-memory-service.mjs --once --retry <submission-id>
```

Submission means durable receipt in the inbox, not successful maintenance.
The worker admits the original payload, processes one request at a time,
runs M1–M3 against a working copy, and publishes reviewed Markdown changes
only after the native finish result and readback. A durable publication plan
allows interrupted individual file replacements to be rolled forward before
new work; a file group is not an atomic snapshot for external readers.
Conflicting external changes stop publication rather than being overwritten.
The same root must have a single queue owner. **Do not run this worker against
a root still owned by a legacy DSH or Pi memory worker.** DSH and Pi Carry now submit their native explicit/note requests to this service, without opening its queue. The original user message, associated exchange, source identity and available images remain evidence; assistant notes are separate claims. Legacy queues must be checked before production takeover.

### Manual and daily transcript maintenance

A manual scan request uses the same authorized sources, selection, settled positions and publication workflow as a daily scan. Each scan aims for 20-30 MiB of decoded material when enough is available. A manual request has its own allocation and does not consume or postpone the daily automatic allocation. Set `memoryMaintenanceAutoScan.enabled: false` with configured sources to allow manual scans without scheduling automatic scans. Explicit/note submissions remain independent of scanning and do not mark the source conversation as scanned. Use `carry-memory status <submission-id>` to check a manual request. An unresolved range or source issue is reported as a failed attempt; frozen ranges remain available for subsequent scans. The command queues a request even while the service is stopped.

Configure the existing service's Carry row, for example:

```yaml
memoryMaintenanceAutoScan:
  time: '23:00'
  since: '2026-11-01'
  sources:
    - host: codex
      root: D:/authorized/codex
    - host: claude-code
      root: D:/authorized/claude/projects
    - host: dsh
      root: D:/authorized/dsh/sessions
```

These paths, time and start date are examples; use actual authorized absolute
roots. Omitting this object (or setting it to false) leaves the existing CLI
submission workflow enabled and disables transcript scanning. Each configured
source is read-only. The existing polling service attempts the local day's scan
at or after the configured time, prioritizes today then earlier days, and uses
a decoded material budget of 20-30 MiB (when enough readable material exists).
It prefers complete conversations and retains actual continuation positions.
A cautious screening pass selects material for the existing M1-M3 maintenance;
related conversations within a project may be reflected together, and authorized
settled history can be consulted as evidence without consuming new daily capacity.
Only verified skips and successfully completed maintenance settle ranges.
Source changes or missing attribution are reconciled or reported; unresolved
ranges are retained. The service uses the same existing SQLite queue and
publication recovery, and starts DSH ACP only for actual AI work.

Use an isolated root for verification. Before any production use, establish
exclusive ownership of the selected memory root, back up the existing memory
and queue, and check for unfinished native requests or existing native incremental
positions. The independent service refuses these legacy states rather than
guessing how to convert them. An older DSH or Pi Carry plugin may hold the queue lock even when automatic maintenance is disabled. Stop old writers before starting the service. The current DSH and Pi clients submit requests without opening the queue. Existing CLI explicit and note submissions continue through the service. If legacy completed requests exist, review deduplication before switching. Do not run a second writer or restore an older plugin against the active root.

The ACP child receives the native DSH System Prompt with Carry's existing
maintenance section, native Auto review, and the three existing stage
messages. The program binds each stage to the actual ACP session and prompt,
and checks the native completion receipt. If M3 ends normally without ever attempting the finish tool, one continuation in the same session is allowed. A failed or incomplete finish, or a second missing finish, leaves the request failed. M1 provides native read and glob only; M3 receives exact before/after file paths. Its file-tool guard keeps writes
inside the selected working memory scope, with no writes during M1. It is
not an operating-system sandbox or a replacement for native AI approval.

## Verification

```sh
pnpm test
# On a machine with compatible installed DSH, also set
# CARRY_TEST_DSH_COMMAND to the actual executable or .cmd wrapper.
# That test uses a fixed adapter, including the official Auto reviewer.
```

The integration test uses isolated synthetic data and no remote model. Live
provider validation must use an isolated root and synthetic input, not a
production memory directory. Temporary run directories are removed after
confirmed child termination; admitted source, request receipts and prepared
publication state are retained as durable service records.
