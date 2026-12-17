//! IME composition at the grid level.
//!
//! With a CJK input method, the first keystroke of a composition must reach the input method,
//! not be written straight into the cell as raw text. The grid publishes `PlatformOutput::ime`
//! on every frame it owns keyboard input, so the OS delivers `ImeEvent`s; a `Commit` opens the
//! in-cell editor with the finished text. Plain ASCII keeps using `Event::Text` (no regression).

use egui::{Event, ImeEvent};
use gridcraft_engine::Session;
use gridcraft_engine::core::CellRef;
use gridcraft_ui_egui::SheetApp;
use serde_json::json;

type Harness = egui_kittest::Harness<'static, SheetApp>;

/// A warmed harness over `session`, with the grid holding keyboard input on the active cell.
///
/// The suite pins a font set with no Han face, so the harness draws tofu for the CJK commit
/// text: these tests check input routing, not glyph coverage.
fn fixture_with(session: Session) -> Harness {
    let builder = crate::common::builder().allow_missing_glyphs().with_size(egui::vec2(1200.0, 800.0));
    crate::common::harness_with(builder, crate::common::app(session), 4)
}

/// A warmed harness over a blank workbook, with the grid holding keyboard input on `A1`.
fn fixture() -> Harness {
    fixture_with(crate::support::blank_session())
}

/// A protected sheet with `active` selected, optionally unlocking one cell first.
fn protected_session(active: &str, unlock: Option<&str>) -> Session {
    let mut s = Session::new();
    s.new_workbook();
    if let Some(cell) = unlock {
        s.execute("home.formatCells", json!({"range": cell, "style": {"protection": {"locked": false}}})).unwrap();
    }
    s.execute("review.protectSheet", json!({})).unwrap();
    s.execute("selection.set", json!({"cell": active})).unwrap();
    s
}

/// The text the in-cell editor currently holds, or `None` when no editor is open.
fn editor_text(h: &Harness) -> Option<String> {
    h.state().editor.as_ref().map(|ed| ed.text.clone())
}

/// The grid must request IME on every frame it owns keyboard input: winit applies
/// `set_ime_allowed` at the end of the frame, so requesting it in response to the first key is
/// already too late. The commit tests below only exercise the event handler and would still
/// pass with `request_grid_ime` removed, so this asserts the actual fix.
#[test]
fn grid_publishes_ime_request_before_the_first_keystroke() {
    let mut h = fixture();
    h.run_steps(1);
    let ime = h.output().platform_output.ime.as_ref().expect("the focused grid must request IME");
    assert!(matches!(ime.purpose, egui::IMEPurpose::Normal), "cell text is ordinary input");
    assert!(ime.rect.width() > 0.0 && ime.rect.height() > 0.0, "the IME rect must cover the active cell");
    assert_eq!(ime.cursor_rect.min, ime.rect.min, "the caret sits at the cell's start");
    assert!(ime.context_generation > 0, "egui 0.37 needs a non-zero IME context generation");
}

/// When a dialog takes the keyboard, `PlatformOutput` must stop advertising a grid IME owner.
/// The output is rebuilt each frame, so an early return is what turns IME off.
#[test]
fn grid_withholds_ime_request_when_it_does_not_own_keyboard_input() {
    let mut h = fixture();
    h.state_mut().message = Some(("GridCraft".into(), "busy".into()));
    h.run_steps(1);
    assert!(h.output().platform_output.ime.is_none(), "a message dialog must take IME ownership away from the grid");
}

/// A locked cell on a protected sheet cannot be edited, so inviting a composition there would
/// only produce text that `SheetApp::begin_edit` discards.
#[test]
fn locked_cell_on_a_protected_sheet_does_not_request_ime() {
    let mut h = fixture_with(protected_session("A1", None));
    h.run_steps(1);
    assert!(h.output().platform_output.ime.is_none(), "a composition on a locked cell is always refused");
}

/// The protection guard must not disable IME for cells that are still editable.
#[test]
fn unlocked_cell_on_a_protected_sheet_still_requests_ime() {
    let mut h = fixture_with(protected_session("C2", Some("C2")));
    h.run_steps(1);
    assert!(h.output().platform_output.ime.is_some(), "unlocked cells stay editable on a protected sheet");
}

