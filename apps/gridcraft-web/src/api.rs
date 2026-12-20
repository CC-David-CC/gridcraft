//! `window.gridcraft`: the page command API (`craft-web-api`, storytold/craft-libs#413) over the
//! app's own control channel, the one the desktop control server drives (`docs/control-protocol.md`).
//!
//! The crate owns the JavaScript side (`request`, `execute`, `commands`, `docInspect`, `uiInspect`,
//! `screenshot`, as promises with a timeout). This module is GridCraft's part: a [`Request`] that
//! queues a [`ControlRequest`] for the app, which answers it on its next frame, and waits for the
//! reply. A call the page gave up on is released ([`Pending`]), so the app skips it if it has not started it, instead of
//! applying a command the page was told had failed.

use std::sync::Arc;
use std::sync::atomic::AtomicU8;
use std::sync::mpsc::{Receiver, TryRecvError};

use gridcraft_ui_egui::ControlRequest;
use serde_json::{Value, json};

/// How often a waiting call looks for the app's reply, in milliseconds (about a frame).
#[cfg(target_arch = "wasm32")]
const POLL_MS: i32 = 16;

/// A queued control request whose reply has not arrived. Dropping it before the reply (the page's
/// timeout fired, or the call was abandoned) releases the request: the app skips it if it has not started it (one it has taken still finishes).
struct Pending {
    reply: Receiver<Value>,
    state: Arc<AtomicU8>,
    answered: bool,
}

impl Pending {
    /// `Some` once the app has answered or gone away; `None` while the request is still waiting.
    fn poll(&mut self) -> Option<Value> {
        match self.reply.try_recv() {
            Ok(reply) => {
                self.answered = true;
                Some(reply)
            }
            Err(TryRecvError::Empty) => None,
            Err(TryRecvError::Disconnected) => {
                self.answered = true;
                Some(json!({"ok": false, "error": "the app dropped the request"}))
            }
        }
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        if !self.answered {
            ControlRequest::abandon(&self.state);
        }
    }
}

#[cfg(target_arch = "wasm32")]
pub use web::install;

#[cfg(target_arch = "wasm32")]
mod web {
    use std::rc::Rc;
    use std::sync::mpsc::channel;

    use craft_web_api::methods::Methods;
    use craft_web_api::page::{PageApi, Request};
    use gridcraft_ui_egui::{ControlRequest, SheetApp};
    use serde_json::json;
    use wasm_bindgen_futures::JsFuture;

    use super::{POLL_MS, Pending};

    /// The app id in `window.<app>`.
    const APP: &str = "gridcraft";

    /// Give the app its control queue and put `window.gridcraft` on the page. An existing
    /// `window.gridcraft` keeps the functions it already has.
    pub fn install(app: &mut SheetApp, ctx: egui::Context) -> super::WriterQueue {
        let (writer, pending_writer) = channel::<ControlRequest>();
        let (queue, requests) = channel::<ControlRequest>();
        app.control_rx = Some(requests);
        let request: Request = Rc::new(move |method, params| {
            let (control, reply) = ControlRequest::new(method, params);
            let mut pending = Pending { reply, state: control.state.clone(), answered: false };
            let channel = if control.method == "webos.gridcraft" { &writer } else { &queue };
            if channel.send(control).is_err() {
                pending.answered = true;
                return Box::pin(async { json!({"ok": false, "error": "the app is not running"}) });
            }
            ctx.request_repaint();
            Box::pin(async move {
                loop {
                    if let Some(reply) = pending.poll() {
                        return reply;
                    }
                    sleep(POLL_MS).await;
                }
            })
        });
        if let Err(e) = Rc::new(PageApi::new(APP, Methods::default(), request)).install() {
            log::warn!("couldn't install window.{APP}: {e:?}");
        }
        super::WriterQueue { pending: pending_writer, cursor: Default::default() }
    }

