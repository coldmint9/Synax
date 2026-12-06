









use std::sync::OnceLock;

static ENCODER: OnceLock<tiktoken_rs::CoreBPE> = OnceLock::new();

fn encoder() -> &'static tiktoken_rs::CoreBPE {
    ENCODER.get_or_init(|| tiktoken_rs::o200k_base().expect("bundled o200k tokenizer"))
}

pub(crate) fn tokens(text: &str) -> usize {
    encoder().encode_ordinary(text).len()
}


const CARRY_LIMIT: usize = 1024;


const CARRY_TAIL: usize = 64;

















pub(crate) struct TokenStream {
    counted: usize,
    carry: String,
}

impl TokenStream {
    pub(crate) fn new() -> Self {
        Self {
            counted: 0,
            carry: String::new(),
        }
    }

    
    pub(crate) fn push(&mut self, delta: &str) -> usize {
        if !delta.is_empty() {
            self.carry.push_str(delta);
            self.flush();
        }
        
        self.counted + tokens(&self.carry)
    }

    fn flush(&mut self) {
        while self.carry.len() > CARRY_LIMIT {
            let Some(cut) = boundary(&self.carry) else {
                break;
            };
            let following = self.carry.split_off(cut);
            let prefix = std::mem::replace(&mut self.carry, following);
            self.counted += tokens(&prefix);
        }
    }

    #[cfg(test)]
    fn carry_len(&self) -> usize {
        self.carry.len()
    }
}



fn boundary(text: &str) -> Option<usize> {
    let mut previous: Option<char> = None;
    let mut run_end: Option<usize> = None;
    let mut class: Option<usize> = None;
    for (index, character) in text.char_indices() {
        if index >= CARRY_TAIL {
            if let Some(before) = previous {
                if before.is_alphanumeric() && !character.is_alphanumeric() {
                    run_end = Some(index);
                } else if before.is_whitespace() != character.is_whitespace() {
                    class = Some(index);
                }
            }
        }
        previous = Some(character);
    }
    run_end.or(class).or_else(|| tail_cut(text))
}



fn tail_cut(text: &str) -> Option<usize> {
    let target = text.len().saturating_sub(CARRY_TAIL);
    (CARRY_TAIL..=target)
        .rev()
        .find(|index| text.is_char_boundary(*index))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repeat(sample: &str, bytes: usize) -> String {
        let mut value = String::new();
        while value.len() < bytes {
            value.push_str(sample);
        }
        value
    }

    
    
    fn deltas(whole: &str, size: usize) -> Vec<&str> {
        let mut out = Vec::new();
        let mut cut = 0;
        while cut < whole.len() {
            let mut end = (cut + size).min(whole.len());
            while !whole.is_char_boundary(end) {
                end += 1;
            }
            out.push(&whole[cut..end]);
            cut = end;
        }
        out
    }

    fn push_all(whole: &str, size: usize) -> usize {
        let mut stream = TokenStream::new();
        let mut counted = 0;
        for delta in deltas(whole, size) {
            counted = stream.push(delta);
        }
        counted
    }

    #[test]
    fn streamed_count_matches_whole_text() {
        let samples = [
            "The encoder merges bytes greedily, so the count of a prefix is not the prefix of a count.\n",
            "这是一个中文段落，标点、空格与换行都可能影响分词结果。\n\n",
            "    const value = await runtime.historyCommand({ sessionId, requestId });\n",
            "  \t  \n\n   trailing whitespace runs      \n",
            "emoji 🙂🙃 and combining é markers survive any split\n",
            "## markdown\n\n```ts\nconst a = 1;\n```\n",
            "{\"type\":\"text-delta\",\"id\":\"rust-text-0\",\"delta\":\"hello\",\"outputTokens\":3}\n",
            "https://example.com/a/very/long/path?query=1&other=2#fragment",
            "const handlerRegistry = new Map(); const other = registry.get(key) ?? fallback;",
            "AAAB3cD9mQ0xN1Zz8+/w==",
        ];
        for sample in samples {
            let whole = repeat(sample, 3000);
            let expected = tokens(&whole);
            for size in [1, 2, 3, 5, 7, 16, 64, 251] {
                assert_eq!(
                    push_all(&whole, size),
                    expected,
                    "delta size {size} drifted for {sample:?}"
                );
            }
        }
    }

    #[test]
    fn a_reasoning_stream_counts_the_same_way() {
        let whole = repeat("Let me check the failing test first.\n", 4000);
        assert_eq!(push_all(&whole, 11), tokens(&whole));
    }

    #[test]
    fn the_carry_stays_bounded() {
        let mut stream = TokenStream::new();
        let chunk = repeat("const handlerRegistry = new Map();\n", 40);
        for _ in 0..5000 {
            stream.push(&chunk);
            assert!(stream.carry_len() <= CARRY_LIMIT + chunk.len());
        }
    }

    #[test]
    fn a_run_without_words_drifts_only_at_its_cuts() {
        let whole = repeat("=", 8_000);
        let streamed = push_all(&whole, 7);
        let exact = tokens(&whole);
        assert!(
            streamed.abs_diff(exact) <= whole.len() / CARRY_LIMIT * 2,
            "streamed {streamed} vs exact {exact}"
        );
    }

    #[test]
    fn an_empty_delta_keeps_the_count() {
        let mut stream = TokenStream::new();
        let first = stream.push("hello ");
        assert_eq!(stream.push(""), first);
        assert_eq!(first, tokens("hello "));
    }

    #[test]
    fn every_delta_stays_close_to_the_prefix_it_has_seen() {
        
        for sample in [
            "Streaming counts should cost the delta.\n",
            "中文段落也要保持清晰，标点同样会影响分词。\n",
            "====================\n",
        ] {
            let whole = repeat(sample, 4000);
            let mut stream = TokenStream::new();
            let mut seen = String::new();
            for delta in deltas(&whole, 3) {
                seen.push_str(delta);
                let reported = stream.push(delta);
                let exact = tokens(&seen);
                assert!(
                    reported.abs_diff(exact) <= 4,
                    "reported {reported} vs exact {exact} for {sample:?}"
                );
            }
            assert_eq!(stream.push(""), tokens(&whole));
        }
    }
}
