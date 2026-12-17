//! Windows: SCM install/uninstall/dispatch, config-dir ACL, launching the agent in the user's session.

use crate::SERVICE_NAME;
use anyhow::{bail, Result};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use windows_service::service::{
    ServiceAccess, ServiceAction, ServiceActionType, ServiceControl, ServiceControlAccept, ServiceErrorControl, ServiceExitCode,
    ServiceFailureActions, ServiceFailureResetPeriod, ServiceInfo, ServiceStartType, ServiceState, ServiceStatus, ServiceType,
};
use windows_service::service_control_handler::{self, ServiceControlHandlerResult};
use windows_service::service_manager::{ServiceManager, ServiceManagerAccess};
use windows_service::{define_windows_service, service_dispatcher};
use windows_sys::Win32::Foundation::{CloseHandle, LocalFree, HANDLE, WAIT_OBJECT_0};
use windows_sys::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SetNamedSecurityInfoW, SDDL_REVISION_1, SE_FILE_OBJECT,
};
use windows_sys::Win32::Security::{
    GetSecurityDescriptorDacl, ACL, DACL_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR,
};
use windows_sys::Win32::System::Environment::{CreateEnvironmentBlock, DestroyEnvironmentBlock};
use windows_sys::Win32::System::RemoteDesktop::{WTSGetActiveConsoleSessionId, WTSLogoffSession, WTSQueryUserToken};
use windows_sys::Win32::System::Threading::{
    CreateProcessAsUserW, TerminateProcess, WaitForSingleObject, CREATE_UNICODE_ENVIRONMENT, PROCESS_INFORMATION, STARTUPINFOW,
};

fn wide(s: impl AsRef<std::ffi::OsStr>) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    s.as_ref().encode_wide().chain([0]).collect()
}

// ---------------- SCM ----------------

define_windows_service!(ffi_service_main, service_main);

pub fn run_service() -> Result<()> {
    service_dispatcher::start(SERVICE_NAME, ffi_service_main)?;
    Ok(())
}

fn status(state: ServiceState) -> ServiceStatus {
    ServiceStatus {
        service_type: ServiceType::OWN_PROCESS,
        current_state: state,
        controls_accepted: if state == ServiceState::Running {
            ServiceControlAccept::STOP | ServiceControlAccept::SHUTDOWN
        } else {
            ServiceControlAccept::empty()
        },
        exit_code: ServiceExitCode::Win32(0),
        checkpoint: 0,
        wait_hint: Duration::from_secs(5),
        process_id: None,
    }
}

fn service_main(_args: Vec<OsString>) {
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    let tx = std::sync::Mutex::new(Some(tx));
    let handler = move |c| match c {
        ServiceControl::Stop | ServiceControl::Shutdown => {
            if let Some(tx) = tx.lock().unwrap().take() {
                tx.send(()).ok();
            }
            ServiceControlHandlerResult::NoError
        }
        ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
        _ => ServiceControlHandlerResult::NotImplemented,
    };
    let h = match service_control_handler::register(SERVICE_NAME, handler) {
        Ok(h) => h,
        Err(e) => return logln!("register service handler: {e}"),
    };
    h.set_service_status(status(ServiceState::Running)).ok();
    if let Err(e) = crate::serve(true, async {
        rx.await.ok();
    }) {
        logln!("service: {e:#}");
    }
    h.set_service_status(status(ServiceState::Stopped)).ok();
}

pub fn install() -> Result<()> {
    let m = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT | ServiceManagerAccess::CREATE_SERVICE)?;
    let info = ServiceInfo {
        name: SERVICE_NAME.into(),
        display_name: "LanLab Student Service".into(),
        service_type: ServiceType::OWN_PROCESS,
        start_type: ServiceStartType::AutoStart,
        error_control: ServiceErrorControl::Normal,
        executable_path: std::env::current_exe()?,
        launch_arguments: vec!["run-service".into()],
        dependencies: vec![],
        account_name: None, // LocalSystem
        account_password: None,
    };
    let access = ServiceAccess::QUERY_STATUS | ServiceAccess::START | ServiceAccess::CHANGE_CONFIG;
    let s = match m.create_service(&info, access) {
        Ok(s) => s,
        Err(_) => {
            // already installed (upgrade): refresh its configuration
            let s = m.open_service(SERVICE_NAME, access)?;
            s.change_config(&info)?;
            s
        }
    };
    s.set_description("Connects this computer to the LanLab teacher and starts the LanLab Student app.")?;
    // recovery: restart 5 s after any failure (crash or error exit); the failure count resets after a day
    let restart = ServiceAction { action_type: ServiceActionType::Restart, delay: Duration::from_secs(5) };
    s.update_failure_actions(ServiceFailureActions {
        reset_period: ServiceFailureResetPeriod::After(Duration::from_secs(86_400)),
        reboot_msg: None,
        command: None,
        actions: Some(vec![restart.clone(), restart.clone(), restart]),
    })?;
    s.set_failure_actions_on_non_crash_failures(true)?;
    if s.query_status()?.current_state != ServiceState::Running {
        s.start::<&str>(&[])?;
    }
    println!("service {SERVICE_NAME} installed and started");
    Ok(())
}

