











use std::io;

use tokio::io::AsyncBufRead;
use tokio::io::AsyncBufReadExt;
use tokio::io::AsyncReadExt;
use tokio::io::AsyncWriteExt;
use tokio::io::BufReader;

use super::config::RpcToolHostConfig;
use super::transport::Connection;
use super::transport::connect;
use crate::session::tools::ToolError;

const CRLF: &[char] = &['\r', '\n'];
const CHUNK_SIZE_DELIMITERS: &[char] = &[';', ' ', '\t'];
const READ_CHUNK: usize = 8 * 1024;


#[derive(Debug)]
pub(crate) enum TransferError {
    Io(io::Error),
    
    UnexpectedEof,
    
    Malformed(String),
    
    TooLarge,
}


pub(crate) struct HttpClient {
    reader: BufReader<Connection>,
}

impl HttpClient {
    pub(crate) async fn open(config: &RpcToolHostConfig) -> Result<Self, ToolError> {
        let connection = connect(config).await?;
        Ok(Self {
            reader: BufReader::new(connection),
        })
    }

    
    
    
    pub(crate) async fn send(
        &mut self,
        method: &str,
        target: &str,
        token: &str,
        body: Option<&[u8]>,
    ) -> Result<(), ToolError> {
        let mut head = String::with_capacity(320);
        head.push_str(method);
        head.push(' ');
        head.push_str(target);
        head.push_str(" HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ");
        head.push_str(token);
        head.push_str(
            "\r\nConnection: close\r\nAccept: application/x-ndjson, application/json\r\n",
        );
        if let Some(body) = body {
            head.push_str("Content-Type: application/json\r\nContent-Length: ");
            head.push_str(&body.len().to_string());
            head.push_str("\r\n");
        }
        head.push_str("\r\n");

        let stream = self.reader.get_mut();
        let write_failure = |error: io::Error| {
            ToolError::new(
                "TOOL_HOST_UNAVAILABLE",
                format!("tool host connection failed while sending a request: {error}"),
            )
        };
        stream
            .write_all(head.as_bytes())
            .await
            .map_err(write_failure)?;
        if let Some(body) = body {
            stream.write_all(body).await.map_err(write_failure)?;
        }
        stream.flush().await.map_err(write_failure)
    }

    
    
    pub(crate) async fn read_head(
        &mut self,
        max_bytes: usize,
    ) -> Result<ResponseHead, TransferError> {
        let status_line = read_line_capped(&mut self.reader, max_bytes.min(1024)).await?;
        let mut parts = status_line.split_whitespace();
        let version = parts.next().unwrap_or_default();
        if !version.starts_with("HTTP/1.") {
            return Err(TransferError::Malformed(format!(
                "unexpected HTTP version {version:?}"
            )));
        }
        let status = parts
            .next()
            .and_then(|code| code.parse::<u16>().ok())
            .ok_or_else(|| TransferError::Malformed("missing HTTP status".into()))?;

        let mut used = status_line.len();
        let mut headers = Vec::new();
        loop {
            let line = read_line_capped(&mut self.reader, max_bytes.min(READ_CHUNK)).await?;
            used += line.len();
            if used > max_bytes {
                return Err(TransferError::TooLarge);
            }
            let line = line.trim_end_matches(CRLF);
            if line.is_empty() {
                break;
            }
            let Some((name, value)) = line.split_once(':') else {
                return Err(TransferError::Malformed("malformed HTTP header".into()));
            };
            if name.is_empty() || name.bytes().any(|byte| byte == b' ' || byte == b'\t') {
                return Err(TransferError::Malformed(
                    "malformed HTTP header name".into(),
                ));
            }
            headers.push((name.to_ascii_lowercase(), value.trim().to_string()));
        }
        Ok(ResponseHead {
            status,
            headers: Headers(headers),
        })
    }

    
    pub(crate) fn into_body(
        self,
        head: &ResponseHead,
        max_bytes: usize,
    ) -> Result<ResponseBody, TransferError> {
        ResponseBody::new(self.reader, head, max_bytes)
    }
}


