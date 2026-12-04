//! Windows DPAPI sealing for plugin secrets. The binding string is used as
//! optional entropy so a ciphertext cannot be moved to another installation or
//! setting field.

#[cfg(windows)]
pub fn seal(binding: &str, value: &str) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    let mut input = value.as_bytes().to_vec();
    let mut entropy = binding.as_bytes().to_vec();
    let in_blob = CRYPT_INTEGER_BLOB {
        cbData: input.len() as u32,
        pbData: input.as_mut_ptr(),
    };
    let entropy_blob = CRYPT_INTEGER_BLOB {
        cbData: entropy.len() as u32,
        pbData: entropy.as_mut_ptr(),
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    // SAFETY: both input blobs remain alive for the call; the output blob is
    // allocated by DPAPI and freed with LocalFree after copying.
    let ok = unsafe {
        CryptProtectData(
            &in_blob,
            std::ptr::null(),
            &entropy_blob,
            std::ptr::null(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let bytes =
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    unsafe { LocalFree(output.pbData as *mut core::ffi::c_void) };
    input.fill(0);
    entropy.fill(0);
    Ok(bytes)
}

#[cfg(windows)]
pub fn unseal(binding: &str, cipher: &[u8]) -> Result<String, String> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    let mut input = cipher.to_vec();
    let mut entropy = binding.as_bytes().to_vec();
    let in_blob = CRYPT_INTEGER_BLOB {
        cbData: input.len() as u32,
        pbData: input.as_mut_ptr(),
    };
    let entropy_blob = CRYPT_INTEGER_BLOB {
        cbData: entropy.len() as u32,
        pbData: entropy.as_mut_ptr(),
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    // SAFETY: see seal; no description pointer is returned because it is not requested.
    let ok = unsafe {
        CryptUnprotectData(
            &in_blob,
            std::ptr::null_mut(),
            &entropy_blob,
            std::ptr::null(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let bytes =
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    unsafe { LocalFree(output.pbData as *mut core::ffi::c_void) };
    input.fill(0);
    entropy.fill(0);
    String::from_utf8(bytes).map_err(|_| "插件凭据不是 UTF-8".to_owned())
}

#[cfg(not(windows))]
pub fn seal(_binding: &str, _value: &str) -> Result<Vec<u8>, String> {
    Err("插件凭据存储仅支持 Windows DPAPI".to_owned())
}

#[cfg(not(windows))]
pub fn unseal(_binding: &str, _cipher: &[u8]) -> Result<String, String> {
    Err("插件凭据存储仅支持 Windows DPAPI".to_owned())
}

#[cfg(all(test, windows))]
mod tests {
    use super::{seal, unseal};

    #[test]
    fn dpapi_roundtrip_binds_the_setting() {
        let cipher = seal("install:project:password", "sample-secret").expect("seal");
        assert_eq!(
            unseal("install:project:password", &cipher).expect("unseal"),
            "sample-secret"
        );
        assert!(unseal("other:binding", &cipher).is_err());
    }
}
