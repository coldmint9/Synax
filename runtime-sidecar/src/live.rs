









use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, OnceLock};

use parking_lot::Mutex;
use serde::Serialize;
use serde_json::Value;
use tokio::sync::broadcast;


pub const RING_CAPACITY: usize = 256;

const CLOSED_RETENTION: usize = 512;
const EVENTS_PREFIX: &str = "/v1/sessions/";


#[derive(Clone, Debug, PartialEq)]
pub enum LiveItem {
    
    Event { sequence: u64, event: Value },
    
    Reset { sequence: u64 },
}

impl LiveItem {
    pub fn sequence(&self) -> u64 {
        match self {
            LiveItem::Event { sequence, .. } | LiveItem::Reset { sequence } => *sequence,
        }
    }

    
    pub fn to_ndjson(&self) -> Vec<u8> {
        #[derive(Serialize)]
        struct EventLine<'a> {
            sequence: u64,
            event: &'a Value,
        }
        #[derive(Serialize)]
        struct ResetLine {
            #[serde(rename = "type")]
            kind: &'static str,
            sequence: u64,
        }
        let encoded = match self {
            LiveItem::Event { sequence, event } => serde_json::to_vec(&EventLine {
                sequence: *sequence,
                event,
            }),
            LiveItem::Reset { sequence } => serde_json::to_vec(&ResetLine {
                kind: "reset",
                sequence: *sequence,
            }),
        };
        let mut bytes = encoded.unwrap_or_else(|_| b"{\"type\":\"error\"}".to_vec());
        bytes.push(b'\n');
        bytes
    }
}


#[derive(Clone, Debug, Serialize)]
pub struct TailEvent {
    pub seq: u64,
    pub kind: String,
    
    pub payload: Value,
}


#[derive(Clone, Debug, Serialize)]
pub struct TailText {
    
    pub from: u64,
    
    pub to: u64,
    pub delta: String,
}


#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TailSnapshot {
    pub run_id: String,
    
    pub state: &'static str,
    pub events: Vec<TailEvent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<TailText>,
    
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reset: Option<bool>,
    
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resume_after: Option<u64>,
}


