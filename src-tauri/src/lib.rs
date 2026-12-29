// Federwerk Desktop-/Android-Shell (Tauri v2).
// Das eigentliche UI ist die bestehende PWA aus dist/ (tauri.conf.json → frontendDist).
// Plugins: opener (externe Links), dialog (Datei-Dialoge für Export/Import)
// laufen überall. updater + process sind Desktop-only (Autoupdate/Neustart)
// und werden auf Mobilgeräten bewusst NICHT gelinkt (kleineres Binary;
// Capabilities dafür liegen in capabilities/mobile.json).
#[cfg(desktop)]
mod update;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init());
    // Desktop-only Plugins (Updater/Prozess) per Shadowing dazuhängen –
    // `#[cfg]` direkt an Kettengliedern ist kein gültiges Rust.
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(update::Shared::default())
        .invoke_handler(tauri::generate_handler![
            update::update_prepare,
            update::update_install,
            update::update_restart
        ]);
    builder
        .run(app_context())
        .expect("Fehler beim Start von Federwerk");
}

// tauri-codegen 2.7.4 tracks every original file in an anonymous
// const alongside its compressed payload. With the offline apps, rustc 1.101
// serializes over 5 GB of metadata, overflowing Mach-O and COFF offsets.
// Keep file tracking and the original bytes, but refer to each slice through
// a static. The const alias keeps the generated PHF table promotable.
fn app_context() -> tauri::Context<tauri::Wry> {
    macro_rules! include_bytes {
        ($path:literal) => {{
            static DATA: &[u8] = ::std::include_bytes!($path);
            const BYTES: &[u8] = DATA;
            BYTES
        }};
    }
    tauri::generate_context!()
}

#[cfg(all(test, feature = "custom-protocol"))]
#[test]
fn offline_assets_match_dist() {
    let context = app_context();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist");
    let mut pending = vec![root.clone()];
    let mut checked = 0;
    while let Some(dir) = pending.pop() {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                pending.push(path);
                continue;
            }
            let name = path.strip_prefix(&root).unwrap();
            let bytes = context
                .assets()
                .get(&name.into())
                .unwrap_or_else(|| panic!("Missing offline asset {}", name.display()));
            assert!(
                bytes.as_ref() == std::fs::read(&path).unwrap(),
                "{}",
                name.display()
            );
            checked += 1;
        }
    }
    assert!(checked > 0);
    assert_eq!(checked, context.assets().iter().count());
}
