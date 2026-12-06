





use std::fs::{File, OpenOptions};
use std::io::{self, ErrorKind};
use std::path::Path;

#[cfg(unix)]
fn read_at(file: &File, buffer: &mut [u8], offset: u64) -> io::Result<usize> {
    use std::os::unix::fs::FileExt;
    file.read_at(buffer, offset)
}

#[cfg(windows)]
fn read_at(file: &File, buffer: &mut [u8], offset: u64) -> io::Result<usize> {
    use std::os::windows::fs::FileExt;
    file.seek_read(buffer, offset)
}

#[cfg(unix)]
fn write_at(file: &File, buffer: &[u8], offset: u64) -> io::Result<usize> {
    use std::os::unix::fs::FileExt;
    file.write_at(buffer, offset)
}

#[cfg(windows)]
fn write_at(file: &File, buffer: &[u8], offset: u64) -> io::Result<usize> {
    use std::os::windows::fs::FileExt;
    file.seek_write(buffer, offset)
}


pub(crate) trait PositionedFileExt {
    fn read_exact_at(&self, buffer: &mut [u8], offset: u64) -> io::Result<()>;
    fn write_all_at(&self, buffer: &[u8], offset: u64) -> io::Result<()>;
}

impl PositionedFileExt for File {
    fn read_exact_at(&self, mut buffer: &mut [u8], mut offset: u64) -> io::Result<()> {
        while !buffer.is_empty() {
            let read = read_at(self, buffer, offset)?;
            if read == 0 {
                return Err(io::Error::new(
                    ErrorKind::UnexpectedEof,
                    "failed to fill whole buffer",
                ));
            }
            offset += read as u64;
            buffer = &mut buffer[read..];
        }
        Ok(())
    }

    fn write_all_at(&self, mut buffer: &[u8], mut offset: u64) -> io::Result<()> {
        while !buffer.is_empty() {
            let written = write_at(self, buffer, offset)?;
            if written == 0 {
                return Err(io::Error::new(
                    ErrorKind::WriteZero,
                    "failed to write whole buffer",
                ));
            }
            offset += written as u64;
            buffer = &buffer[written..];
        }
        Ok(())
    }
}







#[cfg(unix)]
pub(crate) fn sync_directory(path: &Path) -> io::Result<()> {
    File::open(path)?.sync_all()
}

#[cfg(not(unix))]
pub(crate) fn sync_directory(_path: &Path) -> io::Result<()> {
    Ok(())
}




pub(crate) fn truncate_file(path: &Path, length: u64) -> io::Result<()> {
    let file = OpenOptions::new().write(true).open(path)?;
    file.set_len(length)?;
    file.sync_data()
}

#[cfg(test)]
mod tests {
    use super::{PositionedFileExt, sync_directory, truncate_file};
    use std::fs::{self, OpenOptions};
    use std::io::ErrorKind;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_ID: AtomicU64 = AtomicU64::new(0);

    fn temp_file() -> PathBuf {
        std::env::temp_dir().join(format!(
            "synax-positioned-io-{}-{}.bin",
            std::process::id(),
            NEXT_ID.fetch_add(1, Ordering::Relaxed)
        ))
    }

    #[test]
    fn reads_and_writes_at_offset_without_disturbing_other_bytes() {
        let path = temp_file();
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(true)
            .open(&path)
            .unwrap();
        file.set_len(12).unwrap();

        file.write_all_at(b"hello", 2).unwrap();
        file.write_all_at(b"world", 7).unwrap();

        let mut content = [0_u8; 12];
        file.read_exact_at(&mut content, 0).unwrap();
        assert_eq!(&content, b"\0\0helloworld");

        fs::remove_file(path).unwrap();
    }

    #[test]
    fn reports_eof_when_the_requested_range_is_short() {
        let path = temp_file();
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(true)
            .open(&path)
            .unwrap();
        file.write_all_at(b"abc", 0).unwrap();

        let mut content = [0_u8; 4];
        let error = file.read_exact_at(&mut content, 0).unwrap_err();
        assert_eq!(error.kind(), ErrorKind::UnexpectedEof);

        fs::remove_file(path).unwrap();
    }

    #[test]
    fn independent_truncate_handle_resizes_an_existing_file() {
        let path = temp_file();
        fs::write(&path, b"abcdef").unwrap();

        truncate_file(&path, 3).unwrap();

        assert_eq!(fs::read(&path).unwrap(), b"abc");
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn directory_sync_is_supported_on_every_host() {
        let path = std::env::temp_dir().join(format!(
            "synax-directory-sync-{}-{}",
            std::process::id(),
            NEXT_ID.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&path).unwrap();

        sync_directory(&path).unwrap();

        fs::remove_dir_all(path).unwrap();
    }
}
