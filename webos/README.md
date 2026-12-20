# GridCraft document host

This entrypoint embeds the real Rust workbook editor in the existing Desktop. The
native workbook and its native commands remain authoritative. The JavaScript is
host integration, authorized by the WebOS integration task; it is not a second
spreadsheet implementation or a replacement standalone app.

`@webos/gridcraft` exports synchronous `mount`, returning `element`, `ready`,
`dispose`, `focus`, `inspect`, `execute`, `requestClose`, `lifecycle`, `fileBinding`,
`retry` and `checkpoint`. It takes the same public host inputs as PdfCraft. Desktop
owns resource activation, independent document windows, New/Open/Close and saved
layout. Accounts supplies caller authority; Storage supplies confirmed conditional
writes. `@webos/gridcraft/recovery` exports the versioned draft codec and public
Runtime journal/store construction.

The adapter requires exact instance/session/document/resource targets. Public
commands cannot manufacture native save acknowledgements, recovery adoption or
pause leases. The native coordination surface is for this trusted embedding
adapter; same-origin source ownership is not a security sandbox.

## Native persistence and recovery

The primary account document is XLSX. Save prepares native bytes with the pending
cell/formula edit committed through the existing domain. A native ticket retains
the exact workbook and saved baseline until durable confirmation. Later edits and
Undo/Redo remain in place. Save As adopts the confirmed full account path only
after acknowledgement. Failures retain the prior binding. Unknown outcomes retain
the pending ticket and block blind retries. Hosted AutoSave never writes directly
through the standalone filesystem engine. Backstage Browse and keyboard Save As
use the same native domain hook.

The existing native AutoSave switch controls account scheduling in hosted mode,
defaulting On for a new account profile and preserving an explicit saved Off. It
uses the public Runtime scheduler and the same conditional native Save. It starts after ten seconds of committed-edit inactivity, keeps a sixty-second
confirmed-write interval, and bounds continuous eligible editing to a two-minute
wait. Browser-local checkpoints continue independently. Unfinished native editors,
composition, dialogs, undo groups and close leases make background Save ineligible;
the native domain rechecks immediately before capture and never finishes a live
editor for a timer. Untitled/recovered-copy destinations never open timer dialogs.
An offline browser detected before native Save dispatch retries without attempting
a write. After dispatch, ordinary network errors never imply a safe retry. Only
the two verified current Storage allowance/queue rejection messages with
HTTP 429 qualify for exponential no-write retries (30 seconds through 15 minutes,
with jitter). Status alone, timeouts, uncertain writes and conflicts pause instead.
A manual confirmed Save/Save As resolves the pause and applies the same cooldown.
Automatic uploads share Runtime's two-write page limit; manual Save remains direct.

An unexpected reload of the same iframe is fenced by its original native Document
identity. Old async operations cannot acknowledge a replacement editor. The view
becomes explicitly unavailable and can close/reopen while retaining its earlier
browser-local journal; reload does not claim a newly saved native workbook.

A clean untouched blank workbook closes quietly and remains explicitly saveable.
Recovery snapshots the native XLSX workbook and pending cell/formula text without
committing the live draft or changing its Undo history. Recovery is a local
checkpoint, separate from an account save. It deliberately refuses protected
workbooks and unfinished text-box/macro editors, retaining the prior journal
checkpoint on failure. Restored work starts untrusted and dirty; changed saved
bases require Save As. Native Undo history, incomplete IME composition and every
advanced workbook feature are not promised by this schema. Schema version 1 is
bounded to 128 MiB. Encrypted account workbooks are explicitly unsupported.

Preferences and recent paths use only the supplied issuer/account profile. An
absent or invalid hosted profile disables preference persistence; standalone
origin-global preferences are never imported into an account. Uploaded account
font management is not implemented; the browser graph uses the explicit pinned
font set and the native workbook's existing formatting choices.

## Reproducible browser graph

Use a reviewed clean source commit after native quality gates. The original
workspace must be unavailable. Supply explicit self-contained local bare providers
for every Git fork in `Cargo.lock`, the clean fonts checkout pinned in
`craft-fonts.rev`, an external prepared Cargo home/cache and a new output path.
Do not fetch dependencies during the offline build or install into the source.

```sh
python3 webos/build.py --output /external/new-gridcraft-artifact \
  --target-dir /external/gridcraft-target --fonts /inputs/craft-fonts \
  --craft-libs-origin /inputs/craft-libs.git --egui-origin /inputs/egui.git \
  --winit-origin /inputs/winit.git --winprint-origin /inputs/winprint.git --jobs 8
```

The default `--profile development` builds the browser WASM without debug info
in `wasm32-unknown-unknown/debug`. To build the optimized browser graph, add
`--profile release` to the same command and choose a fresh output directory.
This passes `--release` to the browser build and reads
`wasm32-unknown-unknown/release/gridcraft-web.wasm`. The registry generator
continues to use the native development profile with debug info disabled.

Only the release build passes `--remove-name-section` to `wasm-bindgen`.
Removing the WASM name section reduces download size but can leave stack
traces with function indices instead of symbolic names. Development retains
the name section for debugging. The receipt records this choice in
`tools.buildConfiguration.removeNameSection`.

Release uses the checked-in Cargo manifest (optimization level 3, thin LTO,
16 codegen units, no debug info). The builder disables incremental compilation,
discards inherited Cargo profile overrides and rejects Cargo configuration
files with profile tables or includes. Use stable absolute mount paths when
repeating a build. The reviewed layout mounts source at `/src/gridcraft`,
fonts at `/fonts`, the target cache at `/target`, Cargo and Rustup homes at
`/cargo` and `/rustup`, and the build user’s home at `/home/build`. The builder
remaps source paths in both profiles.

