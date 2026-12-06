










use crate::storage::v3::fork_base::ForkBase;
use crate::storage::v3::{V3Error, V3Result, V3Store, project};

use super::{Record, fork_remap::ForkRemap};





pub(crate) const HISTORY_FRAME_KINDS: [&str; 5] = [
    crate::storage::v3::KIND_AUX,
    crate::storage::v3::KIND_HEAD,
    crate::storage::v3::KIND_INDEX,
    crate::storage::v3::KIND_OBJ,
    crate::storage::v3::KIND_RECEIPT,
];


pub(crate) struct ForkFrame {
    
    pub log: u32,
    
    pub ordinal: u64,
    
    pub offset: u64,
    
    pub len: u32,
    
    pub record: Option<Record>,
}





pub(crate) fn has_base(store: &V3Store, session_id: &str) -> V3Result<bool> {
    let directory = store
        .layout()
        .session_dir(session_id)
        .map_err(|error| V3Error::Corrupt(error.to_string()))?;
    Ok(ForkBase::exists(&directory))
}






pub(crate) fn for_each_base_frame(
    store: &V3Store,
    session_id: &str,
    mut f: impl FnMut(ForkFrame) -> V3Result<()>,
) -> V3Result<u64> {
    let directory = store
        .layout()
        .session_dir(session_id)
        .map_err(|error| V3Error::Corrupt(error.to_string()))?;
    let Some(base) = ForkBase::load(&directory, session_id)? else {
        return Ok(0);
    };
    let total = base.total_frames();
    let mut remaps: Vec<ForkRemap> = base
        .bases
        .iter()
        .map(|entry| ForkRemap::new(&entry.from, &entry.to))
        .collect();
    base.visit(|level, ordinal, position, mut frame| {
        let mut history_record = None;
        if HISTORY_FRAME_KINDS.contains(&frame.t.as_str()) {
            store.restore_frame(&mut frame)?;
            if let Some(projected) = project::record(&frame)? {
                
                let mut projected = Some(projected);
                for remap in remaps[level..].iter_mut() {
                    let Some(current) = projected.take() else { break };
                    
                    
                    
                    if let Record::HistoryObject(object) = &current
                        && super::indexed_kind(&object.kind, &object.value).is_some()
                        && let Some(id) = object.value["id"].as_str()
                    {
                        remap.seed_entity(id);
                    }
                    projected = remap
                        .record(current)
                        .map_err(|error| V3Error::Corrupt(error.to_string()))?;
                }
                history_record = projected;
            }
        }
        f(ForkFrame {
            log: level as u32 + 1,
            ordinal,
            offset: position.offset,
            len: position.len,
            record: history_record,
        })
    })?;
    Ok(total)
}






pub(crate) fn records_from(
    store: &V3Store,
    session_id: &str,
    skip: u64,
) -> V3Result<Vec<(u64, Record)>> {
    let mut out = Vec::new();
    for_each_base_frame(store, session_id, |frame| {
        if frame.ordinal < skip {
            return Ok(());
        }
        if let Some(record) = frame.record {
            out.push((frame.ordinal, record));
        }
        Ok(())
    })?;
    Ok(out)
}
