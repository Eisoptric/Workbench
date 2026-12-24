//! The graphics processors a sandboxed program computes on. On Linux bubblewrap gives a program a `/dev` of its own with
//! none of the computer's devices in it, so without this a program in the sandbox finds no GPU on a machine that has one.
//! The sandboxes of macOS and Windows leave the devices where they are.
use std::ffi::OsString;
use std::path::Path;

use crate::shell::{Env, Invocation};

/// Variables that say which of a computer's graphics processors to use, and how. Without them a program takes the first one
/// it sees, which on a shared machine may be another person's.
pub const CHOICES: [&str; 9] = [
    "CUDA_DEVICE_ORDER",
    "CUDA_VISIBLE_DEVICES",
    "GPU_DEVICE_ORDINAL",
    "HIP_VISIBLE_DEVICES",
    "HSA_OVERRIDE_GFX_VERSION",
    "NVIDIA_VISIBLE_DEVICES",
    "ONEAPI_DEVICE_SELECTOR",
    "ROCR_VISIBLE_DEVICES",
    "ZE_AFFINITY_MASK",
];

/// The choice of graphics processors that `env` makes, for a program that is given little else of it.
pub fn chosen(env: &Env) -> impl Iterator<Item = (OsString, OsString)> {
    CHOICES
        .iter()
        .filter_map(|name| env.get_key_value(std::ffi::OsStr::new(name)))
        .map(|(name, value)| (name.clone(), value.clone()))
}

/// Opens this computer's graphics processors to a program that bubblewrap starts, and says which were opened. Any other
/// invocation stays as it is. Who may use a device is still for its own permissions to say.
pub fn with_graphics(mut invocation: Invocation) -> (Invocation, Vec<String>) {
    let devices = if cfg!(target_os = "linux") {
        graphics_devices(Path::new("/dev"))
    } else {
        Vec::new()
    };
    let opened = open_devices(&mut invocation, &devices);
    (invocation, if opened { devices } else { Vec::new() })
}

/// The devices under `dev` that programs compute on, in order: NVIDIA's (also under WSL and on Jetson), AMD's, and the
/// render nodes, never those that drive a display.
fn graphics_devices(dev: &Path) -> Vec<String> {
    let names = |folder: &Path| -> Vec<String> {
        std::fs::read_dir(folder)
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect()
    };
    let mut found: Vec<String> = names(dev)
        .into_iter()
        .filter(|name| {
            (name.starts_with("nvidia") && name != "nvidia-modeset")
                || name.starts_with("nvhost")
                || matches!(name.as_str(), "nvmap" | "dxg" | "kfd")
        })
        .chain(
            names(&dev.join("dri"))
                .into_iter()
                .filter(|name| name.starts_with("renderD"))
                .map(|name| format!("dri/{name}")),
        )
        .map(|name| dev.join(name).to_string_lossy().into_owned())
        .collect();
    found.sort();
    found
}

/// Adds the devices to bubblewrap's arguments, right after its own `/dev`, which would otherwise cover them. Whether it
/// did: an invocation that is not bubblewrap's, or gives the program no `/dev` of its own, has nothing to add them to.
fn open_devices(invocation: &mut Invocation, devices: &[String]) -> bool {
    if Path::new(&invocation.file)
        .file_name()
        .is_none_or(|name| name != "bwrap")
    {
        return false;
    }
    let own = invocation
        .args
        .iter()
        .position(|argument| argument == "--")
        .unwrap_or(invocation.args.len());
    let Some(at) = invocation.args[..own]
        .windows(2)
        .position(|pair| pair[0] == "--dev" && pair[1] == "/dev")
    else {
        return false;
    };
    let opened = devices
        .iter()
        .flat_map(|device| ["--dev-bind-try".to_owned(), device.clone(), device.clone()]);
    invocation.args.splice(at + 2..at + 2, opened);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_devices_programs_compute_on_are_found_and_those_that_drive_a_display_are_not() {
        let dev = tempfile::tempdir().unwrap();
        for name in [
            "dri/by-path/x",
            "dri/card0",
            "dri/renderD128",
            "kfd",
            "null",
            "nvidia-caps/nvidia-cap1",
            "nvidia-modeset",
            "nvidia-uvm",
            "nvidia0",
            "nvidiactl",
            "sda",
        ] {
            let path = dev.path().join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "").unwrap();
        }
        let found: Vec<String> = graphics_devices(dev.path())
            .iter()
            .map(|path| {
                path.replace(&*dev.path().to_string_lossy(), "")
                    .replace('\\', "/")
            })
            .collect();
        assert_eq!(
            found,
            [
                "/dri/renderD128",
                "/kfd",
                "/nvidia-caps",
                "/nvidia-uvm",
                "/nvidia0",
                "/nvidiactl",
            ]
        );
        assert!(graphics_devices(&dev.path().join("nothing")).is_empty());
    }

    #[test]
    fn a_program_given_little_else_still_learns_which_graphics_processors_to_use() {
        let env: Env = [
            ("CUDA_VISIBLE_DEVICES", "3"),
            ("HF_TOKEN", "x"),
            ("PATH", "/bin"),
        ]
        .map(|(name, value)| (name.into(), value.into()))
        .into();
        let given: Vec<_> = chosen(&env).collect();
        assert_eq!(given, [("CUDA_VISIBLE_DEVICES".into(), "3".into())]);
    }

    #[test]
    fn devices_go_after_the_sandboxs_own_dev_and_before_the_program() {
        let bubblewrap = |args: &str| Invocation {
            file: "/usr/bin/bwrap".to_owned(),
            args: args.split(' ').map(str::to_owned).collect(),
            verbatim: false,
        };
        let devices = ["/dev/nvidia0".to_owned(), "/dev/nvidiactl".to_owned()];
        let mut started = bubblewrap("--ro-bind / / --dev /dev --proc /proc -- /bin/sh -c true");
        assert!(open_devices(&mut started, &devices));
        assert_eq!(
            started.args.join(" "),
            "--ro-bind / / --dev /dev --dev-bind-try /dev/nvidia0 /dev/nvidia0 --dev-bind-try /dev/nvidiactl /dev/nvidiactl --proc /proc -- /bin/sh -c true"
        );
        // What the program is given is not the sandbox's.
        let mut other = bubblewrap("--ro-bind / / -- tool --dev /dev");
        assert!(!open_devices(&mut other, &devices));
        assert_eq!(other.args.join(" "), "--ro-bind / / -- tool --dev /dev");
        let mut shell = Invocation {
            file: "/bin/sh".to_owned(),
            ..bubblewrap("--dev /dev")
        };
        assert!(!open_devices(&mut shell, &devices));
        assert_eq!(shell.args.len(), 2);
    }
}
