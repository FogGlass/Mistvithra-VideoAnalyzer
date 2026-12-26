use serde::{Deserialize, Serialize};
use std::fmt;

/// Uniform serializable error returned by the pure-Rust core and Tauri commands.
/// Frontend receives `{ code, message }` and never has to parse Rust debug strings.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CoreError {
    pub code: String,
    pub message: String,
}

impl CoreError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self { code: code.to_string(), message: message.into() }
    }
    pub fn invalid(message: impl Into<String>) -> Self { Self::new("INVALID_INPUT", message) }
    pub fn security(message: impl Into<String>) -> Self { Self::new("SECURITY_REJECTED", message) }
    pub fn cancelled() -> Self { Self::new("CANCELLED", "操作已取消") }
    pub fn ffmpeg_missing() -> Self { Self::new("FFMPEG_MISSING", "独立 FFmpeg 运行环境尚未安装或未通过验证") }
    pub fn checksum(expected: impl Into<String>, actual: impl Into<String>) -> Self {
        Self {
            code: "CHECKSUM_MISMATCH".to_string(),
            message: format!("SHA256 校验失败：期望 {}，实际 {}", expected.into(), actual.into()),
        }
    }
    pub fn http(message: impl Into<String>) -> Self { Self::new("HTTP_ERROR", message) }
    pub fn parse(message: impl Into<String>) -> Self { Self::new("PARSE_ERROR", message) }
    pub fn probe(message: impl Into<String>) -> Self { Self::new("FFPROBE_FAILED", message) }
    pub fn task(message: impl Into<String>) -> Self { Self::new("TASK_STATE", message) }
    pub fn font(message: impl Into<String>) -> Self { Self::new("FONT_ERROR", message) }
}

impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for CoreError {}

impl From<std::io::Error> for CoreError {
    fn from(e: std::io::Error) -> Self { Self::new("IO_ERROR", e.to_string()) }
}

impl From<reqwest::Error> for CoreError {
    fn from(e: reqwest::Error) -> Self {
        if e.is_timeout() { Self::new("HTTP_TIMEOUT", e.to_string()) }
        else { Self::http(e.to_string()) }
    }
}

impl From<serde_json::Error> for CoreError {
    fn from(e: serde_json::Error) -> Self { Self::parse(e.to_string()) }
}

pub type CoreResult<T> = Result<T, CoreError>;
