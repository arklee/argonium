use super::{err, require_main, Host};
use std::{path::Path, sync::atomic::Ordering};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::{open_path, reveal_item_in_dir};

// The file tree also lists programs. Show their location instead of launching them.
fn reveal_only(path: &Path) -> Result<bool, String> {
    let meta = path.symlink_metadata().map_err(err)?;
    if !meta.is_file() && !meta.is_dir() {
        return Ok(true);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.is_file() && meta.permissions().mode() & 0o111 != 0 {
            return Ok(true);
        }
    }
    let ext = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    Ok(matches!(
        ext.as_str(),
        "app"
            | "command"
            | "workflow"
            | "pkg"
            | "desktop"
            | "appimage"
            | "sh"
            | "bash"
            | "zsh"
            | "exe"
            | "msi"
            | "com"
            | "bat"
            | "cmd"
            | "ps1"
            | "vbs"
            | "scr"
            | "lnk"
            | "url"
            | "hta"
            | "reg"
            | "js"
            | "jar"
    ))
}

// The native trash bypasses Gateway's fs.delete, including its protected-path checks.
fn check_trash(path: &Path, home: &Path) -> Result<(), String> {
    let resolved = path.canonicalize().map_err(err)?;
    let in_git = |p: &Path| p.iter().any(|part| part.eq_ignore_ascii_case(".git"));
    if resolved.parent().is_none()
        || resolved == home.canonicalize().map_err(err)?
        || in_git(path)
        || in_git(&resolved)
    {
        return Err("Cannot move root, home or .git paths to the trash".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn files(
    window: WebviewWindow,
    action: String,
    path: Option<String>,
) -> Result<Option<String>, String> {
    require_main(&window)?;
    if !window.state::<Host>().local.load(Ordering::Acquire) {
        return Err("Local gateway required".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let path = path.as_deref().map(Path::new).filter(|p| p.is_absolute());
        if action == "pick" {
            let mut dialog = window.dialog().file().set_parent(&window);
            if let Some(dir) = path.filter(|p| p.is_dir()) {
                dialog = dialog.set_directory(dir);
            }
            return Ok(dialog.blocking_pick_folder().map(|p| p.to_string()));
        }
        let path = path.filter(|p| p.exists()).ok_or("Invalid local path")?;
        match action.as_str() {
            "open" if !reveal_only(path)? => open_path(path, None::<&str>).map_err(err)?,
            "open" | "reveal" => reveal_item_in_dir(path).map_err(err)?,
            "trash" => {
                check_trash(path, &window.path().home_dir().map_err(err)?)?;
                trash::delete(path).map_err(err)?;
            }
            _ => return Err("Unknown file action".into()),
        }
        Ok(None)
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn trash_keeps_gateway_protections() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().ancestors().last().unwrap();
        let git = home.path().join(".git");
        fs::create_dir(&git).unwrap();
        fs::write(git.join("config"), "").unwrap();
        for path in [root, home.path(), &git, &git.join("config")] {
            assert!(check_trash(path, home.path()).is_err());
        }
        let file = home.path().join("notes.txt");
        fs::write(&file, "").unwrap();
        assert!(check_trash(&file, home.path()).is_ok());
    }

    #[test]
    fn reveals_launchers_instead_of_running_them() {
        let dir = tempfile::tempdir().unwrap();
        for name in [
            "tool.EXE",
            "run.command",
            "tool.desktop",
            "setup.sh",
            "notes.txt",
        ] {
            let path = dir.path().join(name);
            fs::write(&path, "").unwrap();
            assert_eq!(reveal_only(&path).unwrap(), name != "notes.txt");
        }
    }
}
