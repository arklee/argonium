use serde::{Deserialize, Serialize};
use std::{
    env, fs, io,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

#[derive(Serialize, Deserialize, Clone, Copy)]
#[serde(default)]
pub struct Settings {
    #[cfg(target_os = "linux")]
    pub system_title_bar: bool,
    pub keep_running: bool,
    pub share: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            #[cfg(target_os = "linux")]
            system_title_bar: false,
            keep_running: true,
            share: false,
        }
    }
}

#[test]
fn residence_defaults_on_but_respects_saved_preferences() {
    assert!(Settings::default().keep_running);
    let old: Settings = serde_json::from_str(r#"{"share":false}"#).unwrap();
    assert!(old.keep_running);
    let saved: Settings = serde_json::from_str(r#"{"keep_running":false}"#).unwrap();
    assert!(!saved.keep_running);
}

pub struct Gateway {
    pub runtime: Option<PathBuf>,
    pub home: PathBuf,
    pub port: u16,
    pub child: Option<Child>,
    pub settings: Settings,
    pub fragment: Option<String>,
}

fn healthy(port: u16) -> bool {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .timeout_global(Some(Duration::from_millis(600)))
        .build()
        .into();
    agent
        .get(format!("http://127.0.0.1:{port}/healthz"))
        .call()
        .and_then(|mut r| r.body_mut().read_json::<serde_json::Value>())
        .is_ok_and(|body| body["ok"] == true)
}

impl Gateway {
    pub fn url(&self) -> String {
        format!("ws://127.0.0.1:{}", self.port)
    }

    pub fn ensure(&mut self, closing: &AtomicBool) -> Result<String, String> {
        if closing.load(Ordering::Acquire) {
            return Err("Application is closing".into());
        }
        let runtime = self.runtime.as_ref().ok_or("Client has no local runtime")?;
        if !healthy(self.port) {
            if closing.load(Ordering::Acquire) {
                return Err("Application is closing".into());
            }
            if let Some(child) = &mut self.child {
                if child.try_wait().map_err(err)?.is_none() {
                    return Err("The managed gateway is still running but did not answer".into());
                }
            }
            let mut cmd = if cfg!(feature = "aot-gateway") {
                Command::new(runtime.join("bin").join(if cfg!(windows) {
                    "argonium.exe"
                } else {
                    "argonium"
                }))
            } else {
                let bun = runtime.join(if cfg!(windows) { "bun.exe" } else { "bin/bun" });
                let mut cmd = Command::new(bun);
                cmd.args(["--no-env-file", "--no-install"])
                    .arg(format!(
                        "--config={}",
                        runtime.join("bunfig.toml").display()
                    ))
                    .arg(runtime.join("gateway/gateway.mjs"));
                cmd
            };
            cmd.arg("serve")
                .env("ARGONIUM_HOME", &self.home)
                .env("ARGONIUM_PORT", self.port.to_string())
                .env(
                    "ARGONIUM_HOST",
                    if self.settings.share {
                        "0.0.0.0"
                    } else {
                        "127.0.0.1"
                    },
                )
                .env("ARGONIUM_BUNDLED_TOOLS", runtime.join("tools"))
                .env("ARGONIUM_WEB_ROOT", runtime.join("web/dist"))
                .env_remove("ARGONIUM_OPEN_FRAGMENT")
                .env("ARGONIUM_DESKTOP_STDIN", "1")
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x08000000);
            }
            let mut child = cmd.spawn().map_err(err)?;
            let deadline = Instant::now() + Duration::from_secs(20);
            loop {
                if let Some(status) = child.try_wait().map_err(err)? {
                    return Err(format!(
                        "Gateway exited ({status}). Check port {} and runtime files.",
                        self.port
                    ));
                }
                if closing.load(Ordering::Acquire) {
                    stop(child);
                    return Err("Application is closing".into());
                }
                if healthy(self.port) {
                    if child.try_wait().map_err(err)?.is_some() {
                        return Err("Gateway failed to bind to its port".into());
                    }
                    break;
                }
                if Instant::now() >= deadline {
                    stop(child);
                    return Err("Gateway startup timed out".into());
                }
                thread::sleep(Duration::from_millis(100));
            }
            self.child = Some(child);
        }
        let token = env::var("ARGONIUM_TOKEN")
            .or_else(|_| fs::read_to_string(self.home.join("token")))
            .map_err(err)?;
        if token.trim().is_empty() {
            return Err("Missing local gateway token".into());
        }
        Ok(token.trim().into())
    }

    pub fn owns_running(&mut self) -> bool {
        self.child
            .as_mut()
            .is_some_and(|c| matches!(c.try_wait(), Ok(None)))
    }

    pub fn set_share(&mut self, share: bool, closing: &AtomicBool) -> Result<(), String> {
        if !self.owns_running() {
            return Err("Only a gateway started by this app can be restarted here.".into());
        }
        self.shutdown();
        self.settings.share = share;
        let started = self.ensure(closing).and_then(|_| {
            if self.owns_running() {
                Ok(())
            } else {
                Err("Gateway port is occupied.".into())
            }
        });
        if let Err(e) = started {
            self.shutdown();
            self.settings.share = false;
            let _ = self.ensure(closing);
            return Err(e);
        }
        Ok(())
    }
    pub fn shutdown(&mut self) {
        if let Some(child) = self.child.take() {
            stop(child);
        }
    }
}

pub fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn stop(mut child: Child) {
    if matches!(child.try_wait(), Ok(Some(_))) {
        return;
    }
    // Closing the owner pipe allows a graceful shutdown on Windows as well as Unix.
    drop(child.stdin.take());
    for _ in 0..60 {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return;
        }
        thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
}

pub fn read_settings(path: &std::path::Path) -> Settings {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}
pub fn save_settings(path: &std::path::Path, settings: Settings) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, serde_json::to_vec(&settings)?)
}