fn run_state(current: &'static str, event: &Value) -> &'static str {
    let kind = event["type"].as_str().unwrap_or_default();
    match kind {
        "queued" => "queued",
        "run_failed" | "run_completed" => "finished",
        "message_delta" => "streaming_text",
        "waiting" | "permission_requested" => "waiting",
        "execution_status" if event["execution"]["phase"] == "waiting" => "waiting",
        "execution_status" if event["execution"]["phase"] == "queued" => "queued",
        "run_started" | "run_resumed" => "working",
        _ if current == "finished" => "finished",
        _ => "working",
    }
}

#[derive(Clone)]
enum Wire {
    Event(Arc<LiveItem>),
    End,
}

struct RunState {
    sequence: u64,
    ring: VecDeque<Arc<LiveItem>>,
    closed: bool,
    
    state: &'static str,
}

struct RunChannel {
    capacity: usize,
    state: Mutex<RunState>,
    wire: broadcast::Sender<Wire>,
}

impl RunChannel {
    fn new(capacity: usize) -> Self {
        let (wire, _) = broadcast::channel(capacity);
        Self {
            capacity,
            state: Mutex::new(RunState {
                sequence: 0,
                ring: VecDeque::new(),
                closed: false,
                state: "queued",
            }),
            wire,
        }
    }
}

#[derive(Default)]
struct Registry {
    runs: HashMap<String, HashMap<String, Arc<RunChannel>>>,
    closed: VecDeque<(String, String)>,
}


pub struct LiveBus {
    capacity: usize,
    registry: Mutex<Registry>,
}

impl LiveBus {
    
    pub fn new(capacity: usize) -> Self {
        Self {
            capacity: capacity.max(1),
            registry: Mutex::new(Registry::default()),
        }
    }

    
    pub fn shared() -> &'static LiveBus {
        static BUS: OnceLock<LiveBus> = OnceLock::new();
        BUS.get_or_init(|| LiveBus::new(RING_CAPACITY))
    }

    
    pub fn open(&self, session: &str, run: &str) {
        self.channel_or_open(session, run);
    }

    
    pub fn publish(&self, session: &str, run: &str, event: Value) -> u64 {
        let channel = self.channel_or_open(session, run);
        let mut state = channel.state.lock();
        if state.closed {
            return state.sequence;
        }
        state.sequence += 1;
        state.state = run_state(state.state, &event);
        let item = Arc::new(LiveItem::Event {
            sequence: state.sequence,
            event,
        });
        while state.ring.len() >= channel.capacity {
            state.ring.pop_front();
        }
        state.ring.push_back(Arc::clone(&item));
        let _ = channel.wire.send(Wire::Event(item));
        state.sequence
    }

    
    pub fn close(&self, session: &str, run: &str) -> u64 {
        let Some(channel) = self.find(session, run) else {
            return 0;
        };
        let mut state = channel.state.lock();
        if state.closed {
            return state.sequence;
        }
        state.closed = true;
        state.state = "finished";
        let last = state.sequence;
        
        
        
        let _ = channel.wire.send(Wire::End);
        drop(state);
        let mut registry = self.registry.lock();
        registry
            .closed
            .push_back((session.to_owned(), run.to_owned()));
        last
    }

    
    
    
    
    
    
    
    pub fn tail(&self, session: &str, run: &str, after: u64, text_after: u64) -> TailSnapshot {
        let Some(channel) = self.find(session, run) else {
            return TailSnapshot {
                run_id: run.to_owned(),
                state: "finished",
                events: Vec::new(),
                text: None,
                reset: Some(true),
                resume_after: None,
            };
        };
        let state = channel.state.lock();
        let current = state.sequence;
        let first = state.ring.front().map(|item| item.sequence());
        let cursor_lost = |cursor: u64| -> bool {
            if cursor > current {
                return true;
            }
            match first {
                Some(first) => cursor.saturating_add(1) < first,
                None => state.closed && cursor < current,
            }
        };
        let reset = cursor_lost(after) || cursor_lost(text_after);
        let mut events = Vec::new();
        let mut text = None;
        if !reset {
            for item in &state.ring {
                if let LiveItem::Event { sequence, event } = &**item
                    && *sequence > after
                {
                    events.push(TailEvent {
                        seq: *sequence,
                        kind: event["type"].as_str().unwrap_or_default().to_owned(),
                        payload: event.clone(),
                    });
                }
            }
            let from = text_after.saturating_add(1);
            let to = current;
            let delta: String = state
                .ring
                .iter()
                .filter_map(|item| match &**item {
                    LiveItem::Event { sequence, event }
                        if *sequence > text_after && event["type"] == "message_delta" =>
                    {
                        event["delta"].as_str()
                    }
                    _ => None,
                })
                .collect();
            if !delta.is_empty() && to >= from {
                text = Some(TailText { from, to, delta });
            }
        }
        TailSnapshot {
            run_id: run.to_owned(),
            state: state.state,
            events,
            text,
            reset: reset.then_some(true),
            resume_after: reset.then(|| first.map_or(current, |seq| seq.saturating_sub(1))),
        }
    }

    
    
    
    
    pub fn subscribe(&self, session: &str, run: &str, after: Option<u64>) -> LiveStream {
        let Some(channel) = self.find(session, run) else {
            let mut pending = VecDeque::new();
            pending.push_back(Arc::new(LiveItem::Reset { sequence: 0 }));
            return LiveStream {
                feed: Feed::Finished,
                pending,
                ended: true,
            };
        };
        let state = channel.state.lock();
        let wire = channel.wire.subscribe();
        let ended = state.closed;
        let mut pending = VecDeque::new();
        let cursor = after.unwrap_or(0);
        if cursor < state.sequence {
            let first = state.ring.front().map(|item| item.sequence());
            if first.is_none_or(|first| cursor.saturating_add(1) < first) {
                pending.push_back(Arc::new(LiveItem::Reset {
                    sequence: state.sequence,
                }));
            } else {
                pending.extend(
                    state
                        .ring
                        .iter()
                        .filter(|item| item.sequence() > cursor)
                        .cloned(),
                );
            }
        }
        drop(state);
        LiveStream {
            feed: Feed::Live { channel, wire },
            pending,
            ended,
        }
    }

    fn find(&self, session: &str, run: &str) -> Option<Arc<RunChannel>> {
        self.registry
            .lock()
            .runs
            .get(session)?
            .get(run)
            .map(Arc::clone)
    }

    fn channel_or_open(&self, session: &str, run: &str) -> Arc<RunChannel> {
        let mut registry = self.registry.lock();
        if let Some(channel) = registry.runs.get(session).and_then(|runs| runs.get(run)) {
            return Arc::clone(channel);
        }
        while registry.closed.len() > CLOSED_RETENTION {
            let Some((closed_session, closed_run)) = registry.closed.pop_front() else {
                break;
            };
            let empty = match registry.runs.get_mut(&closed_session) {
                Some(runs) => {
                    runs.remove(&closed_run);
                    runs.is_empty()
                }
                None => false,
            };
            if empty {
                registry.runs.remove(&closed_session);
            }
        }
        let channel = Arc::new(RunChannel::new(self.capacity));
        registry
            .runs
            .entry(session.to_owned())
            .or_default()
            .insert(run.to_owned(), Arc::clone(&channel));
        channel
    }
}