/// `IMEOutput::rect` is in screen coordinates, while `Geo::cell_rect` is in logical ones; on a
/// right-to-left sheet the two differ, and the candidate window must follow the drawn cell.
#[test]
fn right_to_left_sheet_publishes_mirrored_ime_rects() {
    let mut s = Session::new();
    s.new_workbook();
    s.execute("view.rightToLeft", json!({"on": true})).unwrap();
    s.execute("selection.set", json!({"cell": "B2"})).unwrap();
    let mut h = fixture_with(s);
    h.run_steps(1);

    let geo = h.state().grid.geo.clone().expect("the grid has been drawn");
    let sheet = h.state().session.active().unwrap().wb.active().unwrap();
    let logical = geo.cell_rect(sheet, CellRef::parse("B2").unwrap());
    let expected = geo.mirror_rect(logical);
    assert!(geo.rtl, "the fixture must be right-to-left");
    assert!((expected.min.x - logical.min.x).abs() > 1.0, "the fixture must distinguish mirrored from logical x");

    let ime = h.output().platform_output.ime.as_ref().expect("the focused grid must request IME");
    assert!((ime.rect.min.x - expected.min.x).abs() < 0.01, "IME rect must use screen coordinates: got {:?}, expected {:?}", ime.rect, expected);
    assert!((ime.rect.max.x - expected.max.x).abs() < 0.01, "IME rect must use screen coordinates: got {:?}, expected {:?}", ime.rect, expected);
    assert!((ime.cursor_rect.min.x - ime.rect.min.x).abs() < 0.01, "the caret must sit at the mirrored cell's start");
}

/// A committed composition opens the editor with its text and leaves the caret after it.
#[test]
fn ime_commit_opens_editor_with_committed_text() {
    let mut h = fixture();
    h.input_mut().events.push(Event::Ime(ImeEvent::Commit("张".into())));
    h.run_steps(2);
    let ed = h.state().editor.as_ref().expect("an IME commit must open the in-cell editor");
    assert_eq!(ed.text, "张", "the committed text should seed the editor");
    assert_eq!(ed.caret, ed.text.chars().count(), "the caret should sit after the committed text");
}

/// A preedit is not text yet: it must not open the editor on its own, only the commit does.
#[test]
fn ime_preedit_does_not_seed_editor() {
    let mut h = fixture();
    h.input_mut().events.push(Event::Ime(ImeEvent::Preedit { text: "zh".into(), active_range_chars: Some(0..2) }));
    h.run_steps(2);
    assert!(h.state().editor.is_none(), "a preedit must not seed the editor on its own");
    h.input_mut().events.push(Event::Ime(ImeEvent::Commit("张".into())));
    h.run_steps(2);
    assert_eq!(editor_text(&h).as_deref(), Some("张"), "the commit after a preedit opens the editor");
}

/// Plain ASCII never composes, so `Event::Text` still seeds the editor exactly as before.
#[test]
fn ascii_text_still_seeds_editor_no_regression() {
    let mut h = fixture();
    h.input_mut().events.push(Event::Text("abc".into()));
    h.run_steps(2);
    assert_eq!(editor_text(&h).as_deref(), Some("abc"), "ASCII typing must still seed the editor");
}

fn key(key: egui::Key, pressed: bool) -> Event {
    Event::Key { key, physical_key: Some(key), pressed, repeat: false, modifiers: egui::Modifiers::NONE }
}

/// A slow repaint can deliver a whole word as separate key and text events before the
/// in-cell editor first gets focus. Pressing Enter in that frame still commits the whole word.
#[test]
fn split_typing_and_enter_commit_once_in_the_manually_selected_cell() {
    use egui::Key;
    let mut h = fixture();
    h.key_press(Key::ArrowRight);
    h.run_steps(2);
    assert_eq!(h.state().session.active().unwrap().selection.active, CellRef::new(0, 1));
    let events = &mut h.input_mut().events;
    for (letter, text) in [(Key::O, "O"), (Key::R, "r"), (Key::A, "a"), (Key::N, "n"), (Key::G, "g"), (Key::E, "e")] {
        events.extend([key(letter, true), Event::Text(text.into()), key(letter, false)]);
    }
    events.extend([key(Key::Enter, true), key(Key::Enter, false)]);
    h.run_steps(2);
    assert!(h.state().editor.is_none());
    assert_eq!(h.state_mut().run("cell.get", json!({"cell": "B1"})).unwrap()["text"], "Orange");
    assert_eq!(h.state_mut().run("cell.get", json!({"cell": "A1"})).unwrap()["type"], "empty");
    h.state_mut().run("edit.undo", json!({})).unwrap();
    assert_eq!(h.state_mut().run("cell.get", json!({"cell": "B1"})).unwrap()["type"], "empty");
}