#[derive(Debug)]
pub(crate) struct ResponseHead {
    status: u16,
    headers: Headers,
}

impl ResponseHead {
    pub(crate) fn status(&self) -> u16 {
        self.status
    }
}


#[derive(Debug, Default)]
pub(crate) struct Headers(Vec<(String, String)>);

impl Headers {
    fn get(&self, name: &str) -> Option<&str> {
        self.0
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }

    
    
    fn has_token(&self, name: &str, token: &str) -> bool {
        self.0
            .iter()
            .filter(|(key, _)| key == name)
            .any(|(_, value)| {
                value
                    .split(',')
                    .any(|part| part.trim().eq_ignore_ascii_case(token))
            })
    }
}

#[derive(Clone, Copy)]
enum BodyMode {
    Chunked(ChunkPhase),
    Length(u64),
    UntilEof,
}

#[derive(Clone, Copy)]
enum ChunkPhase {
    Size,
    Data(u64),
    DataEnd,
    Trailer,
    Done,
}






pub(crate) struct ResponseBody {
    reader: BufReader<Connection>,
    mode: BodyMode,
    received: usize,
    cap: usize,
}

impl ResponseBody {
    fn new(
        reader: BufReader<Connection>,
        head: &ResponseHead,
        cap: usize,
    ) -> Result<Self, TransferError> {
        let mode = if head.headers.has_token("transfer-encoding", "chunked") {
            BodyMode::Chunked(ChunkPhase::Size)
        } else if let Some(value) = head.headers.get("content-length") {
            let remaining = value.trim().parse::<u64>().map_err(|_| {
                TransferError::Malformed(format!("invalid Content-Length {value:?}"))
            })?;
            BodyMode::Length(remaining)
        } else {
            BodyMode::UntilEof
        };
        Ok(Self {
            reader,
            mode,
            received: 0,
            cap,
        })
    }

    
    
    
    
    
    pub(crate) async fn next_chunk(&mut self, out: &mut Vec<u8>) -> Result<bool, TransferError> {
        loop {
            match self.mode {
                BodyMode::Length(remaining) => {
                    if remaining == 0 {
                        return Ok(false);
                    }
                    let want = remaining.min(READ_CHUNK as u64) as usize;
                    let mut buffer = [0u8; READ_CHUNK];
                    let read = self
                        .reader
                        .read(&mut buffer[..want])
                        .await
                        .map_err(TransferError::Io)?;
                    if read == 0 {
                        return Err(TransferError::UnexpectedEof);
                    }
                    self.mode = BodyMode::Length(remaining - read as u64);
                    self.charge(read)?;
                    out.extend_from_slice(&buffer[..read]);
                    return Ok(true);
                }
                BodyMode::UntilEof => {
                    let mut buffer = [0u8; READ_CHUNK];
                    let read = self
                        .reader
                        .read(&mut buffer)
                        .await
                        .map_err(TransferError::Io)?;
                    if read == 0 {
                        return Ok(false);
                    }
                    self.charge(read)?;
                    out.extend_from_slice(&buffer[..read]);
                    return Ok(true);
                }
                BodyMode::Chunked(phase) => match phase {
                    ChunkPhase::Size => {
                        let line = read_line_capped(&mut self.reader, 1024).await?;
                        let line = line.trim_end_matches(CRLF);
                        let size_text = line
                            .split(CHUNK_SIZE_DELIMITERS)
                            .next()
                            .unwrap_or_default()
                            .trim();
                        let size = u64::from_str_radix(size_text, 16).map_err(|_| {
                            TransferError::Malformed(format!("invalid chunk size {size_text:?}"))
                        })?;
                        self.mode = BodyMode::Chunked(if size == 0 {
                            ChunkPhase::Trailer
                        } else {
                            ChunkPhase::Data(size)
                        });
                    }
                    ChunkPhase::Data(remaining) => {
                        if remaining == 0 {
                            self.mode = BodyMode::Chunked(ChunkPhase::DataEnd);
                            continue;
                        }
                        let want = remaining.min(READ_CHUNK as u64) as usize;
                        let mut buffer = [0u8; READ_CHUNK];
                        let read = self
                            .reader
                            .read(&mut buffer[..want])
                            .await
                            .map_err(TransferError::Io)?;
                        if read == 0 {
                            return Err(TransferError::UnexpectedEof);
                        }
                        self.mode = BodyMode::Chunked(if read as u64 == remaining {
                            ChunkPhase::DataEnd
                        } else {
                            ChunkPhase::Data(remaining - read as u64)
                        });
                        self.charge(read)?;
                        out.extend_from_slice(&buffer[..read]);
                        return Ok(true);
                    }
                    ChunkPhase::DataEnd => {
                        let mut end = [0u8; 2];
                        self.reader.read_exact(&mut end).await.map_err(|error| {
                            if error.kind() == io::ErrorKind::UnexpectedEof {
                                TransferError::UnexpectedEof
                            } else {
                                TransferError::Io(error)
                            }
                        })?;
                        if &end != b"\r\n" {
                            return Err(TransferError::Malformed(
                                "chunk does not end with CRLF".into(),
                            ));
                        }
                        self.mode = BodyMode::Chunked(ChunkPhase::Size);
                    }
                    ChunkPhase::Trailer => {
                        let line = read_line_capped(&mut self.reader, READ_CHUNK).await?;
                        if line.trim_end_matches(CRLF).is_empty() {
                            self.mode = BodyMode::Chunked(ChunkPhase::Done);
                            return Ok(false);
                        }
                    }
                    ChunkPhase::Done => return Ok(false),
                },
            }
        }
    }

