




use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use super::error::{JsonlError, JsonlResult};

pub const LOCK_FILE: &str = "LOCK";
pub const ASSETS_DIR: &str = "assets";
pub const LOOPS_DIR: &str = "loops";
pub const SESSIONS_DIR: &str = "sessions";

pub const EVENTS_DIR: &str = "events-v2";





pub const LOG_FILE: &str = "log.000000";


pub const BLOCKS_FILE: &str = "blocks.bin";

pub const BLOCK_INDEX_FILE: &str = "blocks.idx";

pub const BLOCK_INDEX_PENDING_FILE: &str = "blocks.idx.next";


pub fn shard(session_id: &str) -> String {
    hex(&Sha256::digest(session_id.as_bytes()))[..2].to_owned()
}

pub fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(char::from_digit((byte >> 4) as u32, 16).expect("nibble"));
        out.push(char::from_digit((byte & 0xf) as u32, 16).expect("nibble"));
    }
    out
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}



pub fn validate_session_id(id: &str) -> JsonlResult<()> {
    let valid = !id.is_empty()
        && id.len() <= 200
        && !matches!(id, "." | "..")
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'));

    if valid {
        Ok(())
    } else {
        Err(JsonlError::BadId(id.to_owned()))
    }
}

pub fn validate_loop_id(id: &str) -> JsonlResult<()> {
    let valid = !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'));

    if valid {
        Ok(())
    } else {
        Err(JsonlError::BadId(format!("loop {id}")))
    }
}

pub(crate) fn session_directories(
    shards: std::fs::ReadDir,
) -> impl Iterator<Item = std::fs::DirEntry> {
    fn directories(entries: std::fs::ReadDir) -> impl Iterator<Item = std::fs::DirEntry> {
        entries.flatten().filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
    }
    directories(shards).flat_map(|shard| {
        std::fs::read_dir(shard.path()).into_iter().flat_map(directories)
    })
}

pub fn session_dir(root: &Path, session_id: &str) -> JsonlResult<PathBuf> {
    validate_session_id(session_id)?;
    let shard_dir = root.join(SESSIONS_DIR).join(shard(session_id));
    let component = encode_session_component(session_id);
    let directory = shard_dir.join(&component);
    let legacy = shard_dir.join(session_id);
    
    if component != session_id && !directory.exists() && legacy.is_dir() {
        return Ok(legacy);
    }
    Ok(directory)
}




