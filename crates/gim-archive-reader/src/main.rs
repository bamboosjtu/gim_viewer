mod extract;
mod protocol;
use serde_json::json;

fn main() {
    let request = protocol::arguments().unwrap_or_else(|err| {
        eprintln!("{err}");
        std::process::exit(2);
    });
    let start = protocol::listen(request.id.clone());
    let ready = json!({"readerVersion":env!("CARGO_PKG_VERSION")});
    if protocol::send(&request.id, "ready", ready).is_err() || start.recv().is_err() {
        std::process::exit(2);
    }
    match extract::extract(&request) {
        Ok(receipt) if protocol::send(&request.id, "published", receipt.clone()).is_ok() => (),
        Ok(_) => std::process::exit(2),
        Err(error) => {
            let _ = protocol::send(
                &request.id,
                "error",
                json!({"stage":"extract","code":error.code,"message":error.message}),
            );
            std::process::exit(2);
        }
    }
}
