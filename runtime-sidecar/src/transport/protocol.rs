use prost::Message;
use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION: &str = "synax.runtime.v2";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientMessage {
    Hello { token: String },
    Health,
    Shutdown,
    Ping,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMessage {
    Ready {
        protocol: String,
        transport: String,
        capabilities: Vec<String>,
    },
    Health {
        ok: bool,
        protocol: String,
    },
    Pong,
    Ack {
        request: String,
    },
    Error {
        code: String,
        message: String,
    },
}

pub fn decode_client_message(bytes: &[u8]) -> Result<ClientMessage, serde_json::Error> {
    serde_json::from_slice(bytes)
}

pub fn encode_server_message(message: &ServerMessage) -> Result<Vec<u8>, serde_json::Error> {
    serde_json::to_vec(message)
}

#[derive(Clone, PartialEq, Message)]
pub struct WireEnvelope {
    #[prost(string, tag = "1")]
    pub request_id: String,
    #[prost(string, tag = "2")]
    pub session_id: String,
    #[prost(uint64, tag = "3")]
    pub epoch: u64,
    #[prost(uint64, tag = "4")]
    pub revision: u64,
    #[prost(
        oneof = "wire_envelope::Body",
        tags = "10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 60, 61"
    )]
    pub body: Option<wire_envelope::Body>,
}

pub mod wire_envelope {
    use super::{
        WireAck, WireActivateRun, WireAdmitRun, WireAppendStream, WireControlCommand,
        WireControlState, WireCredit, WireError, WireEventBatch, WireFileEditCommand,
        WireFileEditState, WireFinishRun, WireFlowCommand, WireFlowState, WireHealth,
        WireHealthResponse, WireHello, WireHistoryCommand, WireHistoryState, WireImportProjection,
        WireImportProjectionResponse, WireImportStream, WireImportStreamResponse, WireIssueTicket,
        WireOfficeExtractCommand, WireOfficeExtractState, WirePing, WirePong, WireQueueMutation,
        WireQueueRead, WireQueueState, WireReady, WireRecordState, WireRecordStateResponse,
        WireReplay, WireRunAdmission, WireSeedUi, WireSessionList, WireSessionListResponse,
        WireSessionRepair, WireSessionRepairResponse, WireShutdown, WireSnapshot,
        WireSnapshotResponse, WireSubscribe, WireTicket, WireUiSnapshot, WireUiSnapshotResponse,
        WireWorkspaceIndexCommand, WireWorkspaceIndexState,
    };
    use prost::Oneof;