#[test]
fn split_typing_preserves_spaces_and_caret_without_duplicating_the_next_frame() {
    let mut h = fixture();
    h.input_mut().events.extend([Event::Text("A".into()), Event::Text(" ".into()), Event::Text("B".into())]);
    h.run_steps(2);
    assert_eq!(editor_text(&h).as_deref(), Some("A B"));
    h.input_mut().events.push(Event::Text("C".into()));
    h.run_steps(2);
    assert_eq!(editor_text(&h).as_deref(), Some("A BC"));
}

#[test]
fn composed_text_and_following_typing_share_a_frame_without_inserting_the_preedit() {
    let mut h = fixture();
    h.input_mut().events.extend([
        Event::Ime(ImeEvent::Preedit { text: "zh".into(), active_range_chars: None }),
        Event::Ime(ImeEvent::Commit("张".into())),
        Event::Text("!".into()),
    ]);
    h.run_steps(2);
    let ed = h.state().editor.as_ref().unwrap();
    assert_eq!(ed.text, "张!");
    assert_eq!(ed.caret, ed.text.chars().count());
}

#[test]
fn batched_typing_never_starts_an_edit_on_a_protected_cell() {
    let mut h = fixture_with(protected_session("A1", None));
    h.input_mut().events.extend([Event::Text("a".into()), Event::Text("b".into())]);
    h.run_steps(2);
    assert!(h.state().editor.is_none());
    assert!(h.state().message.is_some());
}

fn type_and_commit(h: &mut Harness, text: &str, end: egui::Key) {
    let events = &mut h.input_mut().events;
    events.extend(text.chars().map(|c| Event::Text(c.to_string())));
    events.extend([key(end, true), key(end, false)]);
}

#[test]
fn burst_numbers_and_formula_keep_all_characters() {
    let mut h = fixture();
    type_and_commit(&mut h, "123456", egui::Key::Enter);
    h.run_steps(3);
    type_and_commit(&mut h, "=A1+27", egui::Key::Enter);
    h.run_steps(3);
    let read = h.state_mut().run("sheet.read", json!({"range":"A1:A2", "formatted":true})).unwrap();
    assert_eq!(read["values"], json!([["123456"], ["123483"]]));
}

#[test]
fn burst_tab_and_enter_edit_successive_cells() {
    let mut h = fixture();
    type_and_commit(&mut h, "Apple", egui::Key::Tab);
    type_and_commit(&mut h, "123", egui::Key::Enter);
    h.run_steps(6);
    let read = h.state_mut().run("sheet.read", json!({"range":"A1:B1", "formatted":true})).unwrap();
    assert_eq!(read["values"], json!([["Apple", "123"]]));
}

#[test]
fn burst_backspace_corrects_a_digit_before_enter() {
    let mut h = fixture();
    type_and_commit(&mut h, "129", egui::Key::Backspace);
    type_and_commit(&mut h, "3", egui::Key::Enter);
    h.run_steps(6);
    let read = h.state_mut().run("sheet.read", json!({"range":"A1", "formatted":true})).unwrap();
    assert_eq!(read["values"], json!([["123"]]));
}

#[test]
fn tab_leaves_the_following_draft_open_and_backspace_removes_one_character() {
    use egui::Key;
    let mut h = fixture();
    type_and_commit(&mut h, "A", Key::Tab);
    h.input_mut().events.extend([
        key(Key::B, true),
        Event::Text("B".into()),
        key(Key::B, false),
        Event::Ime(ImeEvent::Commit("汉".into())),
        key(Key::Backspace, true),
        key(Key::Backspace, false),
        Event::Text("2".into()),
    ]);
    h.run_steps(4);
    assert_eq!(editor_text(&h).as_deref(), Some("B2"));
    assert_eq!(h.state().session.active().unwrap().selection.active, CellRef::new(0, 1));
    h.key_press(Key::Escape);
    h.run_steps(2);
    assert_eq!(h.state_mut().run("cell.get", json!({"cell":"A1"})).unwrap()["text"], "A");
    assert_eq!(h.state_mut().run("cell.get", json!({"cell":"B1"})).unwrap()["type"], "empty");
}

