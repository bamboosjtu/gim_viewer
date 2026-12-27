//! Own-process-tree sampler, independent of WebView event-loop responsiveness.
#[cfg(windows)]
#[path = "../src/windows_process_tree.rs"]
mod windows_process_tree;

#[cfg(windows)]
fn main() {
    use std::{
        ffi::c_void,
        io::{self, BufRead, Write},
        sync::mpsc,
        time::{Duration, Instant},
    };
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
        fn WaitForSingleObject(handle: *mut c_void, ms: u32) -> u32;
        fn CloseHandle(handle: *mut c_void) -> i32;
        fn QueryPerformanceCounter(value: *mut i64) -> i32;
        fn QueryPerformanceFrequency(value: *mut i64) -> i32;
        fn QueryFullProcessImageNameW(
            handle: *mut c_void,
            flags: u32,
            name: *mut u16,
            size: *mut u32,
        ) -> i32;
    }
    let args: Vec<String> = std::env::args().collect();
    let pid: u32 = args
        .get(1)
        .and_then(|value| value.parse().ok())
        .expect("owned root PID required");
    let expected = args
        .get(2)
        .expect("owned executable required")
        .replace('/', "\\")
        .to_lowercase();
    // Hold the root handle throughout sampling, preventing PID reuse ambiguity.
    let handle = unsafe { OpenProcess(0x0010_1000, 0, pid) };
    if handle.is_null() {
        return;
    }
    let mut name = [0u16; 32768];
    let mut len = name.len() as u32;
    let matched = unsafe { QueryFullProcessImageNameW(handle, 0, name.as_mut_ptr(), &mut len) }
        != 0
        && String::from_utf16_lossy(&name[..len as usize]).to_lowercase() == expected;
    if !matched {
        unsafe {
            CloseHandle(handle);
        }
        return;
    }
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines() {
            let Ok(value) = line else { break };
            if send.send(value).is_err() {
                break;
            }
        }
    });
    let interval = if args.get(3).is_some_and(|arg| arg == "--diagnostic") {
        Duration::from_millis(250)
    } else {
        Duration::from_secs(1)
    };
    let origin = Instant::now();
    let mut checkpoint = "start".to_string();
    loop {
        if unsafe { WaitForSingleObject(handle, 0) } != 258 {
            break;
        }
        let started = Instant::now();
        let mut private_by_pid = std::collections::BTreeMap::new();
        let mut take = || {
            private_by_pid.clear();
            windows_process_tree::snapshot_with(pid, |id, bytes| {
                private_by_pid.insert(id, bytes);
            })
        };
        let mut sample = take();
        for _ in 0..2 {
            if sample.available {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
            sample = take();
        }
        let (mut qpc, mut frequency) = (0i64, 0i64);
        unsafe {
            QueryPerformanceCounter(&mut qpc);
            QueryPerformanceFrequency(&mut frequency);
        }
        let row = serde_json::json!({"scope":"process-tree","method":"native-independent-private-bytes","quality":"runtime-sampled",
            "availability":if sample.available{"available"}else{"unavailable"},"bytes":sample.private_bytes,"workingSetBytes":sample.rss_bytes,
            "privateByPid":sample.available.then_some(private_by_pid),
            "processCount":sample.process_count,"processInstances":sample.process_instances,
            "creationTimeUnit":"windows-filetime-100ns","qpc":qpc,"qpcFrequency":frequency,"rootPrivateBytes":sample.root_private_bytes,
            "reason":sample.reason,"source":sample.source,"atMs":origin.elapsed().as_secs_f64()*1000.0,
            "sampleDelayMs":started.elapsed().as_secs_f64()*1000.0,"clockId":"native-sampler","checkpoint":checkpoint});
        if writeln!(io::stdout(), "{}", row).is_err() {
            break;
        }
        let _ = io::stdout().flush();
        match receive.recv_timeout(interval) {
            Ok(value) if value == "stop" => break,
            Ok(value) => checkpoint = value,
            Err(mpsc::RecvTimeoutError::Timeout) => checkpoint = "periodic".into(),
            Err(_) => break,
        }
    }
    unsafe {
        CloseHandle(handle);
    }
}

#[cfg(not(windows))]
fn main() {
    println!("{{\"availability\":\"unsupported\",\"bytes\":null,\"reason\":\"windows-required\"}}");
}