    #[derive(Clone, PartialEq, Oneof)]
    pub enum Body {
        #[prost(message, tag = "50")]
        RecordState(WireRecordState),
        #[prost(message, tag = "51")]
        RecordStateResponse(WireRecordStateResponse),
        #[prost(message, tag = "48")]
        WorkspaceIndexCommand(WireWorkspaceIndexCommand),
        #[prost(message, tag = "49")]
        WorkspaceIndexState(WireWorkspaceIndexState),
        #[prost(message, tag = "52")]
        FileEditCommand(WireFileEditCommand),
        #[prost(message, tag = "53")]
        FileEditState(WireFileEditState),
        #[prost(message, tag = "54")]
        OfficeExtractCommand(WireOfficeExtractCommand),
        #[prost(message, tag = "55")]
        OfficeExtractState(WireOfficeExtractState),
        #[prost(message, tag = "56")]
        FlowCommand(WireFlowCommand),
        #[prost(message, tag = "57")]
        FlowState(WireFlowState),
        #[prost(message, tag = "36")]
        QueueRead(WireQueueRead),
        #[prost(message, tag = "37")]
        QueueState(WireQueueState),
        #[prost(message, tag = "38")]
        ControlCommand(WireControlCommand),
        #[prost(message, tag = "39")]
        ControlState(WireControlState),
        #[prost(message, tag = "40")]
        HistoryCommand(WireHistoryCommand),
        #[prost(message, tag = "41")]
        HistoryState(WireHistoryState),
        #[prost(message, tag = "42")]
        SessionList(WireSessionList),
        #[prost(message, tag = "43")]
        SessionListResponse(WireSessionListResponse),
        #[prost(message, tag = "60")]
        SessionRepair(WireSessionRepair),
        #[prost(message, tag = "61")]
        SessionRepairResponse(WireSessionRepairResponse),
        #[prost(message, tag = "44")]
        ImportProjection(WireImportProjection),
        #[prost(message, tag = "45")]
        ImportProjectionResponse(WireImportProjectionResponse),
        #[prost(message, tag = "46")]
        ImportStream(WireImportStream),
        #[prost(message, tag = "47")]
        ImportStreamResponse(WireImportStreamResponse),
        #[prost(message, tag = "34")]
        ActivateRun(WireActivateRun),
        #[prost(message, tag = "35")]
        QueueMutation(WireQueueMutation),
        #[prost(message, tag = "31")]
        SeedUi(WireSeedUi),
        #[prost(message, tag = "32")]
        UiSnapshot(WireUiSnapshot),
        #[prost(message, tag = "33")]
        UiSnapshotResponse(WireUiSnapshotResponse),
        #[prost(message, tag = "28")]
        IssueTicket(WireIssueTicket),
        #[prost(message, tag = "29")]
        Ticket(WireTicket),
        #[prost(message, tag = "30")]
        Credit(WireCredit),
        #[prost(message, tag = "27")]
        FinishRun(WireFinishRun),
        #[prost(message, tag = "10")]
        Hello(WireHello),
        #[prost(message, tag = "11")]
        Health(WireHealth),
        #[prost(message, tag = "12")]
        Shutdown(WireShutdown),
        #[prost(message, tag = "13")]
        Ping(WirePing),
        #[prost(message, tag = "14")]
        AdmitRun(WireAdmitRun),
        #[prost(message, tag = "15")]
        AppendStream(WireAppendStream),
        #[prost(message, tag = "16")]
        Snapshot(WireSnapshot),
        #[prost(message, tag = "17")]
        Replay(WireReplay),
        #[prost(message, tag = "18")]
        Subscribe(WireSubscribe),
        #[prost(message, tag = "19")]
        Ready(WireReady),
        #[prost(message, tag = "20")]
        HealthResponse(WireHealthResponse),
        #[prost(message, tag = "21")]
        Pong(WirePong),
        #[prost(message, tag = "22")]
        Ack(WireAck),
        #[prost(message, tag = "23")]
        Error(WireError),
        #[prost(message, tag = "24")]
        RunAdmission(WireRunAdmission),
        #[prost(message, tag = "25")]
        SnapshotResponse(WireSnapshotResponse),
        #[prost(message, tag = "26")]
        EventBatch(WireEventBatch),
    }
}

macro_rules! wire_messages {
    ($($name:ident),+; $fields:tt) => {
        $(
            #[derive(Clone, PartialEq, Message)]
            pub struct $name $fields
        )+
    };
}

wire_messages!(
    WireQueueRead,
    WireUiSnapshot,
    WireRecordState,
    WireHealth,
    WireShutdown,
    WirePing,
    WireSnapshot,
    WirePong; {});

wire_messages!(
    WireWorkspaceIndexCommand,
    WireFlowCommand,
    WireFileEditCommand,
    WireControlCommand,
    WireHistoryCommand,
    WireQueueMutation; {
    #[prost(string, tag = "1")]
    pub operation: String,
    #[prost(bytes = "vec", tag = "2")]
    pub payload: Vec<u8>,
});

wire_messages!(
    WireWorkspaceIndexState,
    WireFlowState,
    WireFileEditState,
    WireControlState,
    WireHistoryState,
    WireRecordStateResponse; {
    #[prost(bytes = "vec", tag = "1")]
    pub state_json: Vec<u8>,
});

wire_messages!(
    WireImportProjection,
    WireImportProjectionResponse,
    WireImportStreamResponse,
    WireUiSnapshotResponse; {
    #[prost(bytes = "vec", tag = "1")]
    pub snapshot_json: Vec<u8>,
});