#[test]
fn rejected_first_cell_never_redirects_the_rest_of_the_burst() {
    let mut h = fixture_with(protected_session("A1", Some("B1")));
    type_and_commit(&mut h, "locked", egui::Key::Tab);
    type_and_commit(&mut h, "next", egui::Key::Enter);
    h.run_steps(3);
    assert!(h.state().editor.is_none());
    assert_eq!(h.state_mut().run("cell.get", json!({"cell":"A1"})).unwrap()["type"], "empty");
    assert_eq!(h.state_mut().run("cell.get", json!({"cell":"B1"})).unwrap()["type"], "empty");
}

#[test]
fn tab_before_typing_is_not_a_submit_for_the_new_cell() {
    use egui::Key;
    let mut h = fixture();
    h.input_mut().events.extend([key(Key::Tab, true), key(Key::Tab, false), Event::Text("next".into())]);
    h.run_steps(3);
    assert_eq!(editor_text(&h).as_deref(), Some("next"));
    assert_eq!(h.state().session.active().unwrap().selection.active, CellRef::new(0, 1));
}

#[test]
fn successive_commits_keep_native_undo_steps_and_tab_return_column() {
    let mut h = fixture();
    type_and_commit(&mut h, "A", egui::Key::Tab);
    type_and_commit(&mut h, "B", egui::Key::Tab);
    type_and_commit(&mut h, "C", egui::Key::Enter);
    h.run_steps(3);
    assert_eq!(h.state().session.active().unwrap().selection.active, CellRef::new(1, 0));
    h.state_mut().run("edit.undo", json!({})).unwrap();
    assert_eq!(h.state_mut().run("cell.get", json!({"cell":"C1"})).unwrap()["type"], "empty");
    assert_eq!(h.state_mut().run("cell.get", json!({"cell":"B1"})).unwrap()["text"], "B");
    h.state_mut().run("edit.undo", json!({})).unwrap();
    assert_eq!(h.state_mut().run("cell.get", json!({"cell":"B1"})).unwrap()["type"], "empty");
    assert_eq!(h.state_mut().run("cell.get", json!({"cell":"A1"})).unwrap()["text"], "A");
}

#[test]
fn tab_then_space_still_toggles_a_checkbox_without_replacing_it() {
    use egui::Key;
    let mut s = crate::support::blank_session();
    s.execute("insert.checkbox", json!({"range": "B1"})).unwrap();
    s.execute("selection.set", json!({"cell": "A1"})).unwrap();
    let mut h = fixture_with(s);
    type_and_commit(&mut h, "A", Key::Tab);
    h.input_mut().events.extend([key(Key::Space, true), Event::Text(" ".into()), key(Key::Space, false)]);
    h.run_steps(3);
    assert!(h.state().editor.is_none());
    let sheet = h.state().session.active().unwrap().wb.active().unwrap();
    assert_eq!(sheet.value(CellRef::new(0, 1)), gridcraft_engine::core::Value::Bool(true));
}

#[test]
fn click_and_two_values_before_repaint() {
    use egui::{Key, Modifiers, PointerButton};
    use gridcraft_ui_egui::grid::Geo;
    let mut h = fixture();
    let app = h.state();
    let sheet = app.session.active().unwrap().wb.active().unwrap();
    let pos = Geo::new(sheet, app.grid.rect.unwrap(), app.view().scroll).cell_rect(sheet, CellRef::new(0, 1)).center();
    h.input_mut().events.extend([
        Event::PointerMoved(pos),
        Event::PointerButton { pos, button: PointerButton::Primary, pressed: true, modifiers: Modifiers::NONE },
        Event::PointerButton { pos, button: PointerButton::Primary, pressed: false, modifiers: Modifiers::NONE },
    ]);
    type_and_commit(&mut h, "Café 123", Key::Tab);
    type_and_commit(&mut h, "abc", Key::Enter);
    h.run_steps(5);
    let read = h.state_mut().run("sheet.read", json!({"range":"A1:C1","formatted":true})).unwrap();
    assert_eq!(read["values"], json!([["", "Café 123", "abc"]]));
}