fn windows_reserved_component(id: &str) -> bool {
    let stem = id
        .split(".")
        .next()
        .unwrap_or(id)
        .trim_end_matches(" ")
        .to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CLOCK$")
        || ((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.len() == 4
            && stem.as_bytes()[3].is_ascii_digit()
            && stem.as_bytes()[3] != 48)
        || id.ends_with(".")
}

pub fn encode_session_component(id: &str) -> String {
    let portable = id.replace(":", "~");
    if portable != id || (cfg!(windows) && windows_reserved_component(id)) {
        format!("@{portable}")
    } else {
        portable
    }
}

pub fn decode_session_component(name: &str) -> String {
    let name = name.strip_prefix("@").unwrap_or(name);
    name.replace("~", ":")
}


pub fn deletion_marker(root: &Path, session_id: &str) -> PathBuf {
    root.join("deleted-sessions")
        .join(sha256_hex(session_id.as_bytes()))
}

pub fn ensure_not_deleted(root: &Path, session_id: &str) -> JsonlResult<()> {
    if deletion_marker(root, session_id).try_exists()? {
        return Err(JsonlError::Runtime(
            crate::runtime::actor::RuntimeError::SessionDeleted,
        ));
    }
    Ok(())
}


pub fn segment_dir(session_dir: &Path, segment: u64) -> PathBuf {
    session_dir.join(format!("{segment:06}"))
}

pub fn history_dir(session_dir: &Path) -> PathBuf {
    session_dir.join("history")
}


pub fn block_path(segment: &Path) -> PathBuf {
    sibling(segment, BLOCKS_FILE)
}


pub fn block_index_path(segment: &Path) -> PathBuf {
    sibling(segment, BLOCK_INDEX_FILE)
}


pub fn block_index_pending_path(segment: &Path) -> PathBuf {
    sibling(segment, BLOCK_INDEX_PENDING_FILE)
}



pub fn unseal_staged_path(segment: &Path) -> PathBuf {
    named_beside(segment, ".unseal")
}


pub fn unseal_temp_path(segment: &Path) -> PathBuf {
    named_beside(segment, ".unseal.tmp")
}

fn named_beside(segment: &Path, suffix: &str) -> PathBuf {
    let mut name = segment.file_name().unwrap_or_default().to_os_string();
    name.push(suffix);
    segment.with_file_name(name)
}


fn sibling(segment: &Path, name: &str) -> PathBuf {
    match segment.parent() {
        Some(parent) => parent.join(name),
        None => PathBuf::from(name),
    }
}

pub fn asset_path(root: &Path, digest: &str) -> PathBuf {
    root.join(ASSETS_DIR).join(&digest[..2]).join(&digest[2..])
}

pub fn loop_journal_path(root: &Path, loop_id: &str) -> JsonlResult<PathBuf> {
    validate_loop_id(loop_id)?;
    Ok(root.join(LOOPS_DIR).join(format!("{loop_id}.jsonl")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_cannot_escape_their_directory() {
        for bad in ["", ".", "..", "a/b", "a\\b", "a\0b", "a b"] {
            assert!(validate_session_id(bad).is_err(), "{bad:?}");
        }
        assert!(validate_session_id("ars_0123-abcd.ef:01").is_ok());
    }

    #[test]
    fn session_components_are_portable_and_round_trip() {
        for id in [
            "ars_0123-abcd.ef:01",
            ":leading-colon",
            "metadata:skill-sources",
        ] {
            let encoded = encode_session_component(id);
            assert!(!encoded.contains(":"));
            assert_eq!(decode_session_component(&encoded), id);
        }
        let directory = session_dir(Path::new("root"), "metadata:skill-sources").unwrap();
        assert_eq!(
            directory.file_name().unwrap().to_string_lossy(),
            "@metadata~skill-sources"
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_reserved_names_are_escaped() {
        for id in ["CON", "con.txt", "NUL", "COM1", "LPT9", "trailing."] {
            let encoded = encode_session_component(id);
            assert!(encoded.starts_with("@"), "{id} -> {encoded}");
            assert_eq!(decode_session_component(&encoded), id);
        }
    }

    #[test]
    fn segment_numbers_roll_into_numbered_directories() {
        let base = Path::new("/sessions/ab/ars_x");
        assert!(segment_dir(base, 0).ends_with("000000"));
        assert!(segment_dir(base, 1).ends_with("000001"));
        assert!(segment_dir(base, 9).ends_with("000009"));
    }

    #[test]
    fn assets_shard_on_the_first_two_hex_characters() {
        let digest = sha256_hex(b"hello");
        let path = asset_path(Path::new("/root"), &digest);
        assert_eq!(path.parent().unwrap().file_name().unwrap(), &digest[..2]);
    }

    #[test]
    fn block_files_sit_beside_their_segment() {
        let segment = Path::new("/sessions/ab/ars_x/000000/evts.000000");
        assert_eq!(
            block_path(segment),
            PathBuf::from("/sessions/ab/ars_x/000000/blocks.bin")
        );
        assert_eq!(
            block_index_path(segment).file_name().unwrap(),
            BLOCK_INDEX_FILE
        );
        assert_eq!(
            block_index_pending_path(segment).file_name().unwrap(),
            BLOCK_INDEX_PENDING_FILE
        );
        assert_eq!(
            block_path(Path::new("history.log")),
            PathBuf::from("blocks.bin")
        );
    }
}
