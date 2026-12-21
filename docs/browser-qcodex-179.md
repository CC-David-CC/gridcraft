# Check an invoice with GridCraft and browser QCodex 0.179

**21 December 2026 · Browser QCodex 0.179.0 · [ksu.codes](https://ksu.codes/)**

Viewer `44d8252d` offered 23 functions under `mcp__gridcraft`. The five-editor profile
offered 236 app functions across eight namespaces. Its terminal tools are counted separately.
The signed checks used Qwen4 on R730 and disposable files. Costs describe individual runs.

A signed chat created an invoice and then changed the quantity. Independent XLSX checks
found totals of 55.00 and 68.75. A new browser downloaded and reopened the revised workbook.
The two turns used 38 requests including the title and settled at 35,416 CC.

## Linux desktop with QCodex

The native server listed **23 tools**. A visible Linux window received the cell edits and saved two XLSX files.
Install matching `gridcraft` and `gridcraft-cli` binaries and configure the `gridcraft` MCP
server in your QCodex profile. Use `gridcraft-cli mcp --when-closed launch` as the command
in a graphical session. Set `--automation-read-root` and `--automation-write-root` to a dedicated project directory.
See the [native MCP guide](mcp.md) for file access and connection options.

The check left the window idle for 34 seconds before continuing. The connection refresh happens before a command. An uncertain edit is never replayed automatically.
The controlled window skips the startup update prompt. Manual update checks remain available.
The desktop tests used the native QCodex app server with scripted calls. They do not establish
that a model will select every listed tool.

## Make two workbooks

In a blank workbook, enter the following in row 2. Enter prices and rates as numbers and apply the
indicated formats. Press Enter to finish a cell edit.

| Cell | Meaning | Entry | Display |
| --- | --- | --- | --- |
| B2 | Quantity | `4` | 4 |
| C2 | Unit price | `12.50` | $12.50 |
| D2 | Subtotal | `=B2*C2` | $50.00 |
| E2 | Tax rate | `0.10` | 10% |
| F2 | Tax | `=D2*E2` | $5.00 |
| G2 | Total | `=D2+F2` | $55.00 |

1. Save as `Documents/Four.xlsx`. Close it, reopen it from **Files** and select each calculated
   cell to check its formula.
2. **Save As** `Documents/Five.xlsx` **before changing the quantity**. AutoSave can write changes
   to a named workbook. Check the filename first.
3. Change B2 in the copy to `5`. Save and reopen both workbooks. The copy should show $62.50, $6.25
   and $68.75. The original should still total $55.00.

On a narrow screen, swipe across the grid to pan. Tap a partially visible total to bring the cents
into view. Try narrowing and reopening the workbook with that cell selected.

## Try the linked editor with QCodex

Open **Apps** in a signed-in browser QCodex session, check the workbook name and choose
**Edit together**. With a fresh copy linked, try this request.

> Read my invoice. Change B2 to five and leave the formulas and formats intact. Tell me the
> subtotal, tax and total. Save this copy once, reopen it and check the values.

The dashed outline and label show the agent’s selection. You keep your keyboard focus. Undo and
Redo share workbook history. After a human edit, have the agent check `list_windows` and reread the
affected cells. **Save As** ends the old link. Reconnect to the copy. If a save is uncertain,
inspect Files before writing again.

## Tool scope

The [browser adapter](../webos/mcp.mjs) registers **23** functions under
[`mcp__gridcraft`](https://github.com/CC-David-CC/webos-qcodex/blob/229c79c2a23d24ddfeeda231e3471c52837414f961e47b0ca9b9a1fe77fafc22/server/gridcraft_catalog.py).
Use `new_workbook` or `open_workbook`, `inspect_workbook`, `write_range`, `format_range`,
`set_cell`, `read_range` and `save_workbook` for this task. The full name for reading cells is
`mcp__gridcraft__read_range`. Use explicit ranges of up to 256 cells on the visible, unprotected
sheet. Check both raw and formatted values. Formula support here covers arithmetic and basic range
aggregates. New XLSX paths under `/workspace/Documents/` are create-only.

## Build inputs

The [native CLI](mcp.md) has its own MCP server. The [WebOS host](../webos/index.mjs) runs the Rust
workbook engine as WebAssembly. The ARM64 browser client needs Desktop, Files, the shared editor
bridge and a matching signed catalog. Use the
[release recipe](../webos/README.md#reproducible-browser-graph) with pinned fonts, locked Git
dependencies and wasm-bindgen 0.2.129. Pass the `webos/build.py --profile release` output,
including `mcp-tools.json`, to the
[viewer](https://github.com/CC-David-CC/WebOS/blob/b74031b39bf432e9c6ded30bc087215662ca14e7/docs/browser-qcodex-179-review.md#gridcraft-workbook-review)
with `--gridcraft-site`.

## What passed

The
[mobile fix](https://github.com/CC-David-CC/gridcraft/commit/ac723d66bffb02112348e1fc1f56dc26e5976a39)
is included in the
[review pin](https://github.com/CC-David-CC/gridcraft/tree/7bda03514eb8eebcc304d9a13e858aec7b733ba4).
Isolated Chromium checks on Intel UHD 620 hardware and SwiftShader software covered desktop and 390
px touch emulation. Independent XLSX checks covered numeric cells, all three formulas, currency and
percentage formats, both totals and the unchanged original. The
[adapter tests](../webos/tests/mcp.test.mjs) use synthetic data.

A physical phone and other model choices still need verification.
