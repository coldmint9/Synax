






use std::future::Future;
use std::path::Path;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;

use serde_json::Value;
use serde_json::json;
use tokio::io::AsyncBufReadExt;
use tokio::io::AsyncReadExt;
use tokio::io::AsyncWriteExt;
use tokio::io::BufReader;
use tokio::net::UnixListener;
use tokio::net::UnixStream;
use tokio::task::JoinHandle;


#[derive(Debug, Clone)]
pub struct RecordedRequest {
    pub method: String,
    pub target: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl RecordedRequest {
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body).expect("request body is JSON")
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }

    
    pub fn path(&self) -> &str {
        self.target
            .split_once('?')
            .map(|(path, _)| path)
            .unwrap_or(&self.target)
    }
}

type ResponseFuture = Pin<Box<dyn Future<Output = ()> + Send>>;

pub type Handler = Arc<dyn Fn(RecordedRequest, UnixStream) -> ResponseFuture + Send + Sync>;


pub fn handler<F, Fut>(handler: F) -> Handler
where
    F: Fn(RecordedRequest, UnixStream) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = ()> + Send + 'static,
{
    Arc::new(move |request, stream| Box::pin(handler(request, stream)))
}

pub struct TestHost {
    _dir: tempfile::TempDir,
    pub socket_path: PathBuf,
    requests: Arc<Mutex<Vec<RecordedRequest>>>,
    task: JoinHandle<()>,
}

impl TestHost {
    pub async fn start(handler: Handler) -> Self {
        let dir = short_tempdir();
        let socket_path = dir.path().join("host.sock");
        assert!(
            socket_path.to_string_lossy().len() <= 100,
            "test socket path does not fit in sun_path: {}",
            socket_path.display()
        );
        let listener = UnixListener::bind(&socket_path).expect("bind the test UDS");
        let requests = Arc::new(Mutex::new(Vec::new()));
        let recorded = requests.clone();
        let task = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let handler = handler.clone();
                let recorded = recorded.clone();
                tokio::spawn(async move {
                    let mut stream = stream;
                    match read_request(&mut stream).await {
                        Ok(request) => {
                            recorded.lock().unwrap().push(request.clone());
                            handler(request, stream).await;
                        }
                        Err(error) => {
                            eprintln!("test host could not read a request: {error}");
                        }
                    }
                });
            }
        });
        Self {
            _dir: dir,
            socket_path,
            requests,
            task,
        }
    }

    pub fn request_count(&self) -> usize {
        self.requests.lock().unwrap().len()
    }

    pub fn requests(&self) -> Vec<RecordedRequest> {
        self.requests.lock().unwrap().clone()
    }

    pub fn execute_requests(&self) -> Vec<RecordedRequest> {
        self.requests()
            .into_iter()
            .filter(|request| request.path() == "/v1/execute")
            .collect()
    }

    
    pub async fn wait_for_requests<F>(&self, predicate: F) -> Vec<RecordedRequest>
    where
        F: Fn(&[RecordedRequest]) -> bool,
    {
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                {
                    let requests = self.requests.lock().unwrap();
                    if predicate(&requests) {
                        return requests.clone();
                    }
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the expected tool host request did not arrive")
    }
}

impl Drop for TestHost {
    fn drop(&mut self) {
        self.task.abort();
    }
}


pub fn short_tempdir() -> tempfile::TempDir {
    match tempfile::Builder::new()
        .prefix("synax-rpc-")
        .tempdir_in(Path::new("/tmp"))
    {
        Ok(dir) => dir,
        Err(_) => tempfile::tempdir().expect("tempdir"),
    }
}

async fn read_request(stream: &mut UnixStream) -> std::io::Result<RecordedRequest> {
    let mut reader = BufReader::new(stream);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line).await? == 0 {
        return Err(closed());
    }
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default().to_string();
    let target = parts.next().unwrap_or_default().to_string();

    let mut headers = Vec::new();
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).await? == 0 {
            return Err(closed());
        }
        if line == "\r\n" || line == "\n" {
            break;
        }
        let Some((name, value)) = line.split_once(':') else {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "malformed request header",
            ));
        };
        headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
    }

    let content_length = headers
        .iter()
        .find(|(name, _)| name == "content-length")
        .and_then(|(_, value)| value.parse::<usize>().ok())
        .unwrap_or(0);
    let mut body = vec![0u8; content_length];
    if content_length > 0 {
        reader.read_exact(&mut body).await?;
    }
    Ok(RecordedRequest {
        method,
        target,
        headers,
        body,
    })
}

fn closed() -> std::io::Error {
    std::io::Error::new(
        std::io::ErrorKind::UnexpectedEof,
        "client closed the connection",
    )
}

pub async fn respond_json(stream: &mut UnixStream, status: u16, body: &Value) {
    let payload = serde_json::to_vec(body).expect("JSON response");
    let head = format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        reason(status),
        payload.len()
    );
    let _ = stream.write_all(head.as_bytes()).await;
    let _ = stream.write_all(&payload).await;
    let _ = stream.flush().await;
    let _ = stream.shutdown().await;
}

pub async fn begin_ndjson(stream: &mut UnixStream) {
    let _ = stream
        .write_all(
            b"HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson; charset=utf-8\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n",
        )
        .await;
    let _ = stream.flush().await;
}

pub async fn write_chunk(stream: &mut UnixStream, bytes: &[u8]) {
    let _ = stream
        .write_all(format!("{:x}\r\n", bytes.len()).as_bytes())
        .await;
    let _ = stream.write_all(bytes).await;
    let _ = stream.write_all(b"\r\n").await;
    let _ = stream.flush().await;
}

pub async fn write_event(stream: &mut UnixStream, event: &Value) {
    let mut line = serde_json::to_vec(event).expect("NDJSON event");
    line.push(b'\n');
    write_chunk(stream, &line).await;
}

pub async fn end_chunks(stream: &mut UnixStream) {
    let _ = stream.write_all(b"0\r\n\r\n").await;
    let _ = stream.flush().await;
    let _ = stream.shutdown().await;
}

pub fn progress_event(request_id: &str, message: &str) -> Value {
    json!({
        "type": "progress",
        "requestId": request_id,
        "progress": { "message": message }
    })
}

pub fn result_event(request_id: &str, result: Value, is_error: bool) -> Value {
    json!({
        "type": "result",
        "ok": true,
        "requestId": request_id,
        "result": result,
        "isError": is_error,
        "durationMs": 3
    })
}

pub fn error_event(request_id: &str, code: &str, message: &str) -> Value {
    json!({
        "type": "error",
        "ok": false,
        "requestId": request_id,
        "error": { "code": code, "message": message },
        "durationMs": 3
    })
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        413 => "Payload Too Large",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        503 => "Service Unavailable",
        _ => "Status",
    }
}
