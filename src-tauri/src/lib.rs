// Federwerk Desktop-/Android-Shell (Tauri v2).
// Das eigentliche UI ist die bestehende PWA aus dist/ (tauri.conf.json → frontendDist).
// Plugins: opener (externe Links), dialog (Datei-Dialoge für Export/Import)
// laufen überall. updater + process sind Desktop-only (Autoupdate/Neustart)
// und werden auf Mobilgeräten bewusst NICHT gelinkt (kleineres Binary;
// Capabilities dafür liegen in capabilities/mobile.json).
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
        .plugin(tauri_plugin_updater::Builder::new().build());
    builder
        .setup(|app| {
            // Desktop-Autoupdate: beim Start einmal prüfen, im Hintergrund
            // laden + installieren und danach neustarten. Still schlägt
            // fehl, wenn offline oder kein Update vorhanden – kein Dialog,
            // die Web-UI (js/updater.js) zeigt den Status als Banner.
            #[cfg(desktop)]
            {
                use tauri_plugin_updater::UpdaterExt;
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    match handle.updater() {
                        Ok(updater) => match updater.check().await {
                            Ok(Some(update)) => {
                                let version = update.version.clone();
                                eprintln!("Federwerk-Update gefunden: v{version} – lade …");
                                if let Err(e) =
                                    update.download_and_install(|_, _| {}, || {}).await
                                {
                                    eprintln!("Federwerk-Update fehlgeschlagen: {e}");
                                    return;
                                }
                                eprintln!("Federwerk-Update v{version} installiert – starte neu …");
                                handle.request_restart();
                            }
                            Ok(None) => eprintln!("Federwerk ist aktuell."),
                            Err(e) => eprintln!("Update-Check fehlgeschlagen (offline?): {e}"),
                        },
                        Err(e) => eprintln!("Updater nicht verfügbar: {e}"),
                    }
                });
            }
            Ok(())
        })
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