    fn charge(&mut self, bytes: usize) -> Result<(), TransferError> {
        self.received += bytes;
        if self.received > self.cap {
            Err(TransferError::TooLarge)
        } else {
            Ok(())
        }
    }
}


pub(crate) async fn read_all(body: &mut ResponseBody) -> Result<Vec<u8>, TransferError> {
    let mut collected = Vec::new();
    while body.next_chunk(&mut collected).await? {}
    Ok(collected)
}



pub(crate) struct NdjsonLines {
    body: ResponseBody,
    buffer: Vec<u8>,
}

impl NdjsonLines {
    pub(crate) fn new(body: ResponseBody) -> Self {
        Self {
            body,
            buffer: Vec::new(),
        }
    }

    pub(crate) async fn next_line(&mut self) -> Result<Option<String>, TransferError> {
        loop {
            if let Some(index) = self.buffer.iter().position(|byte| *byte == b'\n') {
                let line: Vec<u8> = self.buffer.drain(..=index).collect();
                let text = trim_line(&line)?;
                if text.is_empty() {
                    continue;
                }
                return Ok(Some(text));
            }
            let mut chunk = Vec::new();
            if !self.body.next_chunk(&mut chunk).await? {
                if self.buffer.is_empty() {
                    return Ok(None);
                }
                let line = std::mem::take(&mut self.buffer);
                let text = trim_line(&line)?;
                return Ok((!text.is_empty()).then_some(text));
            }
            self.buffer.extend_from_slice(&chunk);
        }
    }
}


async fn read_line_capped<R: AsyncBufRead + Unpin>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<String, TransferError> {
    let mut line = String::new();
    let read = reader
        .read_line(&mut line)
        .await
        .map_err(TransferError::Io)?;
    if read == 0 {
        return Err(TransferError::UnexpectedEof);
    }
    if line.len() > max_bytes {
        return Err(TransferError::Malformed(
            "an HTTP line exceeded its cap".into(),
        ));
    }
    Ok(line)
}

fn trim_line(bytes: &[u8]) -> Result<String, TransferError> {
    let end = bytes
        .iter()
        .rposition(|byte| *byte != b'\n' && *byte != b'\r')
        .map(|index| index + 1)
        .unwrap_or(0);
    String::from_utf8(bytes[..end].to_vec())
        .map_err(|_| TransferError::Malformed("NDJSON line is not UTF-8".into()))
}