    async fn sleep(ms: i32) {
        let promise = js_sys::Promise::new(&mut |resolve, _| {
            if let Some(window) = web_sys::window() {
                let _ = window.set_timeout_with_callback_and_timeout_and_arguments_0(&resolve, ms);
            }
        });
        let _ = JsFuture::from(promise).await;
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::Ordering;

    use super::*;

    /// `ControlRequest`'s `state` values (`gridcraft_ui_egui::control`): the app has started it, or its
    /// sender gave up.
    const TAKEN: u8 = 1;
    const ABANDONED: u8 = 2;

    fn pending() -> (Pending, ControlRequest) {
        let (control, reply) = ControlRequest::new("document.inspect", json!({}));
        (Pending { reply, state: control.state.clone(), answered: false }, control)
    }

    #[test]
    fn a_call_the_page_gave_up_on_is_released_so_the_app_skips_it() {
        let (waiting, control) = pending();
        drop(waiting);
        assert_eq!(control.state.load(Ordering::SeqCst), ABANDONED);
        assert!(!control.take(), "the app must not run a request the page was told had failed");
    }

    #[test]
    fn an_answered_call_is_not_released() {
        let (mut waiting, control) = pending();
        assert!(control.take());
        control.reply.send(json!({"ok": true, "result": 1})).unwrap_or_default();
        assert_eq!(waiting.poll(), Some(json!({"ok": true, "result": 1})));
        drop(waiting);
        assert_eq!(control.state.load(Ordering::SeqCst), TAKEN);
    }

    #[test]
    fn a_request_the_app_never_runs_waits_until_it_is_dropped() {
        let (mut waiting, control) = pending();
        assert_eq!(waiting.poll(), None);
        drop(control);
        assert_eq!(waiting.poll().and_then(|r| r["ok"].as_bool()), Some(false), "the app went away");
    }
}

/// The page can abandon a pending request. Acquire the registered grant only
/// at the frame that will execute it, with no await between check and command.
#[cfg(target_arch = "wasm32")]
pub struct WriterQueue {
    pending: Receiver<ControlRequest>,
    cursor: gridcraft_mcp::webos::Writer,
}

#[cfg(target_arch = "wasm32")]
impl WriterQueue {
    pub fn poll(&mut self, app: &mut gridcraft_ui_egui::SheetApp, ctx: &egui::Context) {
        while let Ok(req) = self.pending.try_recv() {
            if !req.take() {
                continue;
            }
            let result = match self.commit(app, &req.params) {
                Ok(result) => json!({"ok":true,"result":result}),
                Err(error) => json!({"ok":false,"error":error}),
            };
            let _ = req.reply.send(result);
            ctx.request_repaint();
        }
    }

    fn commit(&mut self, app: &mut gridcraft_ui_egui::SheetApp, params: &Value) -> Result<Value, String> {
        use wasm_bindgen::{JsCast, JsValue};
        if let Some(owner) = params["release"].as_str() {
            if self.cursor.release(owner) {
                app.grid.agent_selection = None;
            }
            return Ok(Value::Null);
        }
        let encoded = params["instruction"].as_str().filter(|s| s.len() <= 32768).ok_or("Missing instruction.")?;
        let packet: Value = serde_json::from_str(encoded).map_err(|_| "Invalid instruction.")?;
        let owner = packet["owner"].as_str().ok_or("Writer missing.")?;
        let state = app.host_state();
        let active = &state["hostDocumentState"]["documents"][0];
        let doc = app.session.active().ok_or("Workbook closed.")?;
        let index = doc.wb.active_sheet();
        let sheet = doc.wb.sheet(index).ok_or("Sheet closed.")?;
        if state["hostOwnsDocuments"] != true
            || active["autosaveEligible"] != true
            || active["id"] != packet["documentId"]
            || active["revision"] != packet["revision"]
            || packet["sheetIndex"] != index
            || packet["sheet"] != sheet.name.as_str()
            || sheet.is_protected()
            || format!("{:?}", sheet.visibility) != "Visible"
        {
            return Err("Workbook or sheet changed.".into());
        }
        let win = web_sys::window().ok_or("Window closed.")?;
        let gate = js_sys::Reflect::get(&win, &JsValue::from_str("__webosGridGrant"))
            .ok()
            .and_then(|f| f.dyn_into::<js_sys::Function>().ok())
            .ok_or("Writer closed.")?;
        if gate.call1(&JsValue::UNDEFINED, &JsValue::from_str(encoded)).ok().and_then(|r| r.as_bool()) != Some(true) {
            return Err("Expired GridCraft request.".into());
        }
        let name = packet["name"].as_str().ok_or("Missing tool.")?;
        let args = &packet["arguments"];
        if name == "screenshot" {
            // The host requests pixels only after the current frame consumed the grant.
            return Ok(json!({"capture":true}));
        }
        if name == "save_workbook" {
            let path = args["path"].as_str().ok_or("Choose an XLSX file.")?;
            return app.run(if doc.path.as_deref() == Some(path) { "file.save" } else { "file.saveAs" }, json!({"path":path}));
        }
        let key = (doc.uid, index, sheet.name.to_string());
        let response = self.cursor.apply(&mut app.session, owner, name, args)?;
        if response["isError"] == false && (matches!(name, "select" | "filter") || (name == "execute_command" && args["command"] == "selection.set"))
        {
            app.grid.agent_selection = Some((key.0, key.1, key.2, self.cursor.selection().current()));
        }
        Ok(response)
    }
}
