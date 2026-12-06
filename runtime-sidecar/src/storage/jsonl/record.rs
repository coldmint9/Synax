





use serde::Serialize;
use serde_json::value::RawValue;


pub type RawJson = Box<RawValue>;


#[derive(Debug, Clone, Default, Serialize, serde::Deserialize)]
pub struct SnapshotCond {
    pub epoch: u64,
    pub revision: u64,
    pub generation: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_run_id: Option<String>,
    pub cursor: u64,
    pub retained_from: u64,
    pub history_cursor: u64,
    pub history_watermark: u64,
    #[serde(default)]
    pub producer_sequences: std::collections::BTreeMap<String, u64>,
    #[serde(default)]
    pub history_generation: u64,
    
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<serde_json::Value>,
}





#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, serde::Deserialize)]
pub struct Extent {
    
    pub offset: u64,
    
    pub frames: u64,
}


#[derive(Debug, Serialize, serde::Deserialize)]
pub struct EventRecord {
    
    pub s: u64,
    pub r: String,
    pub k: String,
    
    pub p: serde_json::Value,
}


#[derive(Clone, Debug, Serialize, serde::Deserialize)]
pub struct ReceiptRecord {
    pub sc: String,
    pub id: String,
    pub f: String,
    pub at: u64,
    pub r: serde_json::Value,
}


#[derive(Debug, Clone, Serialize, serde::Deserialize)]
pub struct ListRecord {
    pub s: String,
    pub u: String,
    pub h: serde_json::Value,
    #[serde(default)]
    pub del: bool,
}



#[derive(Debug, Clone, Serialize, serde::Deserialize)]
pub struct IndexRecord {
    pub s: String,
    pub c: u64,
    pub d: u64,
    pub so: u64,
    pub sf: u64,
    pub u: String,
    pub h: serde_json::Value,
    pub m: u64,
    pub state: SnapshotCond,
    #[serde(default)]
    pub deleted: bool,
}


#[derive(Debug, Serialize, serde::Deserialize)]
#[serde(tag = "t")]
pub enum Record {
    #[serde(rename = "delta_v2")]
    Delta {
        c: u64,
        changes: Vec<super::delta::Change>,
    },
    
    #[serde(rename = "commit_v2")]
    Commit { c: u64, n: u64 },
    #[serde(rename = "receipt_v2")]
    CompactReceipt(ReceiptRecord),
    #[serde(rename = "event")]
    Event(EventRecord),
    
    #[serde(rename = "history_object")]
    HistoryObject(crate::storage::jsonl::history::HistoryObject),
    #[serde(rename = "history_head")]
    HistoryHead(crate::storage::jsonl::history::HistoryHead),
    #[serde(rename = "history_entities")]
    HistoryEntities(crate::storage::jsonl::history::HistoryEntities),
    #[serde(rename = "history_receipt")]
    HistoryReceipt(crate::storage::jsonl::history::HistoryReceipt),
    #[serde(rename = "history_aux")]
    HistoryAux(crate::storage::jsonl::history::AuxRecord),
    #[serde(rename = "history_seal")]
    HistorySeal { c: u64 },
}


pub struct LineWriter {
    buffer: Vec<u8>,
}

impl LineWriter {
    pub fn new() -> Self {
        Self {
            buffer: Vec::with_capacity(8 * 1024),
        }
    }

    
    
    pub fn line(&mut self, record: &Record) -> &[u8] {
        self.buffer.clear();
        serde_json::to_writer(&mut self.buffer, record).expect("records serialize infallibly");
        &self.buffer
    }
}

impl Default for LineWriter {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(bytes: &[u8]) -> serde_json::Value {
        serde_json::from_slice(bytes).unwrap()
    }

    #[test]
    fn every_record_is_tagged_first() {
        let mut writer = LineWriter::new();
        let line = writer.line(&Record::Event(EventRecord {
            s: 7,
            r: "run".into(),
            k: "message_delta".into(),
            p: serde_json::json!({"schema": 1}),
        }));
        let value = parse(line);
        assert_eq!(value["t"], "event");
        assert_eq!(value["s"], 7);
        assert_eq!(value["p"]["schema"], 1);
        assert_eq!(value.as_object().unwrap().keys().next().unwrap(), "t");

        let line = parse(writer.line(&Record::Commit { c: 3, n: 42 }));
        assert_eq!(line["t"], "commit_v2");
        assert_eq!(line["n"], 42);
    }

    #[test]
    fn a_commit_round_trips_through_disk_shape() {
        let commit = Record::Commit { c: 11, n: 12 };
        let text = serde_json::to_string(&commit).unwrap();
        let back: Record = serde_json::from_str(&text).unwrap();
        match back {
            Record::Commit { c, n } => {
                assert_eq!(c, 11);
                assert_eq!(n, 12);
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn an_unknown_tag_is_a_parse_error() {
        assert!(serde_json::from_str::<Record>(r#"{"t":"nope"}"#).is_err());
    }
}