enum Feed {
    
    Live {
        channel: Arc<RunChannel>,
        wire: broadcast::Receiver<Wire>,
    },
    Finished,
}


pub struct LiveStream {
    feed: Feed,
    pending: VecDeque<Arc<LiveItem>>,
    ended: bool,
}

impl LiveStream {
    
    pub async fn next(&mut self) -> Option<Arc<LiveItem>> {
        loop {
            if let Some(item) = self.pending.pop_front() {
                return Some(item);
            }
            if self.ended {
                return None;
            }
            let Feed::Live { channel, wire } = &mut self.feed else {
                self.ended = true;
                return None;
            };
            match wire.recv().await {
                Ok(Wire::Event(item)) => return Some(item),
                Ok(Wire::End) => {
                    self.ended = true;
                    return None;
                }
                
                
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    let sequence = channel.state.lock().sequence;
                    self.ended = true;
                    return Some(Arc::new(LiveItem::Reset { sequence }));
                }
                Err(broadcast::error::RecvError::Closed) => {
                    self.ended = true;
                    return None;
                }
            }
        }
    }
}


pub enum Route<'a> {
    
    Events {
        session: &'a str,
        run: &'a str,
        after: Option<u64>,
    },
    
    BadRequest(&'static str),
    
    NotMine,
}


