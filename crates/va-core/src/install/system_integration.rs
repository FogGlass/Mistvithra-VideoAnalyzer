use std::path::{Path, PathBuf};

use crate::error::{CoreError, CoreResult};

/// All system integration is abstracted so sandbox tests use a strict no-op adapter and never
/// touch registry or Start Menu / Desktop shortcuts.
pub trait SystemIntegration: Send + Sync {
    fn create_shortcuts(&self, install_dir: &Path, desktop: bool, start_menu: bool) -> CoreResult<Vec<PathBuf>>;
    fn remove_shortcuts(&self, install_dir: &Path) -> CoreResult<u64>;
    fn register_uninstall(&self, install_dir: &Path, version: &str) -> CoreResult<()>;
    fn unregister_uninstall(&self) -> CoreResult<()>;
}

pub struct NoopSystemIntegration;

impl SystemIntegration for NoopSystemIntegration {
    fn create_shortcuts(&self, _install_dir: &Path, _desktop: bool, _start_menu: bool) -> CoreResult<Vec<PathBuf>> { Ok(Vec::new()) }
    fn remove_shortcuts(&self, _install_dir: &Path) -> CoreResult<u64> { Ok(0) }
    fn register_uninstall(&self, _install_dir: &Path, _version: &str) -> CoreResult<()> { Ok(()) }
    fn unregister_uninstall(&self) -> CoreResult<()> { Ok(()) }
}

/// HKCU-only integration. Never called unless `InstallOptions::allow_registry_and_shortcuts == true`.
/// Real execution tests are deferred until the user explicitly confirms registry/shortcut writes.
pub struct HkcuSystemIntegration;

#[cfg(windows)]
impl HkcuSystemIntegration {
    const UNINSTALL_KEY: &'static str = "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\VideoAnalyzer";

    fn desktop_dir(&self) -> CoreResult<PathBuf> {
        let appdata = std::env::var("USERPROFILE").map_err(|_| CoreError::invalid("无法解析用户目录"))?;
        Ok(PathBuf::from(appdata).join("Desktop"))
    }

    fn start_menu_dir(&self) -> CoreResult<PathBuf> {
        let appdata = std::env::var("APPDATA").map_err(|_| CoreError::invalid("无法解析 Roaming 目录"))?;
        Ok(PathBuf::from(appdata).join("Microsoft\\Windows\\Start Menu\\Programs"))
    }

    fn with_com<T>(f: impl FnOnce() -> windows::core::Result<T>) -> CoreResult<T> {
        use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
        unsafe {
            let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            if !hr.is_ok() {
                return Err(CoreError::new("COM_INIT_FAILED", format!("CoInitializeEx 失败 HRESULT=0x{:08X}", hr.0 as u32)));
            }
            let res = f();
            CoUninitialize();
            res.map_err(|e| CoreError::new("SHORTCUT_COM", e.to_string()))
        }
    }

