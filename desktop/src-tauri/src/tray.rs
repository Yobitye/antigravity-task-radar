use std::sync::{Mutex, OnceLock};
use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};

pub const TRAY_ID: &str = "radar-tray";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayBadgeState {
    Offline,
    Idle,
    Running,
    NeedsApproval,
}

static LAST_TRAY_CACHE: OnceLock<Mutex<Option<(TrayBadgeState, String)>>> = OnceLock::new();

/// Render a crisp 32x32 RGBA radar icon directly in memory so tray status
/// (including the vibrant orange-yellow #F59E0B approval dot) updates live
/// across macOS, Windows, and Linux without external asset overhead.
pub fn render_tray_icon(state: TrayBadgeState) -> Image<'static> {
    const SIZE: u32 = 32;
    let mut rgba = vec![0u8; (SIZE * SIZE * 4) as usize];

    let cx = 15.5f32;
    let cy = 15.5f32;

    for y in 0..SIZE {
        for x in 0..SIZE {
            let dx = x as f32 - cx;
            let dy = y as f32 - cy;
            let dist = (dx * dx + dy * dy).sqrt();
            let idx = ((y * SIZE + x) * 4) as usize;

            // Outer ring (radius 10..12.2)
            let ring_alpha = if (dist - 11.0).abs() <= 1.25 {
                let edge = 1.0 - ((dist - 11.0).abs() / 1.25).powf(2.0);
                (edge * 235.0).clamp(0.0, 235.0) as u8
            } else {
                0
            };

            if ring_alpha > 0 {
                let (r, g, b) = match state {
                    TrayBadgeState::Offline => (148, 163, 184),
                    TrayBadgeState::Idle => (212, 212, 216),
                    TrayBadgeState::Running => (56, 189, 248),
                    TrayBadgeState::NeedsApproval => (245, 158, 11),
                };
                rgba[idx] = r;
                rgba[idx + 1] = g;
                rgba[idx + 2] = b;
                rgba[idx + 3] = ring_alpha;
            }

            // Center radar dot (radius <= 3.8)
            if dist <= 4.0 {
                let alpha = if dist <= 3.0 {
                    255
                } else {
                    ((1.0 - (dist - 3.0)) * 255.0).clamp(0.0, 255.0) as u8
                };
                let (r, g, b) = match state {
                    TrayBadgeState::Offline => (113, 113, 122),
                    TrayBadgeState::Idle => (161, 161, 170),
                    TrayBadgeState::Running => (56, 189, 248),
                    TrayBadgeState::NeedsApproval => (245, 158, 11),
                };
                if alpha > rgba[idx + 3] {
                    rgba[idx] = r;
                    rgba[idx + 1] = g;
                    rgba[idx + 2] = b;
                    rgba[idx + 3] = alpha;
                }
            }

            // Prominent top-right orange-yellow approval badge dot (#F59E0B)
            if state == TrayBadgeState::NeedsApproval {
                let bdx = x as f32 - 24.0;
                let bdy = y as f32 - 7.5;
                let bdist = (bdx * bdx + bdy * bdy).sqrt();
                if bdist <= 5.8 {
                    if bdist <= 4.5 {
                        rgba[idx] = 245;
                        rgba[idx + 1] = 158;
                        rgba[idx + 2] = 11;
                        rgba[idx + 3] = 255;
                    } else {
                        // Subtle dark outline halo for contrast on both light/dark menu bars
                        rgba[idx] = 24;
                        rgba[idx + 1] = 24;
                        rgba[idx + 2] = 27;
                        rgba[idx + 3] = 220;
                    }
                }
            }
        }
    }

    Image::new_owned(rgba, SIZE, SIZE)
}

pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let toggle_item = MenuItem::with_id(app, "toggle", "显示 / 隐藏浮窗", true, None::<&str>)?;
    let focus_item = MenuItem::with_id(app, "focus_agy", "打开 Antigravity", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出 Task Radar", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&toggle_item, &focus_item, &quit_item])?;

    let initial_tooltip = "Antigravity Task Radar · 等待连接".to_string();
    let _tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(render_tray_icon(TrayBadgeState::Offline))
        .tooltip(&initial_tooltip)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "toggle" => toggle_main_window(app),
            "focus_agy" => {
                tauri::async_runtime::spawn_blocking(|| {
                    let _ = crate::focus::focus_antigravity_app();
                });
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main_window(tray.app_handle());
            }
        })
        .build(app)?;

    let cache = LAST_TRAY_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((TrayBadgeState::Offline, initial_tooltip));
    }

    Ok(())
}

pub fn toggle_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let is_visible = window.is_visible().unwrap_or(false);
        let is_minimized = window.is_minimized().unwrap_or(false);
        if is_visible && !is_minimized {
            let _ = window.hide();
        } else {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

pub fn update_tray_status(
    app: &AppHandle,
    bridge_online: bool,
    needs_approval_count: u32,
    running_count: u32,
) {
    let (badge, tooltip) = if !bridge_online {
        (
            TrayBadgeState::Offline,
            "Antigravity Task Radar · 等待连接 Antigravity 2.0".to_string(),
        )
    } else if needs_approval_count > 0 {
        (
            TrayBadgeState::NeedsApproval,
            format!(
                "Antigravity Task Radar · {} 项待审批 · {} 项运行中",
                needs_approval_count, running_count
            ),
        )
    } else if running_count > 0 {
        (
            TrayBadgeState::Running,
            format!("Antigravity Task Radar · {} 项运行中", running_count),
        )
    } else {
        (
            TrayBadgeState::Idle,
            "Antigravity Task Radar · 全部任务已完成".to_string(),
        )
    };

    let cache = LAST_TRAY_CACHE.get_or_init(|| Mutex::new(None));
    let (icon_changed, tooltip_changed) = if let Ok(mut guard) = cache.lock() {
        let ic = guard.as_ref().map(|(b, _)| *b != badge).unwrap_or(true);
        let tc = guard.as_ref().map(|(_, t)| t != &tooltip).unwrap_or(true);
        if ic || tc {
            *guard = Some((badge, tooltip.clone()));
        }
        (ic, tc)
    } else {
        (true, true)
    };

    if !icon_changed && !tooltip_changed {
        return;
    }

    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if icon_changed {
            let _ = tray.set_icon(Some(render_tray_icon(badge)));
        }
        if tooltip_changed {
            let _ = tray.set_tooltip(Some(tooltip));
        }
    }
}