pub fn uninstall() -> Result<()> {
    let m = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT)?;
    let s = m.open_service(SERVICE_NAME, ServiceAccess::QUERY_STATUS | ServiceAccess::STOP | ServiceAccess::DELETE)?;
    s.delete()?;
    if s.query_status()?.current_state != ServiceState::Stopped {
        s.stop()?;
    }
    let deadline = Instant::now() + Duration::from_secs(15);
    while s.query_status()?.current_state != ServiceState::Stopped {
        if Instant::now() > deadline {
            bail!("service did not stop in time");
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    println!("service {SERVICE_NAME} stopped and removed");
    Ok(())
}

// ---------------- config dir ACL ----------------

/// Only SYSTEM and Administrators, not inherited from %ProgramData%.
pub fn restrict_dir(dir: &Path) -> Result<()> {
    set_dacl(dir, "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)")
}

fn set_dacl(dir: &Path, sddl: &str) -> Result<()> {
    let sddl = wide(sddl);
    unsafe {
        let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), SDDL_REVISION_1, &mut sd, std::ptr::null_mut()) == 0 {
            bail!("SDDL: {}", std::io::Error::last_os_error());
        }
        let (mut present, mut defaulted, mut dacl) = (0, 0, std::ptr::null_mut::<ACL>());
        let ok = GetSecurityDescriptorDacl(sd, &mut present, &mut dacl, &mut defaulted);
        let err = if ok == 0 {
            std::io::Error::last_os_error().raw_os_error().unwrap_or(1) as u32
        } else {
            SetNamedSecurityInfoW(
                wide(dir).as_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                dacl,
                std::ptr::null(),
            )
        };
        LocalFree(sd as _);
        if err != 0 {
            bail!("cannot restrict {}: {}", dir.display(), std::io::Error::from_raw_os_error(err as i32));
        }
    }
    Ok(())
}

// ---------------- power ----------------

pub fn logoff_console() -> Result<()> {
    let sid = unsafe { WTSGetActiveConsoleSessionId() };
    if sid == u32::MAX || unsafe { WTSLogoffSession(std::ptr::null_mut(), sid, 0) } == 0 {
        bail!("log off: {}", std::io::Error::last_os_error());
    }
    Ok(())
}

// ---------------- agent in the user's session ----------------

