












use std::collections::VecDeque;


pub(crate) const MAX_PARALLEL_TOOL_CALLS: usize = 4;






const SHARED_TOOL_NAMES: &[&str] = &[
    "rg",
    "grep.search",
    "grep_search",
    "file.glob",
    "file_glob",
    "file.read",
    "file_read",
    "file.list",
    "file_list",
    "diff.read",
    "diff_read",
    "git.merge.worker.read",
    "git_merge_worker_read",
    "git.merge.worker.packet",
    "git_merge_worker_packet",
    "subagent.delegate",
    "subagent_delegate",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CallSharing {
    
    Shared,
    
    Exclusive,
}


pub(crate) fn call_sharing(tool_name: &str) -> CallSharing {
    if SHARED_TOOL_NAMES.contains(&tool_name) {
        CallSharing::Shared
    } else {
        CallSharing::Exclusive
    }
}






pub(crate) struct ToolCallQueue<T> {
    limit: usize,
    running_shared: usize,
    exclusive_running: bool,
    pending: VecDeque<(CallSharing, T)>,
}

impl<T> ToolCallQueue<T> {
    pub(crate) fn new(limit: usize) -> Self {
        Self {
            limit: limit.max(1),
            running_shared: 0,
            exclusive_running: false,
            pending: VecDeque::new(),
        }
    }

    
    pub(crate) fn push(&mut self, sharing: CallSharing, item: T) -> Vec<(CallSharing, T)> {
        self.pending.push_back((sharing, item));
        self.take_startable()
    }

    
    pub(crate) fn finished(&mut self, sharing: CallSharing) -> Vec<(CallSharing, T)> {
        match sharing {
            CallSharing::Shared => self.running_shared = self.running_shared.saturating_sub(1),
            CallSharing::Exclusive => self.exclusive_running = false,
        }
        self.take_startable()
    }

    fn take_startable(&mut self) -> Vec<(CallSharing, T)> {
        let mut started = Vec::new();
        while let Some((sharing, _)) = self.pending.front() {
            let may_start = match sharing {
                CallSharing::Exclusive => !self.exclusive_running && self.running_shared == 0,
                CallSharing::Shared => !self.exclusive_running && self.running_shared < self.limit,
            };
            if !may_start {
                break;
            }
            let (sharing, item) = self.pending.pop_front().expect("the front was checked");
            match sharing {
                CallSharing::Shared => self.running_shared += 1,
                CallSharing::Exclusive => self.exclusive_running = true,
            }
            started.push((sharing, item));
        }
        started
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_model_facing_delegate_name_is_shared() {
        assert_eq!(call_sharing("subagent_delegate"), CallSharing::Shared);
        assert_eq!(call_sharing("subagent.delegate"), CallSharing::Shared);
        assert_eq!(call_sharing("file.read"), CallSharing::Shared);
        assert_eq!(call_sharing("file_read"), CallSharing::Shared);
        assert_eq!(call_sharing("bash"), CallSharing::Exclusive);
        assert_eq!(call_sharing("file.write"), CallSharing::Exclusive);
        assert_eq!(call_sharing("file_write"), CallSharing::Exclusive);
    }

    #[test]
    fn shared_calls_run_up_to_the_limit_and_the_rest_wait_their_turn() {
        let mut queue = ToolCallQueue::new(2);
        assert_eq!(
            queue.push(CallSharing::Shared, "a"),
            [(CallSharing::Shared, "a")]
        );
        assert_eq!(
            queue.push(CallSharing::Shared, "b"),
            [(CallSharing::Shared, "b")]
        );
        assert!(queue.push(CallSharing::Shared, "c").is_empty());
        assert_eq!(
            queue.finished(CallSharing::Shared),
            [(CallSharing::Shared, "c")]
        );
    }

    #[test]
    fn an_exclusive_call_waits_for_running_shared_calls_and_holds_the_queue() {
        let mut queue = ToolCallQueue::new(4);
        queue.push(CallSharing::Shared, "read-1");
        queue.push(CallSharing::Shared, "read-2");
        assert!(queue.push(CallSharing::Exclusive, "write").is_empty());
        
        assert!(queue.push(CallSharing::Shared, "read-3").is_empty());
        assert!(queue.finished(CallSharing::Shared).is_empty());
        assert_eq!(
            queue.finished(CallSharing::Shared),
            [(CallSharing::Exclusive, "write")]
        );
        assert_eq!(
            queue.finished(CallSharing::Exclusive),
            [(CallSharing::Shared, "read-3")]
        );
    }

    #[test]
    fn exclusive_calls_never_overlap() {
        let mut queue = ToolCallQueue::new(4);
        assert_eq!(
            queue.push(CallSharing::Exclusive, "a"),
            [(CallSharing::Exclusive, "a")]
        );
        assert!(queue.push(CallSharing::Exclusive, "b").is_empty());
        assert_eq!(
            queue.finished(CallSharing::Exclusive),
            [(CallSharing::Exclusive, "b")]
        );
    }
}
