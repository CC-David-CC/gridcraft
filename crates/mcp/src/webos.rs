//! The linked editor reuses native tool validation and dispatch. The host owns
//! file identities and the window list. No filesystem or UI backend is exposed.
use gridcraft_engine::{Selection, Session};
use serde_json::{Value, json};

use crate::{Backend, call_tool, tool_definitions};

/// Only advertise operations supported on a single linked visible sheet.
pub fn catalog() -> Value {
    let mut tools = tool_definitions();
    tools.retain_mut(|t| {
        let description = match t["name"].as_str().unwrap_or_default() {
            "list_windows" => "List the linked GridCraft window only. Refresh after changing links.",
            "new_workbook" => "Create a blank workbook and link its window.",
            "open_workbook" => "Open an existing XLSX file at its exact /workspace path and link its window.",
            "save_workbook" => "Save the linked workbook in place or create a new XLSX under /workspace. Reconnect after Save As.",
            "agent_folders" => "The WebOS Files root is /workspace.",
            "list_commands" => "List commands available on the linked GridCraft cursor.",
            "execute_command" => "Run a command returned by list_commands with explicit cell or range parameters on this sheet.",
            "inspect_workbook" => "Inspect the linked sheet, agent selection, workbook identity and undo/redo availability.",
            "read_range" => "Read up to 256 cells in an explicit A1 rectangle on the linked sheet. Request formulas or formatted values.",
            "write_range" => "Enter an exact rectangle of up to 256 values or formulas on the linked sheet. Give a full range or the top-left cell.",
            "format_range" => "Apply bold, italic, underline or a supported numberFormat to a rectangle on the linked sheet.",
            "select" => "Set the agent selection on this sheet. The keyboard selection stays independent.",
            "undo" | "redo" => "Move one step in the workbook history shared with the keyboard user.",
            "list_functions" => "Look up spreadsheet functions with a search or category.",
            "get_cell" => "Read one explicit A1 cell on the linked sheet.",
            "set_cell" => "Set one explicit A1 cell on this sheet to a number, boolean, short text or supported formula.",
            "evaluate_formula" => "Evaluate same-sheet arithmetic or SUM, AVERAGE, MIN, MAX or COUNT on one rectangle.",
            "sort_range" => "Sort an explicit rectangle by column letters. Use A for ascending or B desc for descending.",
            "filter" => {
                "Filter a rectangle including its header by column letter. Provide values or clear:true. Use the existing filter range when present."
            }
            "create_table" => "Create a table from a rectangle with a header row.",
            "insert_chart" => "Insert a chart from a rectangle with headers on the linked sheet.",
            "screenshot" => "Save a PNG of the linked GridCraft view to a new /workspace path. Never overwrites an existing file.",
            _ => return false,
        };
        t["description"] = json!(description);
        if t["name"] == "read_range" {
            t["inputSchema"]["required"] = json!(["range"]);
        }
        if t["name"] == "format_range"
            && let Some(props) = t["inputSchema"]["properties"].as_object_mut()
        {
            props.retain(|k, _| matches!(k.as_str(), "range" | "bold" | "italic" | "underline" | "numberFormat" | "doc" | "window"));
        }
        if t["name"] == "new_workbook" {
            t["inputSchema"]["properties"] = json!({});
        }
        let png = t["name"] == "screenshot";
        match t["name"].as_str() {
            Some("sort_range") => {
                t["inputSchema"]["required"] = json!(["range", "keys", "header"]);
                t["inputSchema"]["properties"]["keys"]["items"] =
                    json!({"type":"string","description":"Column letter with optional asc or desc suffix, e.g. B desc"});
            }
            Some("filter") => {
                t["inputSchema"]["required"] = json!(["range", "column"]);
                if let Some(props) = t["inputSchema"]["properties"].as_object_mut() {
                    props.remove("custom");
                    props.remove("top");
                }
            }
            Some("create_table") => {
                t["inputSchema"]["properties"]["header"]["enum"] = json!([true]);
                t["inputSchema"]["properties"]["style"]["enum"] = json!(["TableStyleLight9", "TableStyleMedium2"]);
            }
            Some("insert_chart") => {
                t["inputSchema"]["properties"]["type"]["enum"] = json!(["column", "bar", "line", "pie"]);
                if let Some(props) = t["inputSchema"]["properties"].as_object_mut() {
                    props.remove("subtype");
                }
            }
            _ => {}
        }
        let props = &mut t["inputSchema"]["properties"];
        if let Some(range) = props.get_mut("range") {
            range["description"] = json!("Explicit A1 rectangle on this visible sheet, up to 256 cells. No sheet prefix.");
        }
        if let Some(cell) = props.get_mut("cell") {
            cell["description"] = json!("A1 cell on this sheet, without a sheet prefix.");
        }
        if let Some(steps) = props.get_mut("steps") {
            steps["enum"] = json!([1]);
        }
        if let Some(format) = props.get_mut("numberFormat") {
            format["enum"] = json!(["General", "0", "0.00", "0%", "0.00%", "#,##0.00", "\"$\"#,##0.00", "$#,##0.00"]);
        }
        if let Some(path) = props.get_mut("path") {
            path["description"] = json!(if png { "New /workspace path ending in .png." } else { "Exact /workspace path to an XLSX account file." });
        }
        true
    });
    Value::Array(tools)
}

