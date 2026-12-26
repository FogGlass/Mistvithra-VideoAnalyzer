use regex::Regex;
use serde::{Deserialize, Serialize};
use std::time::Duration;

use crate::error::{CoreError, CoreResult};
use crate::util::now_unix_secs;

pub const OFFICIAL_PAGE_URL: &str = "https://www.gyan.dev/ffmpeg/builds/";
pub const UPSTREAM_FFMPEG_DOWNLOAD_PAGE: &str = "https://ffmpeg.org/download.html";
pub const UPSTREAM_FFMPEG_RELEASES_URL: &str = "https://ffmpeg.org/releases/";

/// Metadata page URL is the official discovery entry point; version number, archive href,
/// SHA256 href and SHA256 value are ALL parsed live from the publisher page and its linked files.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegRelease {
    pub version: String,
    pub archive_name: String,
    pub archive_url: String,
    pub sha256_url: String,
    pub sha256: String,
    pub source_page_url: String,
    pub source_commit_url: Option<String>,
    pub upstream_releases_url: String,
    pub license: String,
    pub fetched_at_unix: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedReleaseLinks {
    pub archive_url: String,
    pub sha256_url: String,
    pub ver_url: String,
    pub source_commit_url: Option<String>,
}

fn extract_hrefs(html: &str) -> Vec<String> {
    let re = Regex::new(r#"(?i)href\s*=\s*"([^"]+)""#).unwrap();
    re.captures_iter(html).filter_map(|c| c.get(1).map(|m| m.as_str().trim().to_string())).collect()
}

fn assert_trusted_gyan_url(raw: &str) -> CoreResult<url::Url> {
    let u = url::Url::parse(raw).map_err(|e| CoreError::security(format!("官方页面中的 URL 无法解析: {raw} ({e})")))?;
    if u.scheme() != "https" || u.host_str() != Some("www.gyan.dev") {
        return Err(CoreError::security(format!("下载/校验链接不在允许的可信域 www.gyan.dev 内: {raw}")));
    }
    Ok(u)
}

/// Parse ONLY the official "latest release" block; strictly refuse essentials, shared, and git builds.
pub fn parse_gyan_release_links(html: &str) -> CoreResult<ParsedReleaseLinks> {
    let lower = html.to_lowercase();
    let start = lower.find("latest release").ok_or_else(|| CoreError::parse("官方构建页未找到 latest release 区块，页面结构可能已变化"))?;
    let rest = &html[start..];
    let end_rel = lower[start..].find("previous release").unwrap_or(rest.len().min(30_000)).min(30_000);
    let section = &rest[..end_rel];
    let hrefs = extract_hrefs(section);

    // Exact anchor href whose filename is exactly ffmpeg-release-full.7z (no -shared, no -essentials, no git).
    let archive_href = hrefs.iter().find(|h| {
        h.rsplit('/').next() == Some("ffmpeg-release-full.7z")
    }).cloned().ok_or_else(|| CoreError::parse("官方 Release 区块未找到精确的 Release Full Static (.7z) 下载链接（拒绝使用 Essentials/Shared/Nightly 替代）"))?;

    let sha_href = hrefs.iter().find(|h| {
        h.rsplit('/').next() == Some("ffmpeg-release-full.7z.sha256")
    }).cloned().ok_or_else(|| CoreError::parse("官方 Release Full 链接旁未找到对应的 .sha256 校验文件链接"))?;

    let ver_href = hrefs.iter().find(|h| {
        h.rsplit('/').next() == Some("ffmpeg-release-full.7z.ver")
    }).cloned().ok_or_else(|| CoreError::parse("官方 Release Full 链接旁未找到对应的 .ver 版本文件链接"))?;

    assert_trusted_gyan_url(&archive_href)?;
    assert_trusted_gyan_url(&sha_href)?;
    assert_trusted_gyan_url(&ver_href)?;

    let commit_re = Regex::new(r"https://github\.com/FFmpeg/FFmpeg/commit/[0-9a-fA-F]{7,40}").unwrap();
    let source_commit_url = commit_re.find(section).map(|m| m.as_str().to_string());

    Ok(ParsedReleaseLinks { archive_url: archive_href, sha256_url: sha_href, ver_url: ver_href, source_commit_url })
}

pub fn html_to_plain_text(html: &str) -> String {
    let tag_re = Regex::new(r"(?s)<[^>]*>").unwrap();
    tag_re.replace_all(html, " ").split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn verify_static_gplv3_notice(html: &str) -> bool {
    let plain = html_to_plain_text(html).to_lowercase();
    plain.contains("static and licensed as gplv3")
}

pub fn parse_sha256_text(text: &str) -> CoreResult<String> {
    let re = Regex::new(r"(?i)\b[0-9a-f]{64}\b").unwrap();
    re.find(text).map(|m| m.as_str().to_ascii_lowercase()).ok_or_else(|| CoreError::parse(".sha256 文件中未找到 64 位十六进制哈希值"))
}

pub fn parse_version_text(text: &str) -> CoreResult<String> {
    let v = text.trim();
    let re = Regex::new(r"^[0-9]+(\.[0-9]+)*$").unwrap();
    if !re.is_match(v) { return Err(CoreError::parse(format!(".ver 文件版本格式异常: {v}"))); }
    Ok(v.to_string())
}

pub fn official_http_client() -> CoreResult<reqwest::Client> {
    let policy = reqwest::redirect::Policy::custom(|attempt| {
        let trusted_host = attempt.url().host_str() == Some("www.gyan.dev");
        if attempt.previous().len() >= 4 || !trusted_host {
            attempt.stop()
        } else {
            attempt.follow()
        }
    });
    let mut b = reqwest::Client::builder()
        .redirect(policy)
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(45))
        .user_agent("VideoAnalyzer/0.1 (Windows x64 desktop; independent FFmpeg release fetch)");
    if let Some(p) = env_https_proxy() {
        if let Ok(proxy) = reqwest::Proxy::all(&p) { b = b.proxy(proxy); }
    }
    b.build().map_err(CoreError::from)
}

fn env_https_proxy() -> Option<String> {
    for k in ["HTTPS_PROXY", "https_proxy"] {
        if let Ok(v) = std::env::var(k) {
            if !v.trim().is_empty() { return Some(v); }
        }
    }
    None
}

pub fn streaming_http_client(direct_no_proxy: bool) -> CoreResult<reqwest::Client> {
    let policy = reqwest::redirect::Policy::custom(|attempt| {
        let trusted_host = attempt.url().host_str() == Some("www.gyan.dev");
        if attempt.previous().len() >= 4 || !trusted_host {
            attempt.stop()
        } else {
            attempt.follow()
        }
    });
    let mut b = reqwest::Client::builder()
        .redirect(policy)
        .pool_max_idle_per_host(0) // never reuse a slow TCP connection across Range resume attempts
        .connect_timeout(Duration::from_secs(20))
        .user_agent("VideoAnalyzer/0.1 (Windows x64 desktop; independent FFmpeg release download)");
    if direct_no_proxy {
        b = b.no_proxy();
    } else if let Some(p) = env_https_proxy() {
        if let Ok(proxy) = reqwest::Proxy::all(&p) { b = b.proxy(proxy); }
    }
    b.build().map_err(CoreError::from)
}

pub async fn resolve_latest_release() -> CoreResult<FfmpegRelease> {
    let client = official_http_client()?;
    let html = client.get(OFFICIAL_PAGE_URL).send().await?.error_for_status()?.text().await?;
    let links = parse_gyan_release_links(&html)?;

    let sha_text = client.get(&links.sha256_url).send().await?.error_for_status()?.text().await?;
    let sha256 = parse_sha256_text(&sha_text)?;

    let ver_text = client.get(&links.ver_url).send().await?.error_for_status()?.text().await?;
    let version = parse_version_text(&ver_text)?;

    if !verify_static_gplv3_notice(&html) {
        return Err(CoreError::parse("官方构建页许可证说明发生变动（未确认 static builds GPLv3 声明），出于合规安全暂停自动下载，请人工核实"));
    }

    Ok(FfmpegRelease {
        version,
        archive_name: "ffmpeg-release-full.7z".to_string(),
        archive_url: links.archive_url,
        sha256_url: links.sha256_url,
        sha256,
        source_page_url: OFFICIAL_PAGE_URL.to_string(),
        source_commit_url: links.source_commit_url,
        upstream_releases_url: UPSTREAM_FFMPEG_RELEASES_URL.to_string(),
        license: "GPL-3.0 (官方构建页声明 static builds licensed as GPLv3)".to_string(),
        fetched_at_unix: now_unix_secs(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strict_release_full_parser_rejects_shared_essentials_and_git() {
        let html = r#"
          <div>git master branch build <a href="https://www.gyan.dev/ffmpeg/builds/ffmpeg-git-full.7z">ffmpeg-git-full.7z</a></div>
          <h2>latest release</h2> version: 9.1
          <a href="https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.7z">ffmpeg-release-essentials.7z</a>
          <a href="https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-full-shared.7z">ffmpeg-release-full-shared.7z</a>
          <a href="https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-full.7z">ffmpeg-release-full.7z</a>
          <a href="https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-full.7z.ver">.ver</a>
          <a href="https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-full.7z.sha256">.sha256</a>
          <a href="https://github.com/FFmpeg/FFmpeg/commit/74e4393595">source code</a>
          <h2>previous release</h2>
          <a href="https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.0.2-full_build.7z">ffmpeg-9.0.2-full_build.7z</a>
        "#;
        let parsed = parse_gyan_release_links(html).unwrap();
        assert_eq!(parsed.archive_url, "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-full.7z");
        assert_eq!(parsed.sha256_url, "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-full.7z.sha256");
        assert!(parsed.source_commit_url.unwrap().ends_with("74e4393595"));

        // Missing full release must NOT silently fall back to shared/essentials/git.
        let no_full = html.replace("href=\"https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-full.7z\"", "href=\"https://www.gyan.dev/ffmpeg/builds/removed\"");
        assert!(parse_gyan_release_links(&no_full).is_err());
    }

    #[test]
    fn sha256_and_version_parsers_strict() {
        assert_eq!(parse_sha256_text("1a86f2c8b51b4990ae9a0b0f8bd4f345f5c79389d293ac3fda128a58ec507b16\n").unwrap().len(), 64);
        assert!(parse_sha256_text("not a hash").is_err());
        assert_eq!(parse_version_text("9.1\n").unwrap(), "9.1");
        assert!(parse_version_text("latest").is_err());
    }

    #[test]
    fn gplv3_notice_parser_handles_inline_html_tags() {
        let html = r#"<p>All builds are <span class="code-inline">64-bit</span>, <span class="code-inline">static</span> and licensed as <span class="code-inline">GPLv3</span>;</p>"#;
        assert!(verify_static_gplv3_notice(html));
        assert!(!verify_static_gplv3_notice("<p>shared and licensed as LGPLv3</p>"));
    }

    #[test]
    fn cached_real_page_parses_live_format() {
        let p = "E:\\Workbuddy Projects\\.cache\\ffmpeg-source\\builds.html";
        if std::path::Path::new(p).exists() {
            let html = std::fs::read_to_string(p).unwrap();
            let parsed = parse_gyan_release_links(&html).unwrap();
            assert!(parsed.archive_url.ends_with("ffmpeg-release-full.7z"));
            assert!(!parsed.archive_url.contains("shared"));
        }
    }
}
