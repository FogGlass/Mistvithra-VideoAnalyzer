use std::path::{Path, PathBuf};

fn copy_or_placeholder(src: &Path, dst: &Path, placeholder: &[u8]) {
    if src.is_file() {
        std::fs::copy(src, dst).expect("copy embedded payload build input to OUT_DIR");
        println!("cargo:rerun-if-changed={}", src.display());
    } else {
        std::fs::write(dst, placeholder).expect("write placeholder embedded file");
    }
}

fn main() {
    println!("cargo:rustc-check-cfg=cfg(va_embedded_payload)");
    println!("cargo:rerun-if-env-changed=VA_EMBEDDED_PAYLOAD_ZIP");
    println!("cargo:rerun-if-env-changed=VA_EMBEDDED_VERSION_FILE");
    println!("cargo:rerun-if-env-changed=VA_EMBEDDED_UNCOMPRESSED_FILE");

    let out_dir = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
    let mut embedded_ok = false;

    if let Ok(zip_path) = std::env::var("VA_EMBEDDED_PAYLOAD_ZIP") {
        let zp = PathBuf::from(&zip_path);
        if zp.is_file() {
            let base = zp.to_string_lossy().to_string();
            copy_or_placeholder(&zp, &out_dir.join("embedded-payload.zip"), b"");
            copy_or_placeholder(Path::new(&format!("{}.sha256", base)), &out_dir.join("embedded-payload.sha256"), b"");
            copy_or_placeholder(Path::new(&format!("{}.minisig", base)), &out_dir.join("embedded-payload.minisig"), b"");
            copy_or_placeholder(Path::new(&format!("{}.pubkey", base)), &out_dir.join("embedded-payload.pubkey"), b"");
            embedded_ok = true;
        }
    }
    if !embedded_ok {
        std::fs::write(out_dir.join("embedded-payload.zip"), b"").unwrap();
        std::fs::write(out_dir.join("embedded-payload.sha256"), b"").unwrap();
        std::fs::write(out_dir.join("embedded-payload.minisig"), b"").unwrap();
        std::fs::write(out_dir.join("embedded-payload.pubkey"), b"").unwrap();
    }

    if let Ok(vf) = std::env::var("VA_EMBEDDED_VERSION_FILE") {
        copy_or_placeholder(Path::new(&vf), &out_dir.join("embedded-version.txt"), b"0.0.0");
    } else {
        std::fs::write(out_dir.join("embedded-version.txt"), b"0.0.0").unwrap();
    }
    if let Ok(uf) = std::env::var("VA_EMBEDDED_UNCOMPRESSED_FILE") {
        copy_or_placeholder(Path::new(&uf), &out_dir.join("embedded-uncompressed.txt"), b"0");
    } else {
        std::fs::write(out_dir.join("embedded-uncompressed.txt"), b"0").unwrap();
    }

    if embedded_ok {
        println!("cargo:rustc-cfg=va_embedded_payload");
    }

    tauri_build::build()
}
