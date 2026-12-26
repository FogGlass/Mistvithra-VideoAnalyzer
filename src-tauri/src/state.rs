use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

use tokio_util::sync::CancellationToken;
use va_core::analysis::{AnalysisSession, FrameAnalysisResult, SessionHandle};
use va_core::ffmpeg::FfmpegManager;
use va_core::fonts::FontManager;
use va_core::paths::AppPaths;
use va_core::settings::SettingsStore;

pub struct ActiveJob {
    pub cancel: CancellationToken,
    pub file_path: String,
}

pub struct JobRegistry {
    pub active: Mutex<HashMap<String, ActiveJob>>,
    pub sessions: Mutex<VecDeque<(String, SessionHandle)>>,
    pub frame_jobs: Mutex<HashMap<String, CancellationToken>>,
    pub frame_results: Mutex<HashMap<String, FrameAnalysisResult>>,
}

impl JobRegistry {
    pub fn new() -> Self {
        Self {
            active: Mutex::new(HashMap::new()),
            sessions: Mutex::new(VecDeque::new()),
            frame_jobs: Mutex::new(HashMap::new()),
            frame_results: Mutex::new(HashMap::new()),
        }
    }

    pub fn insert_session(&self, id: &str, session: Arc<Mutex<AnalysisSession>>) {
        if let Ok(mut q) = self.sessions.lock() {
            q.retain(|(k, _)| k != id);
            q.push_back((id.to_string(), session));
            while q.len() > 4 {
                q.pop_front();
            }
        }
    }

    pub fn get_session(&self, id: &str) -> Option<SessionHandle> {
        self.sessions.lock().ok()?.iter().find(|(k, _)| k == id).map(|(_, s)| s.clone())
    }

    pub fn list_session_entries(&self) -> Vec<(String, SessionHandle)> {
        self.sessions.lock().map(|q| q.iter().rev().map(|(k, s)| (k.clone(), s.clone())).collect()).unwrap_or_default()
    }

    pub fn cancel_job(&self, job_id: &str) -> bool {
        if let Ok(mut m) = self.active.lock() {
            if let Some(j) = m.remove(job_id) {
                j.cancel.cancel();
                return true;
            }
        }
        false
    }

    pub fn cancel_all(&self) {
        if let Ok(mut m) = self.active.lock() {
            for (_, j) in m.drain() { j.cancel.cancel(); }
        }
        if let Ok(mut m) = self.frame_jobs.lock() {
            for (_, t) in m.drain() { t.cancel(); }
        }
    }

}

pub struct AppState {
    pub paths: AppPaths,
    pub settings: Arc<SettingsStore>,
    pub fonts: Arc<FontManager>,
    pub ffmpeg: Arc<FfmpegManager>,
    pub jobs: Arc<JobRegistry>,
}
