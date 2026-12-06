











use serde_json::Value;

use super::{
    Frame, SessionMeta, V3Error, V3Result, KIND_AUX, KIND_HEAD, KIND_INDEX, KIND_OBJ, KIND_RECEIPT,
};
use crate::storage::jsonl::history::{
    AuxRecord, HistoryEntities, HistoryHead, HistoryObject, HistoryReceipt, SessionIndex,
};
use crate::storage::jsonl::record::Record;







pub fn record(frame: &Frame) -> V3Result<Option<Record>> {
    match frame.t.as_str() {
        KIND_OBJ => {
            let fields = frame.value.as_object().ok_or_else(|| {
                V3Error::Corrupt(format!("object frame {} has no {{kind, value}}", frame_key(frame)))
            })?;
            let kind = fields
                .get("kind")
                .and_then(Value::as_str)
                .ok_or_else(|| V3Error::Corrupt(format!("object frame {} has no kind", frame_key(frame))))?;
            let object_id = frame
                .id
                .clone()
                .ok_or_else(|| V3Error::Corrupt(format!("object frame has no id ({kind})")))?;
            Ok(Some(Record::HistoryObject(HistoryObject {
                object_id,
                kind: kind.to_owned(),
                value: fields.get("value").cloned().unwrap_or(Value::Null),
                refs: frame.refs.clone(),
            })))
        }
        KIND_AUX => {
            let aux: AuxRecord = serde_json::from_value(frame.value.clone()).map_err(|error| {
                V3Error::Corrupt(format!("aux frame is not an aux record: {error}"))
            })?;
            Ok(Some(Record::HistoryAux(aux)))
        }
        
        
        
        KIND_HEAD => {
            let head: HistoryHead = serde_json::from_value(frame.value.clone()).map_err(|error| {
                V3Error::Corrupt(format!("head frame is not a history head: {error}"))
            })?;
            Ok(Some(Record::HistoryHead(head)))
        }
        KIND_INDEX => {
            let entities: HistoryEntities =
                serde_json::from_value(frame.value.clone()).map_err(|error| {
                    V3Error::Corrupt(format!("index frame is not an append record: {error}"))
                })?;
            Ok(Some(Record::HistoryEntities(entities)))
        }
        KIND_RECEIPT => {
            let receipt: HistoryReceipt =
                serde_json::from_value(frame.value.clone()).map_err(|error| {
                    V3Error::Corrupt(format!("receipt frame is not a receipt: {error}"))
                })?;
            Ok(Some(Record::HistoryReceipt(receipt)))
        }
        _ => Ok(None),
    }
}






pub fn index(frames: &[Frame], meta: &SessionMeta) -> V3Result<SessionIndex> {
    let mut index = SessionIndex::empty(&meta.id);
    for frame in frames {
        apply_frame(&mut index, frame)?;
    }
    finish_head(&mut index, meta);
    Ok(index)
}

pub(super) fn apply_frame(index: &mut SessionIndex, frame: &Frame) -> V3Result<()> {
    if let Some(record) = record(frame)? {
        index.apply_at(record, &mut |_| None, None)
            .map_err(|error| V3Error::Corrupt(format!("{}: replay: {error}", index.head.session_id)))?;
    }
    Ok(())
}

pub(super) fn finish_head(index: &mut SessionIndex, meta: &SessionMeta) {
    
    
    
    if index.head.object_id.is_none() {
        if let Some(head) = &meta.head {
            index.head.object_id = Some(head.clone());
            index.head.revision = v2_revision(meta);
            index.current_head_revision = index.head.revision;
        }
    }
}



fn v2_revision(meta: &SessionMeta) -> u64 {
    meta.extra
        .get("v2Revision")
        .and_then(Value::as_u64)
        .unwrap_or(u64::from(meta.rev))
}





#[derive(Debug, PartialEq)]
pub struct ReplayState {
    pub head: Option<String>,
    pub head_revision: u64,
    pub generation: u64,
    pub index_generation: u64,
    pub order: Vec<(String, String, Value)>,
    pub objects: Vec<(String, String)>,
    pub aux: Vec<(String, Option<Value>)>,
    pub receipts: Vec<(String, String, Vec<u8>)>,
}