fn supported(command: &str) -> bool {
    matches!(
        command,
        "document.inspect"
            | "sheet.read"
            | "selection.set"
            | "range.setValues"
            | "cell.set"
            | "cell.get"
            | "home.bold"
            | "home.italic"
            | "home.underline"
            | "home.numberFormat"
            | "edit.undo"
            | "edit.redo"
            | "formulas.functions"
            | "formulas.evaluate"
    )
}

/// One instance per frame. The host verifies its single-use grant at the
/// synchronous commit point, after checking the current document and revision.
#[derive(Default)]
pub struct Writer {
    owner: String,
    selection: Selection,
}

impl Writer {
    /// The grid paints this independently of the human range.
    pub fn selection(&self) -> &Selection {
        &self.selection
    }

    /// A late teardown cannot remove the next linked cursor.
    pub fn release(&mut self, owner: &str) -> bool {
        if self.owner != owner || owner.is_empty() {
            return false;
        }
        *self = Self::default();
        true
    }

    /// Never save a human selection in the agent cursor, even on an error.
    pub fn apply(&mut self, session: &mut Session, owner: &str, name: &str, args: &Value) -> Result<Value, String> {
        if owner.is_empty() || args.get("doc").is_some() || args.get("window").is_some() {
            return Err("Invalid writer target.".into());
        }
        if !matches!(
            name,
            "list_commands"
                | "execute_command"
                | "inspect_workbook"
                | "read_range"
                | "write_range"
                | "set_cell"
                | "get_cell"
                | "evaluate_formula"
                | "select"
                | "format_range"
                | "undo"
                | "redo"
                | "sort_range"
                | "filter"
                | "insert_chart"
                | "create_table"
                | "list_functions"
        ) {
            return Err("Unsupported linked tool.".into());
        }
        if self.owner != owner {
            self.owner = owner.to_owned();
            self.selection = Selection::default();
        }
        if name == "filter" {
            let state = session.run("document.inspect", json!({}))?;
            let index = state["activeSheet"].as_u64().ok_or("No active sheet.")? as usize;
            if let Some(range) = state["sheets"][index]["autofilter"].as_str()
                && !range.is_empty()
                && range != args["range"]
            {
                return Err("Select the current filter range.".into());
            }
        }
        let doc = session.active_mut().ok_or("Workbook closed.")?;
        let human = std::mem::replace(&mut doc.selection, self.selection.clone());
        let saved = doc.sheet_selections.clone();
        let result = call_tool(&mut Linked(session, name), name, args).to_value();
        let doc = session.active_mut().ok_or("Workbook closed.")?;
        self.selection = std::mem::replace(&mut doc.selection, human);
        doc.sheet_selections = saved;
        Ok(result)
    }
}