Use `nightly-2026-11-16` and `wasm-bindgen 0.2.129` directly. No Trunk or
extra optimizer is required. Both profiles verify the provider commits in
`Cargo.lock`, build locked and offline, package one native WASM graph with
an external module loader and CSS, and copy notices. The builder records the
selected profile, source and packaging commits, tool versions, inputs and
file hashes in `component-build.json`. A release requires matching source and
packaging commits. The builder refuses source/cache/output collisions, a dirty
source, an existing output and an insufficient disk reserve. Account and
browser acceptance are separate checks.

The current lock pins `craft-web-host` and the other craft-libs packages to
`842aedc3b7fdd1500d095ba4fd62a7b60e8b04da` except for `craft-nightly` at
`1f6c3a21f85ed96f8fd4ddd5a959d4e1edbedb24`. Localization is compiled from
this repository. This browser graph has no external translation or model inputs.

## Format and provenance limits

XLSX is the first host workflow. CSV/TSV, XLS/XLSB/ODS, encryption and advanced
pass-through fidelity are not qualified account-edit formats. Native CSV/HTML/PDF
exports remain browser copies and cannot rebind or mark a document saved. Each
export's delivery/fidelity and browser printing require their own browser checks;
PDF printing is not claimed under the hosted CSP.

About, contributors, model credits and community links remain. The hosted graph
contains no restricted ArtCraft brand artwork. About describes this modified
build as based on GridCraft by the ArtCraft team and community. Source licences,
asset attribution and font notices accompany the graph.

## Qualification status

Source integration is in progress. Adapter tests use the actual Runtime scheduler and exercise synthetic native/Storage transport;
they do not qualify native XLSX fidelity. Native host tests cover delayed saves,
Undo/Redo, stale replies, unknown outcomes, native pause and pending formula
recovery, including a two-sheet/formula/style round trip. An initial native typecheck passed before the account-toggle follow-up. Current
native quality gates, actual compiled browser/account workflows and parent acceptance must run before
any integration commit/promotion. No deployment is authorized by this document.

Small checks need no installation:

```sh
WEBOS_RUNTIME_SOURCE=/inputs/runtime node --import ./webos/tests/register-runtime.mjs --experimental-vm-modules --test webos/tests/host-boundary.test.mjs
WEBOS_RUNTIME_SOURCE=/inputs/runtime node --import ./webos/tests/register-runtime.mjs --test webos/tests/drafts.test.mjs
PYTHONDONTWRITEBYTECODE=1 python3 webos/tests/test_build.py
```

## Linked workbook MCP

The application supplies `gridcraftServer(appServer, tools, api)` from
`webos/mcp.mjs`. The assembly registers this provider as `gridcraft`.
Native MCP uses local names such as `save_workbook`. Grouped clients use
`mcp__gridcraft` with that local name. A flat transport uses
`mcp__gridcraft__save_workbook`. The reviewed browser descriptors come from
the native registry, including its types, target fields and annotations.
Build the catalog from the checkout used for the workbook engine.

```sh
cargo run --locked --offline --quiet -p gridcraft-mcp --example webos_registry
```

The package builder writes this output to `mcp-tools.json`. The assembly must
supply the shared validator and writer bridge, including support for arrays
of allowed schema types and null cells. Register only the generated tools.
The existing generic chat review commands retain their confirmation flow.
Keyboard and menu commands keep their usual behavior.

| Existing review command | Native MCP equivalent |
| --- | --- |
| grid-read-cells | read_range |
| grid-set-cell | set_cell |
| grid-set-cells | write_range |
| grid-format-cells | format_range |
| grid-select-cells | select |
| grid-history | undo and redo |

The browser advertises all 23 registered desktop names. Browser arguments are
scoped to the linked sheet. Sort by column letters with an explicit header
flag and range. Filter exact values or clear a column in that filter range.
Tables support header rows and two styles. Charts support column, bar, line
and pie. The app's capability tests require a decision for each new tool.
The host and QCodex discover the generated descriptors automatically.

For `screenshot`, pass a new path such as `/workspace/Documents/Chart.png`.
The app captures the linked GridCraft view, checks the original sheet, binding,
revision and keyboard input, and verifies the Files digest and accepted
revision. Only the PNG path and dimensions go back to chat. Check Files if an
acknowledgment is lost. A second write cannot replace an existing PNG.

For native Linux multi-window testing, fetch the locked dependencies first
and run `tools/build-native-capture` with the pinned fonts and a fresh
`CARGO_TARGET_DIR`. Use both binaries in `native-capture/debug` under that
directory. The pinned eframe WGPU renderer skips screenshot callbacks in
immediate child windows. This build applies the small renderer fix to a
private source copy until the dependency can be updated. Ordinary Cargo
builds still have the renderer limitation. WebAssembly needs no renderer patch.

The terminal owns a link to one visible, unprotected sheet. A numeric target
identifies the linked desktop window only. Each instruction is checked
against the account session, workbook, sheet and revision at execution.
A human edit requires a fresh read before another change. The independent
selection has a dashed outline and a live text label. Neither moves keyboard
focus. Undo and redo share the workbook history. Explicit ranges accept up
to 256 cells. Formulas are limited to arithmetic and basic range aggregates.

Opening requires an exact XLSX path under `/workspace`. A new destination
uses a create-only write. An ordinary save uses the verified version. The
host checks the native save ticket, content digest and account receipt before
acknowledging the save. Save As retires the original link. When a result is
unknown, check Files and reopen the intended revision before any further edit.
Never automatically replay a mutation.

The in-tree tests use original synthetic cells and temporary grants. Run the
WebOS tests above including `webos/tests/mcp.test.mjs` and the native tests
with `cargo test --locked -p gridcraft-mcp`. A local test does not establish
signed gateway or live account compatibility.
