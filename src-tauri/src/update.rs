// Desktop-Autoupdate in drei getrennten Schritten, gesteuert von
// js/updater.js: laden, installieren, neu starten. Hier startet nichts von
// selbst neu. Wichtig: Unter Windows beendet schon `install` die App, deshalb
// darf auch dieser Schritt erst nach der Zustimmung im Banner laufen.
use std::path::PathBuf;

use tauri::{
    async_runtime::{spawn_blocking, Mutex},
    utils::{config::BundleType, platform::bundle_type},
    AppHandle, Manager, State,
};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct Progress {
    ready: Option<Update>,
    installed: Option<String>,
}
pub type Shared = Mutex<Progress>;

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

// Eigene Eintraege in latest.json: Versionen bis 1.9.104 installieren alles
// unter `linux-x86_64`/`windows-x86_64` ungefragt und starten sofort neu.
fn target(bundle: Option<BundleType>) -> Option<&'static str> {
    match bundle? {
        BundleType::AppImage => Some("confirm-linux-x86_64-appimage"),
        BundleType::Deb => Some("confirm-linux-x86_64-deb"),
        BundleType::Rpm => Some("confirm-linux-x86_64-rpm"),
        BundleType::Msi => Some("confirm-windows-x86_64-msi"),
        BundleType::Nsis => Some("confirm-windows-x86_64-nsis"),
        _ => None,
    }
}

fn package(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_cache_dir().map_err(text)?.join("update.bin"))
}

/// Sucht ein Update und laedt es in den Cache. Liefert die Version, sobald es
/// bereitliegt. Ein schon geladenes, gueltig signiertes Paket wird benutzt.
#[tauri::command]
pub async fn update_prepare(
    app: AppHandle,
    state: State<'_, Shared>,
) -> Result<Option<String>, String> {
    let mut progress = state.lock().await;
    if progress.installed.is_some() {
        return Ok(progress.installed.clone());
    }
    let Some(target) = target(bundle_type()) else {
        return Ok(None);
    };
    let path = package(&app)?;
    let updater = app.updater_builder().target(target).build().map_err(text)?;
    let Some(update) = updater.check().await.map_err(text)? else {
        let _ = std::fs::remove_file(&path);
        return Ok(None);
    };
    let cached = std::fs::read(&path).is_ok_and(|bytes| update.verify(&bytes).is_ok());
    if !cached {
        let bytes = update.download(|_, _| {}, || {}).await.map_err(text)?;
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(text)?;
        }
        std::fs::write(&path, bytes).map_err(text)?;
    }
    let version = update.version.clone();
    progress.ready = Some(update);
    Ok(Some(version))
}

/// Installiert das geladene Update. `Update::install` prueft die Signatur erneut.
#[tauri::command]
pub async fn update_install(app: AppHandle, state: State<'_, Shared>) -> Result<(), String> {
    let mut progress = state.lock().await;
    if progress.installed.is_some() {
        return Ok(());
    }
    let update = progress.ready.clone().ok_or("Kein Update bereit")?;
    let version = update.version.clone();
    let path = package(&app)?;
    spawn_blocking(move || {
        let bytes = std::fs::read(&path).map_err(text)?;
        update.install(bytes).map_err(text)?;
        let _ = std::fs::remove_file(&path);
        Ok::<(), String>(())
    })
    .await
    .map_err(text)??;
    progress.installed = Some(version);
    Ok(())
}

#[tauri::command]
pub async fn update_restart(app: AppHandle, state: State<'_, Shared>) -> Result<(), String> {
    if state.lock().await.installed.is_none() {
        return Err("Kein Update installiert".into());
    }
    app.request_restart();
    Ok(())
}
