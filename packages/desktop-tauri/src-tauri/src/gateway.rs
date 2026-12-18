use serde::{Deserialize, Serialize};
use std::{
    env, fs, io,
    path::PathBuf,
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

#[derive(Default, Serialize, Deserialize, Clone, Copy)]
#[serde(default)]
pub struct Settings {
    pub keep_running: bool,
    pub share: bool,
}

pub struct Gateway {
    pub runtime: Option<PathBuf>,
    pub home: PathBuf,
    pub port: u16,
    pub child: Option<Child>,
    pub settings: Settings,
    pub local: bool,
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

    pub fn ensure(&mut self) -> Result<String, String> {
        let runtime = self.runtime.as_ref().ok_or("Client has no local runtime")?;
        if !healthy(self.port) {
            if let Some(child) = &mut self.child {
                if child.try_wait().map_err(err)?.is_none() {
                    return Err("The managed gateway is still running but did not answer".into());
                }
            }
            let node = if cfg!(windows) {
                "node.exe"
            } else {
                "bin/node"
            };
            let mut cmd = Command::new(runtime.join(node));
            cmd.arg(runtime.join("gateway/gateway.mjs"))
                .arg("serve")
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
                .env("ARGONIUM_WEB_ROOT", runtime.join("web/dist"))
                .env_remove("ARGONIUM_OPEN_FRAGMENT")
                .env_remove("ELECTRON_RUN_AS_NODE")
                .stdin(Stdio::null())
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
                if healthy(self.port) {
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

    pub fn set_share(&mut self, share: bool) -> Result<(), String> {
        if !self.owns_running() {
            return Err("Only a gateway started by this app can be restarted here.".into());
        }
        self.shutdown();
        self.settings.share = share;
        if let Err(e) = self.ensure() {
            self.settings.share = !share;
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
    #[cfg(unix)]
    {
        // Give the gateway time to finish its SIGTERM handler before escalating.
        unsafe {
            libc::kill(child.id() as i32, libc::SIGTERM);
        }
        for _ in 0..60 {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            thread::sleep(Duration::from_millis(50));
        }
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
