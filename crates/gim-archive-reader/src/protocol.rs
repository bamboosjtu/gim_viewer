use serde_json::{json, Value};
use std::io::{self, BufRead, Read, Write};
use std::path::PathBuf;
use std::sync::mpsc::{sync_channel, Receiver};

pub struct Request {
    pub input: PathBuf,
    pub directory: PathBuf,
    pub id: String,
}

pub fn arguments() -> Result<Request, String> {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some("extract".as_ref()) {
        return Err("expected extract command".into());
    }
    let mut input = None;
    let mut directory = None;
    let mut id = None;
    let mut version = None;
    while let Some(flag) = args.next() {
        let value = args.next().ok_or("missing option value")?;
        match flag.to_str() {
            Some("--input") if input.is_none() => input = Some(PathBuf::from(value)),
            Some("--work-dir") if directory.is_none() => directory = Some(PathBuf::from(value)),
            Some("--run-id") if id.is_none() => id = value.into_string().ok(),
            Some("--protocol-version") if version.is_none() => version = value.into_string().ok(),
            _ => return Err("unknown or duplicate option".into()),
        }
    }
    let id = id
        .filter(|v| !v.is_empty() && v.len() <= 128)
        .ok_or("invalid run id")?;
    if version.as_deref() != Some("1") {
        return Err("unsupported protocol".into());
    }
    Ok(Request {
        input: input.ok_or("missing input")?,
        directory: directory.ok_or("missing work directory")?,
        id,
    })
}

pub fn send(id: &str, kind: &str, payload: Value) -> io::Result<()> {
    let mut event = payload;
    event["type"] = json!(kind);
    event["protocolVersion"] = json!(1);
    event["runId"] = json!(id);
    let mut stdout = io::stdout().lock();
    serde_json::to_writer(&mut stdout, &event)?;
    writeln!(stdout)?;
    stdout.flush()
}

pub fn listen(id: String) -> Receiver<()> {
    let (start, recv) = sync_channel(1);
    std::thread::spawn(move || {
        let mut stdin = io::stdin().lock();
        let mut started = false;
        loop {
            let mut bytes = Vec::new();
            let result = (&mut stdin).take(4097).read_until(b'\n', &mut bytes);
            if result.is_err() || bytes.len() > 4096 || bytes.last() != Some(&b'\n') {
                std::process::exit(2);
            }
            let Ok(message) = serde_json::from_slice::<Value>(&bytes) else {
                std::process::exit(2)
            };
            if message["runId"] != id
                || message["protocolVersion"] != 1
                || message["type"] != "start"
                || started
            {
                std::process::exit(2);
            }
            started = true;
            if start.send(()).is_err() {
                std::process::exit(2);
            }
        }
    });
    recv
}
