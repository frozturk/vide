// Runs even when Vide is closed and litemux is still hosting the agent.
// Never write the hook payload (it can include the user's entire prompt).
use serde_json::Value;
use std::env;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

fn save(path: &Path, value: &str) -> io::Result<()> {
    if fs::read_to_string(path).as_deref().ok() == Some(value) {
        return Ok(());
    }
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&tmp)?;
    file.write_all(value.as_bytes())?;
    file.sync_all()?;
    drop(file);
    fs::rename(tmp, path)
}

fn main() {
    let (Some(path), Some(kind)) = (env::var_os("VIDE_RESUME_FILE"), env::args().nth(1)) else {
        return;
    };
    if env::var("VIDE_AGENT_KIND").as_ref() != Ok(&kind) || env::var_os("LITEMUX_SESSION").is_none()
    {
        return;
    }
    let Ok(payload) = serde_json::from_reader::<_, Value>(io::stdin().lock()) else {
        return;
    };
    if let Some(id) = payload["session_id"].as_str() {
        if id.len() == 36
            && id.bytes().enumerate().all(|(i, b)| match i {
                8 | 13 | 18 | 23 => b == b'-',
                _ => b.is_ascii_hexdigit(),
            })
        {
            let path = Path::new(&path);
            let _ = save(path, id);
            if kind == "claude" {
                if let Some(file) = payload["transcript_path"].as_str() {
                    if Path::new(file).is_absolute() && file.len() <= 32768 {
                        let _ = save(&path.with_extension("transcript"), file);
                    }
                }
            }
        }
    }
}