    fn read_lnk_target(&self, lnk_path: &Path) -> CoreResult<Option<PathBuf>> {
        use windows::core::PCWSTR;
        use windows::Win32::System::Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER, STGM_READ};
        use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
        if !lnk_path.exists() { return Ok(None); }
        let lnk_w: Vec<u16> = lnk_path.to_string_lossy().encode_utf16().chain(std::iter::once(0)).collect();
        let target = Self::with_com(|| unsafe {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            let persist: IPersistFile = windows::core::Interface::cast(&link)?;
            persist.Load(PCWSTR(lnk_w.as_ptr()), STGM_READ)?;
            let mut buf = [0u16; 1024];
            link.GetPath(&mut buf, std::ptr::null_mut(), 0)?;
            let len = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
            Ok(PathBuf::from(String::from_utf16_lossy(&buf[..len])))
        })?;
        Ok(Some(target))
    }

    fn write_lnk(&self, lnk_path: &Path, target_exe: &Path, working_dir: &Path) -> CoreResult<()> {
        use windows::core::{Interface, PCWSTR};
        use windows::Win32::System::Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER};
        use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};

        if let Some(existing_target) = self.read_lnk_target(lnk_path)? {
            let inst_norm = working_dir.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
            let tgt_norm = existing_target.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
            if !tgt_norm.starts_with(&inst_norm) {
                return Err(CoreError::security(format!("快捷方式 {} 已存在且指向其他程序，拒绝覆盖", lnk_path.display())));
            }
        }

        let wide = |s: &Path| -> Vec<u16> { s.to_string_lossy().encode_utf16().chain(std::iter::once(0)).collect() };
        let target_w = wide(target_exe);
        let cwd_w = wide(working_dir);
        let lnk_w = wide(lnk_path);

        Self::with_com(|| unsafe {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            link.SetPath(PCWSTR(target_w.as_ptr()))?;
            link.SetWorkingDirectory(PCWSTR(cwd_w.as_ptr()))?;
            let persist: IPersistFile = link.cast()?;
            persist.Save(PCWSTR(lnk_w.as_ptr()), true)?;
            Ok(())
        })?;
        Ok(())
    }
}

#[cfg(windows)]
impl SystemIntegration for HkcuSystemIntegration {
    fn create_shortcuts(&self, install_dir: &Path, desktop: bool, start_menu: bool) -> CoreResult<Vec<PathBuf>> {
        let exe = install_dir.join("VideoAnalyzer.exe");
        let mut out = Vec::new();
        if desktop {
            let p = self.desktop_dir()?.join("Video Analyzer.lnk");
            self.write_lnk(&p, &exe, install_dir)?;
            out.push(p);
        }
        if start_menu {
            let p = self.start_menu_dir()?.join("Video Analyzer.lnk");
            self.write_lnk(&p, &exe, install_dir)?;
            out.push(p);
        }
        Ok(out)
    }

    fn remove_shortcuts(&self, install_dir: &Path) -> CoreResult<u64> {
        let mut n = 0;
        let inst_norm = install_dir.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
        for p in [self.desktop_dir()?.join("Video Analyzer.lnk"), self.start_menu_dir()?.join("Video Analyzer.lnk")] {
            if let Some(target) = self.read_lnk_target(&p)? {
                let tgt_norm = target.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
                if tgt_norm.starts_with(&inst_norm) {
                    std::fs::remove_file(&p)?;
                    n += 1;
                }
            }
        }
        Ok(n)
    }

    fn register_uninstall(&self, install_dir: &Path, version: &str) -> CoreResult<()> {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = hkcu.create_subkey(Self::UNINSTALL_KEY)?;
        key.set_value("DisplayName", &"Video Analyzer")?;
        key.set_value("DisplayVersion", &version)?;
        key.set_value("Publisher", &"Mistvithra")?;
        key.set_value("InstallLocation", &install_dir.to_string_lossy().to_string())?;
        let icon_path = install_dir.join("VideoAnalyzer.exe").to_string_lossy().to_string();
        key.set_value("DisplayIcon", &format!("{},0", icon_path))?;
        let uninst = install_dir.join("VideoAnalyzer-Maintenance.exe").to_string_lossy().to_string();
        key.set_value("UninstallString", &format!("\"{}\" --mode uninstall --install-dir \"{}\"", uninst, install_dir.to_string_lossy()))?;
        key.set_value("NoModify", &1u32)?;
        key.set_value("NoRepair", &1u32)?;
        Ok(())
    }

    fn unregister_uninstall(&self) -> CoreResult<()> {
        use winreg::enums::{HKEY_CURRENT_USER, KEY_WRITE};
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        // Delete subkey without recursive delete of anything outside our exact key.
        let base = hkcu.open_subkey_with_flags("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall", KEY_WRITE);
        if let Ok(b) = base {
            match b.delete_subkey(Self::UNINSTALL_KEY.rsplit_once('\\').map(|x| x.1).unwrap_or("VideoAnalyzer")) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e.into()),
            }
        }
        Ok(())
    }
}
