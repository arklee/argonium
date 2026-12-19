use super::{err, trusted};
use base64::prelude::{Engine as _, BASE64_STANDARD};
use std::{io::Write, path::Path};
use tauri::WebviewWindow;
use tauri_plugin_dialog::DialogExt;

// The gateway supplies a suggested filename only. Never pass a path, including
// Windows drive prefixes or alternate data streams, to the native dialog.
fn suggested_name(filename: &str) -> String {
    let name = filename
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .trim();
    let name = name.trim_end_matches(['.', ' ']);
    if name.is_empty() || name.len() > 255 {
        return "download".into();
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.len() == 4
            && stem.as_bytes()[3].is_ascii_digit()
    {
        return "download".into();
    }
    name.replace(|c: char| c.is_control() || "<>:\"|?*".contains(c), "_")
}

fn write_download(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("Missing download directory")?;
    // Inspect the directory entry itself. A symlink must never donate its
    // target's permissions to a replacement, and special files are not downloads.
    let existing = match path.symlink_metadata() {
        Ok(meta) if meta.is_file() => Some(meta.permissions()),
        Ok(_) => return Err("Choose a regular file as the download destination".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(err(e)),
    };
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(err)?;
    file.write_all(bytes).map_err(err)?;
    #[cfg(unix)]
    if let Some(permissions) = existing.as_ref() {
        use std::os::unix::fs::PermissionsExt;
        // Preserve ordinary access and execute bits, never setuid/setgid.
        file.as_file()
            .set_permissions(std::fs::Permissions::from_mode(permissions.mode() & 0o777))
            .map_err(err)?;
    }
    file.as_file().sync_all().map_err(err)?;
    if existing.is_some() {
        file.persist(path).map_err(err)?;
    } else {
        file.persist_noclobber(path).map_err(err)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn save_file(
    window: WebviewWindow,
    filename: String,
    data: String,
) -> Result<bool, String> {
    if window.label() != "main" || !trusted(&window.url().map_err(err)?) {
        return Err("Unexpected download origin".into());
    }
    // Bound the decoded allocation. The file API currently caps raw files at 20 MiB.
    if data.len() > 64 * 1024 * 1024 {
        return Err("Download too large".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let Some(selected) = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_file_name(suggested_name(&filename))
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = selected.into_path().map_err(err)?;
        let bytes = BASE64_STANDARD.decode(data).map_err(err)?;
        write_download(&path, &bytes)?;
        Ok(true)
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn confines_suggestions_to_filenames() {
        assert_eq!(suggested_name(r"C:\temp\../图片.png"), "图片.png");
        assert_eq!(suggested_name("a:b.txt"), "a_b.txt");
        assert_eq!(suggested_name(".."), "download");
        assert_eq!(suggested_name("NUL.txt"), "download");
    }

    #[cfg(unix)]
    #[test]
    fn preserves_access_bits_and_keeps_new_files_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("script.sh");
        write_download(&path, b"first").unwrap();
        assert_eq!(path.metadata().unwrap().permissions().mode() & 0o077, 0);
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o750)).unwrap();
        write_download(&path, b"second").unwrap();
        assert_eq!(
            path.metadata().unwrap().permissions().mode() & 0o7777,
            0o750
        );
    }

    #[cfg(unix)]
    #[test]
    fn never_replaces_a_symlink_or_its_target() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file");
        let link = dir.path().join("link");
        std::fs::write(&path, b"old").unwrap();
        std::os::unix::fs::symlink(&path, &link).unwrap();
        assert!(write_download(&link, b"new").is_err());
        assert!(link.is_symlink());
        assert_eq!(std::fs::read(path).unwrap(), b"old");
    }

    #[test]
    fn replaces_only_the_chosen_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("example.dat");
        std::fs::write(&path, b"previous").unwrap();
        write_download(&path, &[0, 255]).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), [0, 255]);
    }
}
