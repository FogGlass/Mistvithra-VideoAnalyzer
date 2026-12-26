//! Pure-Rust domain & infrastructure core for Video Analyzer.
//! Independent of Tauri, HTTP UI and window types (mirrors VideoEye's layered domain rule).

pub mod error;
pub mod util;
pub mod paths;
pub mod settings;
pub mod fonts;
pub mod analysis;
pub mod ffmpeg;
pub mod install;

pub use error::{CoreError, CoreResult};
