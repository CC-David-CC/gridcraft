//! Touch input on the grid: one finger pans, a tap selects (issue #1907).

use egui::{Event, Modifiers, PointerButton, TouchDeviceId, TouchId, TouchPhase};
use gridcraft_engine::Session;
use gridcraft_engine::core::CellRef;
use gridcraft_ui_egui::SheetApp;

fn harness(session: Session) -> egui_kittest::Harness<'static, SheetApp> {
    crate::support::harness(session, 4)
}

fn blank() -> Session {
    let mut s = Session::new();
    s.new_workbook();
    s
}

/// One finger, sent the way egui-winit does: a touch event plus the emulated pointer events.
fn touch(h: &mut egui_kittest::Harness<'static, SheetApp>, phase: TouchPhase, pos: egui::Pos2) {
    let ev = &mut h.input_mut().events;
    ev.push(Event::Touch { device_id: TouchDeviceId(1), id: TouchId(0), phase, pos, force: None });
    match phase {
        TouchPhase::Start => {
            ev.push(Event::PointerMoved(pos));
            ev.push(Event::PointerButton { pos, button: PointerButton::Primary, pressed: true, modifiers: Modifiers::NONE });
        }
        TouchPhase::Move => ev.push(Event::PointerMoved(pos)),
        TouchPhase::End | TouchPhase::Cancel => {
            ev.push(Event::PointerButton { pos, button: PointerButton::Primary, pressed: false, modifiers: Modifiers::NONE });
            ev.push(Event::PointerGone);
        }
    }
}

fn swipe(h: &mut egui_kittest::Harness<'static, SheetApp>, from: egui::Pos2, by: egui::Vec2) {
    touch(h, TouchPhase::Start, from);
    h.run_steps(2);
    for i in 1..=10 {
        touch(h, TouchPhase::Move, from + by * (i as f32 / 10.0));
        h.run_steps(1);
    }
    touch(h, TouchPhase::End, from + by);
    h.run_steps(3);
}

fn assert_selection_untouched(h: &egui_kittest::Harness<'static, SheetApp>) {
    let sel = &h.state().session.active().unwrap().selection;
    assert_eq!(sel.active, CellRef::new(0, 0), "a touch pan must not move the active cell: {sel:?}");
    assert_eq!(sel.ranges.len(), 1, "{sel:?}");
    assert_eq!(sel.ranges[0].start, CellRef::new(0, 0), "{sel:?}");
    assert_eq!(sel.ranges[0].end, CellRef::new(0, 0), "a touch pan must not select cells: {sel:?}");
}

#[test]
fn one_finger_drag_pans_the_grid_instead_of_selecting() {
    let mut h = harness(blank());
    let cells = h.state().grid.cells_rect.unwrap();
    swipe(&mut h, cells.center() + egui::vec2(0.0, 100.0), egui::vec2(0.0, -200.0));
    let scroll = h.state().view().scroll;
    assert!(scroll.y > 0.0, "dragging a finger up scrolls down: scroll = {scroll:?}");
    assert_selection_untouched(&h);

    swipe(&mut h, cells.center() + egui::vec2(100.0, 0.0), egui::vec2(-200.0, 0.0));
    let scroll = h.state().view().scroll;
    assert!(scroll.x > 0.0, "dragging a finger left scrolls right: scroll = {scroll:?}");
    assert_selection_untouched(&h);
}

#[test]
fn one_finger_tap_still_selects_the_cell() {
    let mut h = harness(blank());
    let cells = h.state().grid.cells_rect.unwrap();
    let p = cells.min + egui::vec2(5.0, 5.0) + egui::vec2(0.0, cells.height() / 2.0);
    touch(&mut h, TouchPhase::Start, p);
    h.run_steps(1);
    touch(&mut h, TouchPhase::End, p);
    h.run_steps(3);
    let sel = &h.state().session.active().unwrap().selection;
    assert_eq!(sel.active.col, 0, "{sel:?}");
    assert!(sel.active.row > 0, "a tap selects the tapped cell: {sel:?}");
    assert_eq!(h.state().view().scroll, egui::Vec2::ZERO);
}

fn cell_area(app: &SheetApp, cell: CellRef) -> (egui::Rect, egui::Rect) {
    let sheet = app.session.active().unwrap().wb.active().unwrap();
    let geo = gridcraft_ui_egui::grid::Geo::new(sheet, app.grid.rect.unwrap(), app.view().scroll);
    (geo.cells, geo.cell_rect(sheet, cell))
}

#[test]
fn tapping_a_clipped_cell_reveals_the_full_amount() {
    let mut h = harness(blank());
    // Place the right edge of a column just beyond the viewport, regardless of the theme.
    let (cell, dx) = {
        let app = h.state();
        let sheet = app.session.active().unwrap().wb.active().unwrap();
        let geo = gridcraft_ui_egui::grid::Geo::new(sheet, app.grid.rect.unwrap(), app.view().scroll);
        let cell = CellRef::new(1, geo.cell_at(sheet, geo.cells.right_center()).col + 1);
        let r = geo.cell_rect(sheet, cell);
        (cell, (r.right() - geo.cells.right() - r.width() / 3.0) / geo.z)
    };
    h.state_mut().view_mut().unwrap().scroll.x = dx;
    h.run_steps(3);
    let (cells, before) = cell_area(h.state(), cell);
    assert!(before.right() > cells.right());
    let tap = cells.intersect(before).center();
    touch(&mut h, TouchPhase::Start, tap);
    h.run_steps(1);
    touch(&mut h, TouchPhase::End, tap);
    h.run_steps(3);
    assert_eq!(h.state().session.active().unwrap().selection.active, cell);
    let (cells, after) = cell_area(h.state(), cell);
    assert!(cells.contains_rect(after), "selected cell {after:?} is partly outside {cells:?}");
}

#[test]
fn tapping_a_cell_partly_hidden_by_the_row_header_keeps_it_selected() {
    let mut h = harness(blank());
    let cell = CellRef::new(1, 0);
    let (_, r) = cell_area(h.state(), cell);
    h.state_mut().view_mut().unwrap().scroll.x = r.width() / 3.0;
    h.run_steps(3);
    let (cells, before) = cell_area(h.state(), cell);
    assert!(before.left() < cells.left());
    let tap = cells.intersect(before).center();
    touch(&mut h, TouchPhase::Start, tap);
    h.run_steps(1);
    touch(&mut h, TouchPhase::End, tap);
    h.run_steps(3);
    assert_eq!(h.state().session.active().unwrap().selection.active, cell);
    let (cells, after) = cell_area(h.state(), cell);
    assert!(cells.contains_rect(after));
}