struct Linked<'a>(&'a mut Session, &'a str);

impl Backend for Linked<'_> {
    fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        if method == "engine.commands" {
            let q = params["search"].as_str().unwrap_or_default().to_ascii_lowercase();
            return Ok(Value::Array(
                self.0
                    .commands()
                    .into_iter()
                    .filter(|c| supported(c.id) && (c.id.to_ascii_lowercase().contains(&q) || c.label.to_ascii_lowercase().contains(&q)))
                    .map(|c| serde_json::to_value(c).unwrap_or_default())
                    .collect(),
            ));
        }
        let (id, p) = if method == "engine.execute" {
            (params["command"].as_str().unwrap_or_default(), params["params"].clone())
        } else {
            (method, params.clone())
        };
        // The reviewed tools enter via native validation. Do not widen execute_command.
        let dedicated = matches!(
            (self.1, id),
            ("filter", "data.filterBy") | ("sort_range", "data.sort") | ("insert_chart", "insert.chart") | ("create_table", "insert.table")
        );
        if (!supported(id) && !dedicated) || p.get("window").is_some() || p.get("doc").is_some() {
            return Err("Unsupported command for a linked sheet.".into());
        }
        let result = self.0.run(id, p)?;
        if id == "document.inspect" {
            let index = result["activeSheet"].as_u64().ok_or("No active sheet.")? as usize;
            let sheet = &result["sheets"][index];
            return Ok(json!({"activeSheet":index,"sheet":sheet["name"],"usedRange":sheet["usedRange"],
                "selection":result["selection"],"activeCell":result["activeCell"],"canUndo":result["undo"].as_array().is_some_and(|a|!a.is_empty()),
                "canRedo":result["redo"].as_array().is_some_and(|a|!a.is_empty())}));
        }
        Ok(result)
    }
    fn has_ui(&self) -> bool {
        false
    }
    fn describe(&self) -> String {
        "Linked GridCraft workbook".into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_registry_is_the_only_browser_source() {
        let native = tool_definitions();
        let browser = catalog();
        let tools = browser.as_array().expect("catalog");
        assert_eq!(tools.len(), native.len());
        for tool in tools {
            let original = native.iter().find(|t| t["name"] == tool["name"]).expect("registered");
            let properties = &original["inputSchema"]["properties"];
            for key in tool["inputSchema"]["properties"].as_object().expect("schema").keys() {
                assert!(properties.get(key).is_some());
            }
        }
    }

    #[test]
    fn cursor_and_scope_across_shared_history() {
        let mut session = Session::new();
        session.new_workbook();
        session.run("selection.set", json!({"range":"H4"})).expect("keyboard");
        let mut writer = Writer::default();
        for (name, args) in
            [("select", json!({"range":"B2"})), ("set_cell", json!({"cell":"B2","input":5})), ("undo", json!({})), ("redo", json!({}))]
        {
            let response = writer.apply(&mut session, "one", name, &args).expect("dispatch");
            assert_eq!(response["isError"], false, "{response}");
            assert_eq!(session.active().expect("open").selection.a1(), "H4");
            assert_eq!(writer.selection().a1(), "B2");
        }
        let bad = json!({"command":"file.new"});
        assert_eq!(writer.apply(&mut session, "one", "execute_command", &bad).expect("refused")["isError"], true);
        assert!(writer.apply(&mut session, "one", "get_cell", &json!({"cell":"A1","doc":1})).is_err());
        assert!(writer.apply(&mut session, "one", "unregistered", &json!({})).is_err());
        assert_eq!(session.active().expect("open").selection.a1(), "H4");
        assert!(!writer.release("old"));
        assert_eq!(writer.selection().a1(), "B2");
        assert!(writer.release("one"));
        assert_eq!(writer.selection().a1(), "A1");
    }
}