pub fn route(path: &str) -> Route<'_> {
    let (path, query) = match path.split_once('?') {
        Some((path, query)) => (path, Some(query)),
        None => (path, None),
    };
    let Some(rest) = path.strip_prefix(EVENTS_PREFIX) else {
        return Route::NotMine;
    };
    let parts: Vec<&str> = rest.split('/').collect();
    let [session, "runs", run, "events"] = parts.as_slice() else {
        return Route::NotMine;
    };
    if session.is_empty() || run.is_empty() {
        return Route::NotMine;
    }
    let after = match query.and_then(|query| {
        query
            .split('&')
            .find_map(|part| part.strip_prefix("after="))
    }) {
        None => None,
        Some(value) => match value.parse::<u64>() {
            Ok(after) => Some(after),
            Err(_) => return Route::BadRequest("invalid event cursor"),
        },
    };
    Route::Events {
        session,
        run,
        after,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn two_subscribers_receive_the_same_events_in_order() {
        let bus = LiveBus::new(8);
        bus.open("s", "r");
        let mut first = bus.subscribe("s", "r", Some(0));
        let mut second = bus.subscribe("s", "r", None);
        for step in 1..=3 {
            bus.publish("s", "r", json!({"type":"step","n":step}));
        }
        for stream in [&mut first, &mut second] {
            for step in 1..=3 {
                let item = stream.next().await.expect("event");
                assert_eq!(
                    *item,
                    LiveItem::Event {
                        sequence: step,
                        event: json!({"type":"step","n":step})
                    }
                );
            }
        }
    }

    #[tokio::test]
    async fn a_stale_cursor_resets_then_follows_live_events() {
        let bus = LiveBus::new(2);
        bus.open("s", "r");
        for step in 1..=5 {
            bus.publish("s", "r", json!({"type":"step","n":step}));
        }
        let mut stale = bus.subscribe("s", "r", Some(1));
        assert_eq!(
            *stale.next().await.expect("reset"),
            LiveItem::Reset { sequence: 5 }
        );
        bus.publish("s", "r", json!({"type":"step","n":6}));
        assert_eq!(
            *stale.next().await.expect("live"),
            LiveItem::Event {
                sequence: 6,
                event: json!({"type":"step","n":6})
            }
        );
    }

    #[tokio::test]
    async fn a_cursor_inside_the_ring_replays_the_tail() {
        let bus = LiveBus::new(4);
        bus.open("s", "r");
        for step in 1..=3 {
            bus.publish("s", "r", json!({"type":"step","n":step}));
        }
        let mut resumed = bus.subscribe("s", "r", Some(1));
        assert_eq!(resumed.next().await.expect("event").sequence(), 2);
        assert_eq!(resumed.next().await.expect("event").sequence(), 3);
        bus.publish("s", "r", json!({"type":"step","n":4}));
        assert_eq!(resumed.next().await.expect("live").sequence(), 4);
    }

    #[tokio::test]
    async fn closing_the_run_ends_every_stream() {
        let bus = LiveBus::new(8);
        bus.open("s", "r");
        let mut first = bus.subscribe("s", "r", Some(0));
        let mut second = bus.subscribe("s", "r", None);
        bus.publish("s", "r", json!({"type":"step","n":1}));
        assert_eq!(first.next().await.expect("event").sequence(), 1);
        assert_eq!(second.next().await.expect("event").sequence(), 1);
        assert_eq!(bus.close("s", "r"), 1);
        assert!(first.next().await.is_none());
        assert!(second.next().await.is_none());
        let mut late = bus.subscribe("s", "r", Some(0));
        
        
        assert_eq!(late.next().await.expect("final event").sequence(), 1);
        assert!(late.next().await.is_none());
        assert_eq!(bus.publish("s", "r", json!({"type":"step","n":2})), 1);
    }

    #[tokio::test]
    async fn the_ring_trims_without_panicking() {
        let bus = LiveBus::new(2);
        bus.open("s", "r");
        for step in 1..=5 {
            bus.publish("s", "r", json!({"type":"step","n":step}));
        }
        let mut stale = bus.subscribe("s", "r", Some(0));
        assert_eq!(
            *stale.next().await.expect("reset"),
            LiveItem::Reset { sequence: 5 }
        );
        let mut tail = bus.subscribe("s", "r", Some(3));
        assert_eq!(tail.next().await.expect("event").sequence(), 4);
        assert_eq!(tail.next().await.expect("event").sequence(), 5);
    }

    #[tokio::test]
    async fn a_subscriber_that_falls_behind_the_ring_is_reset() {
        let bus = LiveBus::new(2);
        bus.open("s", "r");
        let mut slow = bus.subscribe("s", "r", Some(0));
        for step in 1..=5 {
            bus.publish("s", "r", json!({"type":"step","n":step}));
        }
        assert_eq!(
            *slow.next().await.expect("reset"),
            LiveItem::Reset { sequence: 5 }
        );
        assert!(slow.next().await.is_none());
    }

    #[tokio::test]
    async fn an_unknown_run_resets_before_ending() {
        let bus = LiveBus::new(4);
        let mut stream = bus.subscribe("s", "r", None);
        assert_eq!(
            *stream.next().await.expect("reset"),
            LiveItem::Reset { sequence: 0 }
        );
        assert!(stream.next().await.is_none());
    }

    #[test]
    fn ndjson_lines_carry_the_sequence() {
        let event = LiveItem::Event {
            sequence: 7,
            event: json!({"type":"message"}),
        };
        assert_eq!(
            String::from_utf8(event.to_ndjson()).expect("utf8"),
            "{\"sequence\":7,\"event\":{\"type\":\"message\"}}\n"
        );
        let reset = LiveItem::Reset { sequence: 9 };
        assert_eq!(
            String::from_utf8(reset.to_ndjson()).expect("utf8"),
            "{\"type\":\"reset\",\"sequence\":9}\n"
        );
    }

    #[test]
    fn the_event_path_parses_a_cursor() {
        assert!(matches!(
            route("/v1/sessions/s1/runs/r1/events"),
            Route::Events {
                session: "s1",
                run: "r1",
                after: None
            }
        ));
        assert!(matches!(
            route("/v1/sessions/s1/runs/r1/events?after=12"),
            Route::Events {
                after: Some(12),
                ..
            }
        ));
        assert!(matches!(
            route("/v1/sessions/s1/runs/r1/events?after=x"),
            Route::BadRequest(_)
        ));
        assert!(matches!(route("/v1/sessions/s1/events"), Route::NotMine));
        assert!(matches!(
            route("/agent-loop/events?loopId=a&after=1"),
            Route::NotMine
        ));
    }

    #[test]
    fn tail_returns_contiguous_events_and_text_from_one_cursor() {
        let bus = LiveBus::new(8);
        bus.open("s", "r");
        assert_eq!(bus.tail("s", "r", 0, 0).state, "queued");
        bus.publish("s", "r", json!({"type": "run_started"}));
        bus.publish("s", "r", json!({"type": "message_delta", "delta": "hel"}));
        bus.publish("s", "r", json!({"type": "message_delta", "delta": "lo"}));

        let tail = bus.tail("s", "r", 1, 1);
        assert_eq!(tail.state, "streaming_text");
        assert_eq!(
            tail.events
                .iter()
                .map(|event| event.seq)
                .collect::<Vec<_>>(),
            vec![2, 3]
        );
        let text = tail.text.expect("text");
        assert_eq!((text.from, text.to), (2, 3));
        assert_eq!(text.delta, "hello");
        assert!(tail.reset.is_none());
    }

    #[test]
    fn tail_resets_a_cursor_older_than_the_ring() {
        let bus = LiveBus::new(2);
        bus.open("s", "r");
        for step in 1..=4 {
            bus.publish("s", "r", json!({"type": "step", "n": step}));
        }
        let tail = bus.tail("s", "r", 0, 0);
        assert_eq!(tail.reset, Some(true));
        assert_eq!(tail.resume_after, Some(2));
        assert!(tail.events.is_empty());
        assert!(tail.text.is_none());
        let retained = bus.tail("s", "r", 2, 2);
        assert_eq!(retained.reset, None);
        assert_eq!(
            retained
                .events
                .iter()
                .map(|event| event.seq)
                .collect::<Vec<_>>(),
            vec![3, 4]
        );
    }

    #[test]
    fn a_finished_run_allows_one_final_read() {
        let bus = LiveBus::new(2);
        bus.open("s", "r");
        bus.publish("s", "r", json!({"type": "run_completed"}));
        bus.close("s", "r");
        let tail = bus.tail("s", "r", 0, 0);
        assert_eq!(tail.state, "finished");
        assert_eq!(tail.events.len(), 1);
        assert_eq!(tail.events[0].seq, 1);
        assert!(tail.reset.is_none());
    }
}
