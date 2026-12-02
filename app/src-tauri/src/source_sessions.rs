use gim_native_core::{MobileSourceSession, NativeError, NativeErrorCode};
use std::sync::{atomic::AtomicBool, Arc, Mutex};

#[derive(Default)]
pub(crate) struct SourceSessions {
    inner: Mutex<ActiveSource>,
}
#[derive(Default)]
struct ActiveSource {
    generation: u64,
    current: Option<(String, Arc<AtomicBool>)>,
}
fn superseded() -> NativeError {
    NativeError::new(NativeErrorCode::SessionSuperseded, "工程会话已结束")
}
impl SourceSessions {
    pub fn begin(&self, id: String) -> MobileSourceSession {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((_, cancelled)) = state.current.take() {
            crate::storage::cancel_task(&cancelled);
        }
        state.generation += 1;
        state.current = Some((id.clone(), Arc::new(AtomicBool::new(false))));
        MobileSourceSession {
            source_sha256: id.clone(),
            id,
            generation: state.generation,
        }
    }

    pub fn with_current<T>(
        &self,
        session: &MobileSourceSession,
        action: impl FnOnce(&Arc<AtomicBool>) -> Result<T, NativeError>,
    ) -> Result<T, NativeError> {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let (id, cancelled) = state.current.as_ref().ok_or_else(superseded)?;
        if id != &session.id
            || id != &session.source_sha256
            || state.generation != session.generation
        {
            return Err(superseded());
        }
        action(cancelled)
    }

    pub fn read<T>(
        &self,
        session: &MobileSourceSession,
        action: impl FnOnce(&AtomicBool) -> Result<T, NativeError>,
    ) -> Result<T, NativeError> {
        let token = self.with_current(session, |cancelled| Ok(cancelled.clone()))?;
        let result = action(&token)?;
        self.with_current(session, |_| Ok(result))
    }

    pub fn close(&self, session: &MobileSourceSession) {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if state.generation == session.generation
            && state
                .current
                .as_ref()
                .is_some_and(|(id, _)| id == &session.id)
        {
            if let Some((_, flag)) = state.current.take() {
                crate::storage::cancel_task(&flag);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::Ordering;
    #[test]
    fn late_close_and_read_cannot_replace_the_next_session() {
        let sessions = SourceSessions::default();
        let first = sessions.begin("a".into());
        let token = sessions.with_current(&first, |t| Ok(t.clone())).unwrap();
        let second = sessions.begin("a".into());
        assert!(token.load(Ordering::Acquire));
        sessions.close(&first);
        assert!(sessions.read(&first, |_| Ok(())).is_err());
        assert!(sessions.read(&second, |_| Ok(())).is_ok());
    }
}