pub struct Watcher(Arc<AtomicBool>);
impl Watcher {
    pub fn stop(&self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// Keep `lanlab-student.exe` (next to this exe) running in the active console session.
/// `agent_connected`: an agent (maybe started by hand) is already talking to us.
pub fn spawn_agent_watcher(agent_connected: impl Fn() -> bool + Send + 'static) -> Watcher {
    let stop = Arc::new(AtomicBool::new(false));
    let st = stop.clone();
    std::thread::spawn(move || {
        let exe: PathBuf = std::env::current_exe().map(|p| p.with_file_name("lanlab-student.exe")).unwrap_or_default();
        let mut child: Option<(u32, HANDLE)> = None;
        let mut last_err = String::new();
        while !st.load(Ordering::Relaxed) {
            let sid = unsafe { WTSGetActiveConsoleSessionId() };
            if let Some((s, h)) = child {
                let exited = unsafe { WaitForSingleObject(h, 0) } == WAIT_OBJECT_0;
                if exited || s != sid {
                    unsafe {
                        if !exited {
                            TerminateProcess(h, 0);
                        }
                        CloseHandle(h);
                    }
                    child = None;
                }
            }
            if child.is_none() && sid != u32::MAX && !agent_connected() {
                match unsafe { launch(sid, &exe) } {
                    Ok(h) => {
                        logln!("agent started in session {sid}");
                        last_err.clear();
                        child = Some((sid, h));
                    }
                    Err(e) => {
                        // e.g. nobody logged in yet: log once, keep trying
                        let e = e.to_string();
                        if e != last_err {
                            logln!("cannot start agent: {e}");
                            last_err = e;
                        }
                    }
                }
            }
            std::thread::sleep(Duration::from_secs(2));
        }
        if let Some((_, h)) = child {
            unsafe {
                TerminateProcess(h, 0);
                CloseHandle(h);
            }
        }
    });
    Watcher(stop)
}

unsafe fn launch(sid: u32, exe: &Path) -> Result<HANDLE> {
    if !exe.exists() {
        bail!("{} not found", exe.display());
    }
    let mut tok: HANDLE = std::ptr::null_mut();
    if WTSQueryUserToken(sid, &mut tok) == 0 {
        bail!("no user token for session {sid}: {}", std::io::Error::last_os_error());
    }
    // the user's environment, plus LANLAB_PROFILE when the service has one
    let mut env: Vec<u16> = Vec::new();
    let mut block = std::ptr::null_mut();
    if CreateEnvironmentBlock(&mut block, tok, 0) != 0 {
        let p = block as *const u16;
        let mut i = 0;
        while !(*p.add(i) == 0 && *p.add(i + 1) == 0) {
            i += 1;
        }
        env.extend_from_slice(std::slice::from_raw_parts(p, i + 1));
        DestroyEnvironmentBlock(block);
    }
    if let Ok(p) = std::env::var("LANLAB_PROFILE") {
        env.extend(wide(format!("LANLAB_PROFILE={p}")));
    }
    env.push(0);
    env.push(0);
    let mut si: STARTUPINFOW = std::mem::zeroed();
    si.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
    let mut desktop = wide("winsta0\\default");
    si.lpDesktop = desktop.as_mut_ptr();
    let mut pi: PROCESS_INFORMATION = std::mem::zeroed();
    let app = wide(exe);
    let mut cmd = wide(format!("\"{}\" --minimized", exe.display()));
    let cwd = wide(exe.parent().unwrap_or(Path::new(".")));
    let ok = CreateProcessAsUserW(
        tok,
        app.as_ptr(),
        cmd.as_mut_ptr(),
        std::ptr::null(),
        std::ptr::null(),
        0,
        CREATE_UNICODE_ENVIRONMENT,
        env.as_ptr() as _,
        cwd.as_ptr(),
        &si,
        &mut pi,
    );
    let err = std::io::Error::last_os_error();
    CloseHandle(tok);
    if ok == 0 {
        bail!("CreateProcessAsUser: {err}");
    }
    CloseHandle(pi.hThread);
    Ok(pi.hProcess)
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::Security::Authorization::{ConvertSecurityDescriptorToStringSecurityDescriptorW, GetNamedSecurityInfoW};

    fn dacl_sddl(dir: &Path) -> String {
        unsafe {
            let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
            let mut dacl = std::ptr::null_mut::<ACL>();
            let n = std::ptr::null_mut();
            let r = GetNamedSecurityInfoW(wide(dir).as_ptr(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, n, n, &mut dacl, std::ptr::null_mut(), &mut sd);
            assert_eq!(r, 0);
            let mut s = std::ptr::null_mut();
            assert_ne!(ConvertSecurityDescriptorToStringSecurityDescriptorW(sd, SDDL_REVISION_1, DACL_SECURITY_INFORMATION, &mut s, std::ptr::null_mut()), 0);
            let len = (0..).take_while(|&i| *s.add(i) != 0).count();
            let out = String::from_utf16_lossy(std::slice::from_raw_parts(s, len));
            LocalFree(s as _);
            LocalFree(sd as _);
            out
        }
    }

    #[test]
    fn restrict_dir_leaves_only_system_and_admins() {
        let d = std::env::temp_dir().join(format!("lanlab-acl-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        restrict_dir(&d).unwrap();
        let sddl = dacl_sddl(&d); // the owner may still read the DACL
        set_dacl(&d, "D:(A;OICI;FA;;;WD)").unwrap(); // give it back so it can be removed
        std::fs::remove_dir_all(&d).ok();
        assert!(sddl.starts_with("D:P"), "{sddl}");
        assert!(sddl.contains("(A;OICI;FA;;;SY)") && sddl.contains("(A;OICI;FA;;;BA)"), "{sddl}");
        assert_eq!(sddl.matches("(A;").count(), 2, "{sddl}");
    }
}
