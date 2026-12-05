use gim_native_core::{NativeError, NativeErrorCode};
use std::{
    collections::HashMap,
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, MutexGuard,
    },
    thread,
    time::Duration,
};

#[derive(Default)]
struct Slot {
    claimed: bool,
    cancelled: bool,
    child: Option<Child>,
}

#[derive(Default)]
pub(super) struct PluginRuns {
    next: AtomicU64,
    slots: Mutex<HashMap<u64, Arc<Mutex<Slot>>>>,
}

pub(super) struct PluginRun<'a> {
    owner: &'a PluginRuns,
    id: u64,
    slot: Arc<Mutex<Slot>>,
}

fn unavailable() -> NativeError {
    NativeError::new(NativeErrorCode::Internal, "插件运行状态不可用")
}

fn cancelled() -> NativeError {
    NativeError::new(NativeErrorCode::Cancelled, "插件请求已取消")
}

impl PluginRuns {
    pub fn reserve(&self) -> Result<u64, NativeError> {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        self.slots
            .lock()
            .map_err(|_| unavailable())?
            .insert(id, Arc::new(Mutex::new(Slot::default())));
        Ok(id)
    }

    pub fn claim(&self, id: u64) -> Result<PluginRun<'_>, NativeError> {
        let slots = self.slots.lock().map_err(|_| unavailable())?;
        let slot = slots.get(&id).ok_or_else(cancelled)?;
        let mut state = slot.lock().map_err(|_| unavailable())?;
        if state.claimed {
            return Err(NativeError::new(
                NativeErrorCode::InvalidInput,
                "插件请求已开始",
            ));
        }
        state.claimed = true;
        Ok(PluginRun {
            owner: self,
            id,
            slot: Arc::clone(slot),
        })
    }

    pub fn cancel(&self, id: u64) {
        let slot = self
            .slots
            .lock()
            .ok()
            .and_then(|mut slots| slots.remove(&id));
        if let Some(slot) = slot {
            stop(&slot);
        }
    }

    pub fn cancel_all(&self) {
        if let Ok(mut slots) = self.slots.lock() {
            for (_, slot) in slots.drain() {
                stop(&slot);
            }
        }
    }
}

fn stop(slot: &Mutex<Slot>) {
    if let Ok(mut state) = slot.lock() {
        state.cancelled = true;
        if let Some(child) = state.child.as_mut() {
            let _ = child.kill();
        }
    }
}

impl PluginRun<'_> {
    pub fn cancel(&self) {
        self.owner.cancel(self.id);
    }

    fn state(&self) -> Result<MutexGuard<'_, Slot>, NativeError> {
        self.slot.lock().map_err(|_| unavailable())
    }

    pub fn start(&self, command: &mut Command) -> Result<(ChildStdin, ChildStdout), NativeError> {
        let mut state = self.state()?;
        if state.cancelled {
            return Err(cancelled());
        }
        let child = state.child.insert(command.spawn()?);
        let stdin = child.stdin.take().ok_or_else(unavailable)?;
        let stdout = child.stdout.take().ok_or_else(unavailable)?;
        Ok((stdin, stdout))
    }

    pub fn wait(&self) -> Result<(), NativeError> {
        loop {
            {
                let mut state = self.state()?;
                if state.cancelled {
                    return Err(cancelled());
                }
                if state
                    .child
                    .as_mut()
                    .ok_or_else(unavailable)?
                    .try_wait()?
                    .is_some()
                {
                    return Ok(());
                }
            }
            thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for PluginRun<'_> {
    fn drop(&mut self) {
        self.owner.cancel(self.id);
        let child = self.state().ok().and_then(|mut state| state.child.take());
        if let Some(mut child) = child {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::process::Stdio;

    #[test]
    fn rejects_cancelled_reservations_and_duplicate_claims() {
        let active = PluginRuns::default();
        let cancelled = active.reserve().unwrap();
        active.cancel(cancelled);
        assert!(active.claim(cancelled).is_err());
        let waiting = active.reserve().unwrap();
        let run = active.claim(waiting).unwrap();
        assert!(active.claim(waiting).is_err());
        drop(run);
        assert!(active.claim(waiting).is_err());
    }

    #[test]
    fn cancel_can_reap_a_child_that_sent_output_but_has_not_exited() {
        let active = PluginRuns::default();
        let id = active.reserve().unwrap();
        let run = active.claim(id).unwrap();
        let mut command = Command::new("node");
        command
            .args(["-e", "console.log('ready'); setTimeout(() => {}, 2000)"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        let (_, stdout) = run.start(&mut command).unwrap();
        let mut line = String::new();
        BufReader::new(stdout).read_line(&mut line).unwrap();
        assert_eq!(line.trim(), "ready");
        thread::scope(|scope| {
            let waiter = scope.spawn(|| run.wait());
            thread::sleep(Duration::from_millis(40));
            active.cancel(id);
            assert_eq!(
                waiter.join().unwrap().unwrap_err().code,
                NativeErrorCode::Cancelled
            );
        });
    }
}