wire_messages!(WireReplay, WireSubscribe; {
    #[prost(uint64, tag = "1")]
    pub after: u64,
});

#[derive(Clone, PartialEq, Message)]
pub struct WireHello {
    #[prost(string, tag = "2")]
    pub client_id: String,
    #[prost(string, tag = "1")]
    pub token: String,
}

#[derive(Clone, PartialEq, Message)]
pub struct WireActivateRun {
    #[prost(bytes = "vec", tag = "1")]
    pub run_json: Vec<u8>,
}

#[derive(Clone, PartialEq, Message)]
pub struct WireQueueState {
    #[prost(bytes = "vec", tag = "1")]
    pub queue_json: Vec<u8>,
}

#[derive(Clone, PartialEq, Message)]
pub struct WireOfficeExtractCommand {
    #[prost(string, tag = "1")]
    pub request_id: String,
    #[prost(string, tag = "2")]
    pub filename: String,
    #[prost(string, tag = "3")]
    pub media_type: String,
    
    #[prost(string, tag = "4")]
    pub path: String,
}


#[derive(Clone, PartialEq, Message)]
pub struct WireOfficeExtractState {
    #[prost(string, tag = "1")]
    pub request_id: String,
    #[prost(bool, tag = "2")]
    pub ok: bool,
    #[prost(string, tag = "3")]
    pub text: String,
    #[prost(string, repeated, tag = "4")]
    pub warnings: Vec<String>,
    #[prost(message, optional, tag = "5")]
    pub stats: Option<WireOfficeExtractStats>,
    #[prost(message, repeated, tag = "6")]
    pub images: Vec<WireOfficeExtractImage>,
    #[prost(message, optional, tag = "7")]
    pub error: Option<WireOfficeExtractError>,
    
    #[prost(string, optional, tag = "8")]
    pub text_path: Option<String>,
    
    
    #[prost(uint64, tag = "9")]
    pub text_chars: u64,
}


#[derive(Clone, PartialEq, Message)]
pub struct WireOfficeExtractStats {
    #[prost(uint64, tag = "1")]
    pub sheets: u64,
    #[prost(uint64, tag = "2")]
    pub cells: u64,
    #[prost(uint64, tag = "3")]
    pub slides: u64,
    #[prost(uint64, tag = "4")]
    pub paragraphs: u64,
    #[prost(uint64, tag = "5")]
    pub images_total: u64,
    #[prost(bool, tag = "6")]
    pub truncated: bool,
}


#[derive(Clone, PartialEq, Message)]
pub struct WireOfficeExtractImage {
    #[prost(string, tag = "1")]
    pub path: String,
    #[prost(string, tag = "2")]
    pub media_type: String,
    #[prost(string, tag = "3")]
    pub format: String,
    #[prost(string, optional, tag = "4")]
    pub alt: Option<String>,
    #[prost(string, optional, tag = "5")]
    pub sheet: Option<String>,
    #[prost(string, optional, tag = "6")]
    pub anchor: Option<String>,
}


#[derive(Clone, PartialEq, Message)]
pub struct WireOfficeExtractError {
    #[prost(string, tag = "1")]
    pub code: String,
    #[prost(string, tag = "2")]
    pub message: String,
}

#[derive(Clone, PartialEq, Message)]
pub struct WireSessionList {
    #[prost(string, tag = "1")]
    pub after: String,
    #[prost(string, tag = "2")]
    pub id: String,
    #[prost(string, tag = "3")]
    pub view: String,
}

#[derive(Clone, PartialEq, Message)]
pub struct WireSessionListResponse {
    #[prost(bytes = "vec", tag = "1")]
    pub sessions_json: Vec<u8>,
}









#[derive(Clone, PartialEq, Message)]
pub struct WireSessionRepair {
    #[prost(bool, optional, tag = "1")]
    pub dry_run: Option<bool>,
}



