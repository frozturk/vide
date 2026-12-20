use serde_json::{json, Value};
use std::env;
use std::error::Error;
use std::fs;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpStream};
use std::time::Duration;

const USAGE: &str = "Usage: vide share <file> | vide unshare";

fn run() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let path = match args.as_slice() {
        [cmd] if cmd == "unshare" => None,
        [cmd, path] if cmd == "share" => {
            let path = env::current_dir()?.join(path);
            if !fs::metadata(&path)?.is_file() {
                return Err("Expected a regular file".into());
            }
            Some(
                path.into_os_string()
                    .into_string()
                    .map_err(|_| "Expected a UTF-8 path")?,
            )
        }
        _ => return Err(USAGE.into()),
    };

    // Resolve the current local control port on each call. A terminal can
    // survive quitting and reopening Vide.
    let missing = "Run this command inside a new Vide terminal with Vide open";
    let agent = env::var("VIDE_TERMINAL_ID").map_err(|_| missing)?;
    let bytes = serde_json::to_vec(&json!({"agentId":agent,"path":path}))?;
    let info = env::var_os("VIDE_BROWSER_INFO").ok_or(missing)?;
    let control: Value = serde_json::from_slice(&fs::read(info).map_err(|_| missing)?)?;
    let port: u16 = control["endpoint"]
        .as_str()
        .and_then(|s| s.strip_prefix("http://127.0.0.1:"))
        .ok_or(missing)?
        .parse()?;
    let token = control["token"]
        .as_str()
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or(missing)?;
    let mut socket = TcpStream::connect((Ipv4Addr::LOCALHOST, port))?;
    socket.set_read_timeout(Some(Duration::from_secs(10)))?;
    socket.set_write_timeout(Some(Duration::from_secs(10)))?;
    write!(
        socket,
        "POST /share HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\n\r\n",
        bytes.len()
    )?;
    socket.write_all(&bytes)?;
    let mut response = String::new();
    socket.take(8192).read_to_string(&mut response)?;
    let (headers, body) = response.split_once("\r\n\r\n").ok_or(missing)?;
    let reply: Value = serde_json::from_str(body)?;
    if headers.split_whitespace().nth(1) != Some("200") {
        return Err(reply["error"].as_str().unwrap_or(missing).into());
    }
    println!("{}", reply["result"].as_str().ok_or(missing)?);
    Ok(())
}

fn main() {
    if let Err(error) = run() {
        eprintln!("vide: {error}");
        std::process::exit(1);
    }
}