impl ReplayState {
    
    
    pub fn difference(&self, other: &Self) -> Option<&'static str> {
        if self.head != other.head {
            return Some("head");
        }
        if self.head_revision != other.head_revision {
            return Some("head revision");
        }
        if self.generation != other.generation {
            return Some("generation");
        }
        if self.index_generation != other.index_generation {
            return Some("index generation");
        }
        if self.order != other.order {
            return Some("visible order");
        }
        if self.objects != other.objects {
            return Some("object kinds");
        }
        if self.aux != other.aux {
            return Some("aux map");
        }
        if self.receipts != other.receipts {
            return Some("receipts");
        }
        None
    }

    
    
    
    
    pub fn order_gap(&self, other: &Self) -> Vec<&str> {
        let known: std::collections::BTreeSet<&str> =
            other.order.iter().map(|(key, _, _)| key.as_str()).collect();
        self.order
            .iter()
            .filter(|(key, _, _)| !known.contains(key.as_str()))
            .map(|(key, _, _)| key.as_str())
            .take(3)
            .collect()
    }

    
    
    
    
    pub fn of(index: &SessionIndex) -> Self {
        Self {
            head: index.head.object_id.clone(),
            head_revision: index.head.revision,
            generation: index.generation,
            index_generation: index.index_generation,
            order: index
                .order
                .iter()
                .map(|(key, object)| (key.clone(), object.object_id.clone(), object.value.clone()))
                .collect(),
            objects: {
                let mut objects: Vec<(String, String)> = index
                    .objects
                    .iter()
                    .map(|(id, object)| (id.clone(), object.kind.clone()))
                    .collect();
                objects.sort();
                objects
            },
            aux: index.aux.iter().map(|(key, value)| (key.clone(), value.clone())).collect(),
            receipts: {
                let mut receipts: Vec<(String, String, Vec<u8>)> = index
                    .receipts
                    .iter()
                    .map(|(key, receipt)| {
                        (key.clone(), receipt.identity.clone(), receipt.result.clone())
                    })
                    .collect();
                receipts.sort_by(|left, right| left.0.cmp(&right.0));
                receipts
            },
        }
    }
}

fn frame_key(frame: &Frame) -> String {
    frame.id.clone().unwrap_or_else(|| frame.t.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn object_frame(id: &str, kind: &str, value: Value) -> Frame {
        Frame::object(id, Vec::new(), serde_json::json!({ "kind": kind, "value": value }))
    }

    #[test]
    fn an_object_frame_yields_the_v2_record_it_was_made_from() {
        let frame = object_frame("sha256:m1", "runtime.message", serde_json::json!({ "id": "m1" }));
        let record = record(&frame).expect("decodes").expect("object record");
        match record {
            Record::HistoryObject(object) => {
                assert_eq!(object.object_id, "sha256:m1");
                assert_eq!(object.kind, "runtime.message");
                assert_eq!(object.value, serde_json::json!({ "id": "m1" }));
            }
            other => panic!("expected an object record, got {other:?}"),
        }
    }

    #[test]
    fn a_seal_or_unknown_frame_is_not_replayed() {
        assert!(record(&Frame::new(super::super::KIND_SEAL, Value::Null)).expect("seal").is_none());
        assert!(record(&Frame::new("later-version", Value::Null)).expect("unknown").is_none());
    }

    #[test]
    fn replay_builds_the_visible_transcript_and_derives_pin_queries() {
        let meta = SessionMeta::new("session-replay");
        let frames = vec![
            object_frame(
                "sha256:m1",
                "runtime.message",
                serde_json::json!({ "id": "m1", "sessionId": "session-replay" }),
            ),
            Frame::new(
                KIND_AUX,
                serde_json::to_value(AuxRecord::Set(
                    "pin\0p1".to_owned(),
                    Some(serde_json::json!({ "metadata": { "messageId": "m1" } })),
                ))
                .expect("aux"),
            ),
        ];
        let index = index(&frames, &meta).expect("replay");
        assert_eq!(index.objects.len(), 1);
        assert_eq!(index.order.len(), 1);
        assert_eq!(index.aux.len(), 2, "the pin and the query entry it derives");
        assert_eq!(
            index.aux_value("pin-query\0m1"),
            Some(&serde_json::json!("p1")),
            "the query index stores the key without its namespace"
        );
    }
}
