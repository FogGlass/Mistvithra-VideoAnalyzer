//! Payload packer & classic Ed25519 minisign signing tool (workspace/E-drive tooling only).
//! Usage:
//!   pack_payload keygen <out_dir_on_E>
//!   pack_payload pack <source_dir_on_E> <out_zip_on_E> [--key <secret_key_file>] [--version <x.y.z>]
//! Produces:
//!   <out_zip>, <out_zip>.sha256, and when signed <out_zip>.minisig + <out_zip>.pubkey
use std::path::{Path, PathBuf};

fn ensure_e_path(p: &Path) {
    let s = p.to_string_lossy().replace('/', "\\");
    assert!(s.to_uppercase().starts_with("E:\\"), "Refusing to write outside E: drive: {}", p.display());
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mode = args.get(1).map(String::as_str).unwrap_or("");
    match mode {
        "keygen" => {
            let out_dir = PathBuf::from(args.get(2).expect("usage: pack_payload keygen <out_dir_on_E>"));
            ensure_e_path(&out_dir);
            std::fs::create_dir_all(&out_dir).unwrap();
            let kp = minisign::KeyPair::generate_unencrypted_keypair().expect("generate minisign keypair");
            let sk_str: String = kp.sk.to_box(None).expect("sk box").into();
            let pk_b64 = kp.pk.to_base64();
            let pk_box_str: String = kp.pk.to_box().expect("pk box").into();
            std::fs::write(out_dir.join("minisign.key"), sk_str).unwrap();
            std::fs::write(out_dir.join("minisign.pub.b64"), format!("{}\n", pk_b64)).unwrap();
            std::fs::write(out_dir.join("minisign.pub"), pk_box_str).unwrap();
            println!("{}", serde_json::json!({ "publicKey": pk_b64, "keyDir": out_dir.to_string_lossy() }));
        }
        "pack" => {
            let src = PathBuf::from(args.get(2).expect("usage: pack_payload pack <src> <zip>"));
            let out = PathBuf::from(args.get(3).expect("usage: pack_payload pack <src> <zip>"));
            ensure_e_path(&src);
            ensure_e_path(&out);
            let mut key_path: Option<PathBuf> = None;
            let mut version_override: Option<String> = None;
            let mut i = 4;
            while i < args.len() {
                match args[i].as_str() {
                    "--key" if i + 1 < args.len() => { key_path = Some(PathBuf::from(&args[i + 1])); i += 1; }
                    "--version" if i + 1 < args.len() => { version_override = Some(args[i + 1].clone()); i += 1; }
                    _ => {}
                }
                i += 1;
            }
            if let Some(v) = &version_override {
                // VERSION.txt is inside the payload manifest so installed version is self-describing.
                std::fs::write(src.join("VERSION.txt"), format!("{}\n", v.trim())).unwrap();
            }
            let (sha, manifest) = va_core::install::pack_payload_zip(&src, &out).expect("pack payload zip");
            std::fs::write(format!("{}.sha256", out.to_string_lossy()), format!("{}\n", sha)).unwrap();

            let mut signed = false;
            let mut pk_b64_out: Option<String> = None;
            if let Some(kp) = key_path {
                ensure_e_path(&kp);
                let sk_text = std::fs::read_to_string(&kp).expect("read minisign secret key text");
                let sk = minisign::SecretKey::from_unencrypted_box(sk_text.into()).expect("read unencrypted minisign secret key");
                let f = std::fs::File::open(&out).unwrap();
                let pk = minisign::PublicKey::from_file(kp.with_file_name("minisign.pub")).ok();
                let pk_ref = pk.as_ref();
                let sig_box = minisign::sign(pk_ref, &sk, f, None, Some("Video Analyzer payload")).expect("sign payload");
                let sig_text = sig_box.to_string();
                std::fs::write(format!("{}.minisig", out.to_string_lossy()), &sig_text).unwrap();
                // Derive base64 public key from minisign.pub.b64 if present, else compute from pk.
                let b64_file = kp.with_file_name("minisign.pub.b64");
                let pk_b64 = if b64_file.is_file() {
                    std::fs::read_to_string(&b64_file).unwrap().trim().to_string()
                } else {
                    pk.as_ref().expect("minisign.pub next to secret key required for pubkey export").to_base64()
                };
                // Sanity check: our verifier accepts what we just wrote BEFORE reporting success.
                va_core::install::payload::verify_minisign_bytes(&std::fs::read(&out).unwrap(), &sig_text, &pk_b64)
                    .expect("self-check minisign signature must pass");
                std::fs::write(format!("{}.pubkey", out.to_string_lossy()), format!("{}\n", pk_b64)).unwrap();
                signed = true;
                pk_b64_out = Some(pk_b64);
            }

            println!("{}", serde_json::json!({
                "zip": out.to_string_lossy(),
                "sha256": sha,
                "version": manifest.version,
                "files": manifest.files.len(),
                "signed": signed,
                "publicKey": pk_b64_out,
            }));
        }
        _ => {
            eprintln!("usage: pack_payload keygen <dir> | pack <src_dir> <out_zip> [--key <key>] [--version <ver>]");
            std::process::exit(2);
        }
    }
}
