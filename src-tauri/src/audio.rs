// What's left of the removed "Audio fix" (Settings → CrossOver). To dodge a
// CoreAudio crash under CrossOver it switched the Mac's sound output for each
// launch, to an external device or to an aggregate device of ours wrapping the
// built-in speakers ("open.mp Audio (fix)"), and put it back when the game
// quit. That aggregate is public, so it outlives the launcher: if the launcher
// quit while the game ran, it stayed. The game now plays through the Mac's own
// output, as Wine does by default, so a launch removes the aggregate if one was
// left behind; macOS then goes back to another output by itself.
#![cfg(target_os = "macos")]

use log::info;

// --- CoreAudio HAL FFI: only the few symbols needed. ---

type OSStatus = i32;
type AudioObjectID = u32;
type AudioObjectPropertySelector = u32;
type AudioObjectPropertyScope = u32;
type AudioObjectPropertyElement = u32;

#[repr(C)]
struct AudioObjectPropertyAddress {
    selector: AudioObjectPropertySelector,
    scope: AudioObjectPropertyScope,
    element: AudioObjectPropertyElement,
}

const K_AUDIO_OBJECT_SYSTEM_OBJECT: AudioObjectID = 1;
const K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL: AudioObjectPropertyScope = fourcc(b"glob");
const K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN: AudioObjectPropertyElement = 0;
const K_AUDIO_HARDWARE_PROPERTY_DEVICES: AudioObjectPropertySelector = fourcc(b"dev#");
const K_AUDIO_DEVICE_PROPERTY_DEVICE_UID: AudioObjectPropertySelector = fourcc(b"uid ");

// The Audio fix's aggregate device.
const OUR_AGGREGATE_UID: &str = "mp.open.launcher.audiofix.aggregate";

// Four-char-code helper: CoreAudio constants are big-endian packed ASCII.
const fn fourcc(b: &[u8; 4]) -> u32 {
    ((b[0] as u32) << 24) | ((b[1] as u32) << 16) | ((b[2] as u32) << 8) | (b[3] as u32)
}

type CFStringRef = *const std::ffi::c_void;
type CFIndex = isize;
const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;

#[link(name = "CoreAudio", kind = "framework")]
extern "C" {
    fn AudioObjectGetPropertyData(
        in_object_id: AudioObjectID,
        in_address: *const AudioObjectPropertyAddress,
        in_qualifier_data_size: u32,
        in_qualifier_data: *const std::ffi::c_void,
        io_data_size: *mut u32,
        out_data: *mut std::ffi::c_void,
    ) -> OSStatus;
    fn AudioObjectGetPropertyDataSize(
        in_object_id: AudioObjectID,
        in_address: *const AudioObjectPropertyAddress,
        in_qualifier_data_size: u32,
        in_qualifier_data: *const std::ffi::c_void,
        out_data_size: *mut u32,
    ) -> OSStatus;
    fn AudioHardwareDestroyAggregateDevice(in_device_id: AudioObjectID) -> OSStatus;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFStringGetCString(
        the_string: CFStringRef,
        buffer: *mut std::os::raw::c_char,
        buffer_size: CFIndex,
        encoding: u32,
    ) -> bool;
    fn CFRelease(cf: *const std::ffi::c_void);
}

fn addr(
    selector: AudioObjectPropertySelector,
    scope: AudioObjectPropertyScope,
) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress {
        selector,
        scope,
        element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
    }
}

/// A device's persistent UID string (stable across reboots).
fn device_uid(device: AudioObjectID) -> Option<String> {
    let a = addr(
        K_AUDIO_DEVICE_PROPERTY_DEVICE_UID,
        K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
    );
    let mut cfstr_ref: CFStringRef = std::ptr::null();
    let mut size = std::mem::size_of::<CFStringRef>() as u32;
    let status = unsafe {
        AudioObjectGetPropertyData(
            device,
            &a,
            0,
            std::ptr::null(),
            &mut size,
            &mut cfstr_ref as *mut _ as *mut std::ffi::c_void,
        )
    };
    if status != 0 || cfstr_ref.is_null() {
        return None;
    }
    let mut buf = [0i8; 256];
    let ok = unsafe {
        CFStringGetCString(
            cfstr_ref,
            buf.as_mut_ptr(),
            buf.len() as CFIndex,
            K_CF_STRING_ENCODING_UTF8,
        )
    };
    unsafe { CFRelease(cfstr_ref) };
    if !ok {
        return None;
    }
    let cstr = unsafe { std::ffi::CStr::from_ptr(buf.as_ptr()) };
    cstr.to_str().ok().map(|s| s.to_string())
}

/// All audio devices known to the system.
fn all_devices() -> Vec<AudioObjectID> {
    let a = addr(
        K_AUDIO_HARDWARE_PROPERTY_DEVICES,
        K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
    );
    let mut size: u32 = 0;
    let status = unsafe {
        AudioObjectGetPropertyDataSize(
            K_AUDIO_OBJECT_SYSTEM_OBJECT,
            &a,
            0,
            std::ptr::null(),
            &mut size,
        )
    };
    if status != 0 || size == 0 {
        return Vec::new();
    }
    let count = size as usize / std::mem::size_of::<AudioObjectID>();
    let mut ids = vec![0u32; count];
    let mut io_size = size;
    let status = unsafe {
        AudioObjectGetPropertyData(
            K_AUDIO_OBJECT_SYSTEM_OBJECT,
            &a,
            0,
            std::ptr::null(),
            &mut io_size,
            ids.as_mut_ptr() as *mut std::ffi::c_void,
        )
    };
    if status != 0 {
        return Vec::new();
    }
    ids
}

/// Remove the Audio fix's aggregate device if one was left behind. Called
/// before a launch, once any old game is gone (nothing is playing through it).
pub fn remove_leftover_aggregate() {
    if let Some(agg) = all_devices()
        .into_iter()
        .find(|d| device_uid(*d).as_deref() == Some(OUR_AGGREGATE_UID))
    {
        let status = unsafe { AudioHardwareDestroyAggregateDevice(agg) };
        info!("[audio] removed the old Audio fix's aggregate device (status {})", status);
    }
}