#[derive(Clone, PartialEq, Message)]
pub struct WireSessionRepairResponse {
    #[prost(bytes = "vec", tag = "1")]
    pub result_json: Vec<u8>,
}

#[derive(Clone, PartialEq, Message)]
pub struct WireImportStream {
    #[prost(bytes = "vec", tag = "1")]
    pub events_json: Vec<u8>,
}

#[derive(Clone, PartialEq, Message)]
pub struct WireSeedUi {
    #[prost(bytes = "vec", tag = "1")]
    pub session_json: Vec<u8>,
}
#[derive(Clone, PartialEq, Message)]
pub struct WireIssueTicket {
    #[prost(string, tag = "1")]
    pub client_id: String,
}
#[derive(Clone, PartialEq, Message)]
pub struct WireTicket {
    #[prost(string, tag = "1")]
    pub token: String,
    #[prost(uint64, tag = "2")]
    pub expires_at_ms: u64,
}
#[derive(Clone, PartialEq, Message)]
pub struct WireCredit {
    #[prost(uint64, tag = "1")]
    pub through_sequence: u64,
}

#[derive(Clone, PartialEq, Message)]
pub struct WireAdmitRun {
    #[prost(string, tag = "1")]
    pub body_hash: String,
    #[prost(string, tag = "2")]
    pub run_id: String,
    #[prost(bytes = "vec", tag = "3")]
    pub queue_item_json: Vec<u8>,
    #[prost(bytes = "vec", tag = "4")]
    pub run_json: Vec<u8>,
}

#[derive(Clone, PartialEq, Message)]
pub struct WireFinishRun {
    #[prost(string, tag = "1")]
    pub run_id: String,
    #[prost(string, tag = "2")]
    pub status: String,
    #[prost(bytes = "vec", tag = "3")]
    pub run_json: Vec<u8>,
}

#[derive(Clone, PartialEq, Message)]
pub struct WireAppendStream {
    #[prost(string, tag = "1")]
    pub run_id: String,
    #[prost(string, tag = "2")]
    pub producer_id: String,
    #[prost(uint64, tag = "3")]
    pub producer_sequence: u64,
    #[prost(message, repeated, tag = "4")]
    pub events: Vec<WirePendingEvent>,
    #[prost(uint32, tag = "5")]
    pub durability: u32,
}

#[derive(Clone, PartialEq, Message)]
pub struct WirePendingEvent {
    #[prost(string, tag = "1")]
    pub kind: String,
    #[prost(bytes = "vec", tag = "2")]
    pub payload: Vec<u8>,
}

#[derive(Clone, PartialEq, Message)]
pub struct WireReady {
    #[prost(string, tag = "1")]
    pub protocol: String,
    #[prost(string, tag = "2")]
    pub transport: String,
    #[prost(string, repeated, tag = "3")]
    pub capabilities: Vec<String>,
}

#[derive(Clone, PartialEq, Message)]
pub struct WireHealthResponse {
    #[prost(bool, tag = "1")]
    pub ok: bool,
    #[prost(string, tag = "2")]
    pub protocol: String,
}

#[derive(Clone, PartialEq, Message)]
pub struct WireAck {
    #[prost(string, tag = "1")]
    pub request: String,
}

#[derive(Clone, PartialEq, Message)]
pub struct WireError {
    #[prost(string, tag = "1")]
    pub code: String,
    #[prost(string, tag = "2")]
    pub message: String,
    #[prost(uint64, optional, tag = "3")]
    pub expected: Option<u64>,
    #[prost(uint64, optional, tag = "4")]
    pub actual: Option<u64>,
    
    
    
    #[prost(string, optional, tag = "5")]
    pub kind: Option<String>,
}

#[derive(Clone, PartialEq, Message)]
pub struct WireRunAdmission {
    #[prost(string, tag = "1")]
    pub run_id: String,
    #[prost(uint64, tag = "2")]
    pub epoch: u64,
    #[prost(uint64, tag = "3")]
    pub revision: u64,
    #[prost(bool, tag = "4")]
    pub reused: bool,
}

