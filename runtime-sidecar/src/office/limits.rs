





use office_oxide::limits::Limits;
use office_oxide::options::{OnIncomplete, ParseOptions};


pub const MAX_PACKAGE_ENTRIES: usize = 20_000;

pub const MAX_PACKAGE_BYTES: u64 = 512 * 1024 * 1024;

pub const MAX_PART_BYTES: u64 = 128 * 1024 * 1024;

pub const MAX_TEXT_CHARS: usize = 20_000_000;

pub const MAX_MEMORY_BYTES: u64 = 1024 * 1024 * 1024;


pub fn limits() -> Limits {
    
    let mut limits = Limits::default();
    limits.package_entries = MAX_PACKAGE_ENTRIES;
    limits.package_bytes = MAX_PACKAGE_BYTES;
    limits.part_bytes = MAX_PART_BYTES;
    limits.text_chars = MAX_TEXT_CHARS;
    limits.memory_bytes = MAX_MEMORY_BYTES;
    limits
}





pub fn parse_options() -> ParseOptions {
    let mut options = ParseOptions::default();
    options.limits = limits();
    options.include_hidden_text = true;
    options.include_deleted_text = true;
    options.on_incomplete = OnIncomplete::Report;
    options
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_follow_the_ts_policy() {
        let limits = limits();
        assert_eq!(limits.package_entries, 20_000);
        assert_eq!(limits.package_bytes, 512 * 1024 * 1024);
        assert_eq!(limits.part_bytes, 128 * 1024 * 1024);
        assert_eq!(limits.text_chars, 20_000_000);
        assert_eq!(limits.memory_bytes, 1024 * 1024 * 1024);
        
        let defaults = Limits::default();
        assert_eq!(limits.inflate_ratio, defaults.inflate_ratio);
        assert_eq!(limits.embedded_depth, defaults.embedded_depth);
        assert_eq!(limits.embedded_packages, defaults.embedded_packages);
    }

    #[test]
    fn parse_options_keep_hidden_text_and_degrade_instead_of_failing() {
        let options = parse_options();
        assert!(options.include_hidden_text);
        assert!(options.include_deleted_text);
        assert_eq!(options.on_incomplete, OnIncomplete::Report);
        assert_eq!(options.limits.text_chars, MAX_TEXT_CHARS);
    }

    #[test]
    fn process_wide_limits_are_not_touched() {
        
        let before = office_oxide::limits::max_part_bytes();
        let _ = parse_options();
        assert_eq!(office_oxide::limits::max_part_bytes(), before);
    }
}
