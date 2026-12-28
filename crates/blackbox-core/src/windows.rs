//! Narrow Win32 boundary for recovery and user-scoped DPAPI.
use anyhow::{Context, Result, ensure};
use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::{Dir, File, OpenOptions, OpenOptionsExt};
use std::{
    io,
    mem::{offset_of, size_of},
    os::windows::io::AsRawHandle,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::{Authorization::*, Cryptography::*, *},
    Storage::FileSystem::*,
};

pub fn protect(bytes: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into()?,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let mut out = CRYPT_INTEGER_BLOB::default();
    // SAFETY: input lives through the synchronous call. Windows allocates the
    // output with LocalAlloc and supplies the byte count. Never request UI.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error())
                .context("Windows DPAPI failed for this account or data");
        }
        let data = if out.cbData == 0 {
            vec![]
        } else {
            std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec()
        };
        LocalFree(out.pbData.cast());
        Ok(data)
    }
}

pub fn stage(dir: &Dir, name: &str) -> Result<File> {
    let mut opts = OpenOptions::new();
    opts.create_new(true)
        .read(true)
        .write(true)
        .follow(FollowSymlinks::No)
        .access_mode(FILE_GENERIC_READ | FILE_GENERIC_WRITE | DELETE | WRITE_DAC)
        .share_mode(0);
    Ok(dir.open_with(name, &opts)?)
}

pub fn copy_access(old: &File, new: &File) -> Result<()> {
    let mut descriptor = null_mut();
    let mut dacl = null_mut();
    // SAFETY: both handles live through the calls. The DACL points inside
    // descriptor, which is freed only after SetSecurityInfo returns.
    unsafe {
        let code = GetSecurityInfo(
            old.as_raw_handle(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            &mut dacl,
            null_mut(),
            &mut descriptor,
        );
        if code != 0 {
            return Err(io::Error::from_raw_os_error(code as i32).into());
        }
        let mut control = 0;
        let mut revision = 0;
        let result = if GetSecurityDescriptorControl(descriptor, &mut control, &mut revision) == 0 {
            Err(io::Error::last_os_error())
        } else {
            let flags = DACL_SECURITY_INFORMATION
                | if control & SE_DACL_PROTECTED != 0 {
                    PROTECTED_DACL_SECURITY_INFORMATION
                } else {
                    0
                };
            let err = SetSecurityInfo(
                new.as_raw_handle(),
                SE_FILE_OBJECT,
                flags,
                null_mut(),
                null_mut(),
                dacl,
                null(),
            );
            if err == 0 {
                Ok(())
            } else {
                Err(io::Error::from_raw_os_error(err as i32))
            }
        };
        LocalFree(descriptor);
        result.context("could not preserve file permissions")?;
    }
    use cap_std::fs::MetadataExt;
    let attr = old.metadata()?.file_attributes();
    ensure!(
        attr & (FILE_ATTRIBUTE_READONLY | FILE_ATTRIBUTE_ENCRYPTED | FILE_ATTRIBUTE_OFFLINE) == 0,
        "read-only, offline or EFS destination"
    );
    let flags = attr
        & (FILE_ATTRIBUTE_HIDDEN
            | FILE_ATTRIBUTE_SYSTEM
            | FILE_ATTRIBUTE_ARCHIVE
            | FILE_ATTRIBUTE_NOT_CONTENT_INDEXED);
    let info = FILE_BASIC_INFO {
        FileAttributes: if flags == 0 {
            FILE_ATTRIBUTE_NORMAL
        } else {
            flags
        },
        ..Default::default()
    };
    set(new, FileBasicInfo, &info)
}
fn set<T>(file: &File, class: FILE_INFO_BY_HANDLE_CLASS, info: &T) -> Result<()> {
    // SAFETY: internal callers pair a fixed size Win32 structure with its class.
    if unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            class,
            std::ptr::from_ref(info).cast(),
            size_of::<T>() as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error().into());
    }
    Ok(())
}
pub fn discard(file: &File) -> Result<()> {
    set(
        file,
        FileDispositionInfo,
        &FILE_DISPOSITION_INFO { DeleteFile: true },
    )
}
pub fn publish(file: &File, dir: &Dir, name: &str, replace: bool) -> Result<()> {
    let wide: Vec<_> = name.encode_utf16().collect();
    let bytes = wide.len() * 2;
    let size = (offset_of!(FILE_RENAME_INFO, FileName) + bytes).max(size_of::<FILE_RENAME_INFO>());
    let mut buffer = vec![0usize; size.div_ceil(size_of::<usize>())];
    // SAFETY: usize-aligned storage contains the header and the entire counted
    // UTF-16 name. Both directory and file handles stay open until return.
    unsafe {
        let ptr = buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();
        (*ptr).RootDirectory = dir.as_raw_handle();
        (*ptr).Anonymous.Flags = if replace { 3 } else { 0 }; // REPLACE_IF_EXISTS | POSIX_SEMANTICS
        (*ptr).FileNameLength = bytes as u32;
        std::ptr::copy_nonoverlapping(
            wide.as_ptr(),
            std::ptr::addr_of_mut!((*ptr).FileName).cast(),
            wide.len(),
        );
        use windows_sys::{
            Wdk::Storage::FileSystem::{FileRenameInformationEx, NtSetInformationFile},
            Win32::{Foundation::RtlNtStatusToDosError, System::IO::IO_STATUS_BLOCK},
        };
        let mut status = IO_STATUS_BLOCK::default();
        let result = NtSetInformationFile(
            file.as_raw_handle(),
            &mut status,
            ptr.cast(),
            size as u32,
            FileRenameInformationEx,
        );
        if result != 0 {
            return Err(io::Error::from_raw_os_error(
                RtlNtStatusToDosError(result) as i32
            ))
            .context("atomic file publication failed");
        }
    }
    Ok(())
}

#[test]
fn rename_while_protected() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let dir = Dir::open_ambient_dir(temp.path(), cap_std::ambient_authority())?;
    dir.write("target.txt", "old")?;
    let old = dir.open_with(
        "target.txt",
        OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(FILE_SHARE_DELETE),
    )?;
    let file = stage(&dir, "stage.txt")?;
    copy_access(&old, &file)?;
    publish(&file, &dir, "target.txt", true)?;
    assert_eq!(cap_fs_ext::MetadataExt::nlink(&old.metadata()?), 0);
    drop(file);
    assert_eq!(dir.read("target.txt")?, b"");
    Ok(())
}