#[derive(Clone, PartialEq, Message)]
pub struct WireSnapshotResponse {
    #[prost(uint64, tag = "1")]
    pub epoch: u64,
    #[prost(uint64, tag = "2")]
    pub revision: u64,
    #[prost(string, optional, tag = "3")]
    pub active_run_id: Option<String>,
    #[prost(uint64, tag = "4")]
    pub cursor: u64,
    #[prost(uint64, tag = "5")]
    pub retained_from: u64,
}

#[derive(Clone, PartialEq, Message)]
pub struct WireEventBatch {
    #[prost(message, repeated, tag = "1")]
    pub events: Vec<WireStreamEvent>,
}

#[derive(Clone, PartialEq, Message)]
pub struct WireStreamEvent {
    #[prost(uint64, tag = "1")]
    pub sequence: u64,
    #[prost(string, tag = "2")]
    pub run_id: String,
    #[prost(string, tag = "3")]
    pub kind: String,
    #[prost(bytes = "vec", tag = "4")]
    pub payload: Vec<u8>,
    #[prost(bool, tag = "5")]
    pub ephemeral: bool,
}

pub fn decode_wire(bytes: &[u8]) -> Result<WireEnvelope, prost::DecodeError> {
    WireEnvelope::decode(bytes)
}

pub fn encode_wire(envelope: &WireEnvelope) -> Vec<u8> {
    envelope.encode_to_vec()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocol_round_trips_hello() {
        let input = br#"{"type":"hello","token":"secret"}"#;
        assert_eq!(
            decode_client_message(input).unwrap(),
            ClientMessage::Hello {
                token: "secret".to_owned()
            }
        );
    }

    #[test]
    fn ready_message_contains_protocol_version() {
        let encoded = encode_server_message(&ServerMessage::Ready {
            protocol: PROTOCOL_VERSION.to_owned(),
            transport: "websocket".to_owned(),
            capabilities: vec!["health".to_owned()],
        })
        .unwrap();
        let text = String::from_utf8(encoded).unwrap();
        assert!(text.contains(PROTOCOL_VERSION));
    }

    #[test]
    fn binary_envelope_round_trips_admission() {
        let envelope = WireEnvelope {
            request_id: "req-1".to_owned(),
            session_id: "session-1".to_owned(),
            epoch: 1,
            revision: 0,
            body: Some(wire_envelope::Body::AdmitRun(WireAdmitRun {
                body_hash: "hash".to_owned(),
                run_id: "run-1".to_owned(),
                queue_item_json: Vec::new(),
                run_json: Vec::new(),
            })),
        };
        let decoded = decode_wire(&encode_wire(&envelope)).unwrap();
        assert_eq!(decoded, envelope);
    }

    
    
    
    
    #[test]
    fn binary_envelope_decodes_the_client_session_repair_frame() {
        let request = WireEnvelope {
            request_id: String::new(),
            session_id: String::new(),
            epoch: 0,
            revision: 0,
            body: Some(wire_envelope::Body::SessionRepair(WireSessionRepair {
                dry_run: Some(false),
            })),
        };
        assert_eq!(encode_wire(&request), [0xE2, 0x03, 0x02, 0x08, 0x00]);
        assert_eq!(
            decode_wire(&[0xE2, 0x03, 0x02, 0x08, 0x00]).unwrap(),
            request
        );

        
        assert_eq!(
            decode_wire(&[0xE2, 0x03, 0x00]).unwrap().body,
            Some(wire_envelope::Body::SessionRepair(WireSessionRepair {
                dry_run: None,
            }))
        );

        
        let response = WireEnvelope {
            request_id: String::new(),
            session_id: String::new(),
            epoch: 0,
            revision: 0,
            body: Some(wire_envelope::Body::SessionRepairResponse(
                WireSessionRepairResponse {
                    result_json: br#"{"mode":"truncate"}"#.to_vec(),
                },
            )),
        };
        let encoded = encode_wire(&response);
        assert_eq!(&encoded[..2], [0xEA, 0x03]);
        assert_eq!(decode_wire(&encoded).unwrap(), response);
    }

    #[test]
    fn binary_envelope_round_trips_record_state() {
        for body in [
            wire_envelope::Body::RecordState(WireRecordState {}),
            wire_envelope::Body::RecordStateResponse(WireRecordStateResponse {
                state_json: vec![0, 128, 255],
            }),
        ] {
            let envelope = WireEnvelope {
                request_id: "state-1".to_owned(),
                session_id: "s".to_owned(),
                epoch: 0,
                revision: 0,
                body: Some(body),
            };
            assert_eq!(decode_wire(&encode_wire(&envelope)).unwrap(), envelope);
        }
    }

    #[test]
    fn binary_envelope_round_trips_office_extract() {
        let request = WireEnvelope {
            request_id: "req-office-1".to_owned(),
            session_id: "s".to_owned(),
            epoch: 0,
            revision: 0,
            body: Some(wire_envelope::Body::OfficeExtractCommand(
                WireOfficeExtractCommand {
                    request_id: "req-office-1".to_owned(),
                    filename: "sales.xlsx".to_owned(),
                    media_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                        .to_owned(),
                    path: "/tmp/sales.xlsx".to_owned(),
                },
            )),
        };
        assert_eq!(decode_wire(&encode_wire(&request)).unwrap(), request);

        let response = WireEnvelope {
            request_id: "req-office-1".to_owned(),
            session_id: "s".to_owned(),
            epoch: 0,
            revision: 0,
            body: Some(wire_envelope::Body::OfficeExtractState(
                WireOfficeExtractState {
                    request_id: "req-office-1".to_owned(),
                    ok: true,
                    text: "工作表：数据".to_owned(),
                    warnings: vec!["降级读取".to_owned()],
                    stats: Some(WireOfficeExtractStats {
                        sheets: 1,
                        cells: 2,
                        slides: 0,
                        paragraphs: 0,
                        images_total: 1,
                        truncated: false,
                    }),
                    images: vec![WireOfficeExtractImage {
                        path: "/tmp/synax-office/a1.png".to_owned(),
                        media_type: "image/png".to_owned(),
                        format: "png".to_owned(),
                        alt: Some("示例图".to_owned()),
                        sheet: Some("数据".to_owned()),
                        anchor: Some("A1:C3".to_owned()),
                    }],
                    error: None,
                    text_path: None,
                    
                    text_chars: 6,
                },
            )),
        };
        assert_eq!(decode_wire(&encode_wire(&response)).unwrap(), response);

        
        let spilled = WireEnvelope {
            request_id: "req-office-3".to_owned(),
            session_id: "s".to_owned(),
            epoch: 0,
            revision: 0,
            body: Some(wire_envelope::Body::OfficeExtractState(
                WireOfficeExtractState {
                    request_id: "req-office-3".to_owned(),
                    ok: true,
                    text: String::new(),
                    warnings: Vec::new(),
                    stats: None,
                    images: Vec::new(),
                    error: None,
                    text_path: Some("/tmp/synax-office-extract/req-office-3.txt".to_owned()),
                    text_chars: 1_790_000,
                },
            )),
        };
        assert_eq!(decode_wire(&encode_wire(&spilled)).unwrap(), spilled);

        
        let failure = WireEnvelope {
            request_id: "req-office-2".to_owned(),
            session_id: "s".to_owned(),
            epoch: 0,
            revision: 0,
            body: Some(wire_envelope::Body::OfficeExtractState(
                WireOfficeExtractState {
                    request_id: "req-office-2".to_owned(),
                    ok: false,
                    text: String::new(),
                    warnings: Vec::new(),
                    stats: None,
                    images: Vec::new(),
                    error: Some(WireOfficeExtractError {
                        code: "TooLarge".to_owned(),
                        message: "extracted text is over the limit".to_owned(),
                    }),
                    text_path: None,
                    text_chars: 0,
                },
            )),
        };
        assert_eq!(decode_wire(&encode_wire(&failure)).unwrap(), failure);
    }
}
