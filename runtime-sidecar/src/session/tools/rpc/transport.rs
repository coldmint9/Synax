







use std::io;
use std::pin::Pin;
use std::task::Context;
use std::task::Poll;

use tokio::io::AsyncRead;
use tokio::io::AsyncWrite;
use tokio::io::ReadBuf;

use super::config::RpcToolHostConfig;
use crate::session::tools::ToolError;


pub(crate) trait TransportStream: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T> TransportStream for T where T: AsyncRead + AsyncWrite + Send + Unpin {}



pub(crate) struct Connection(Box<dyn TransportStream>);

impl Connection {
    fn new(stream: impl TransportStream + 'static) -> Self {
        Self(Box::new(stream))
    }
}

impl AsyncRead for Connection {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buffer: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut *self.0).poll_read(cx, buffer)
    }
}

impl AsyncWrite for Connection {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buffer: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut *self.0).poll_write(cx, buffer)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut *self.0).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut *self.0).poll_shutdown(cx)
    }
}







pub(crate) async fn connect(config: &RpcToolHostConfig) -> Result<Connection, ToolError> {
    #[cfg(unix)]
    {
        let path = config.socket_path();
        let attempt = tokio::net::UnixStream::connect(path);
        let stream = match tokio::time::timeout(config.connect_timeout(), attempt).await {
            Ok(Ok(stream)) => stream,
            Ok(Err(error)) => {
                return Err(ToolError::new(
                    "TOOL_HOST_UNAVAILABLE",
                    format!(
                        "tool host socket {} is unavailable: {error}",
                        path.display()
                    ),
                ));
            }
            Err(_) => {
                return Err(ToolError::new(
                    "TOOL_HOST_UNAVAILABLE",
                    format!(
                        "tool host socket {} did not accept a connection within {:?}",
                        path.display(),
                        config.connect_timeout()
                    ),
                ));
            }
        };
        Ok(Connection::new(stream))
    }
    #[cfg(windows)]
    {
        let raw = config.socket_path();
        let pipe = if raw.as_os_str().to_string_lossy().starts_with(r"\\") {
            raw.to_path_buf()
        } else {
            std::path::PathBuf::from(format!(r"\\.\pipe\{}", raw.display()))
        };
        let deadline = tokio::time::Instant::now() + config.connect_timeout();
        let mut last_error: Option<io::Error> = None;
        loop {
            match tokio::net::windows::named_pipe::ClientOptions::new().open(&pipe) {
                Ok(stream) => return Ok(Connection::new(stream)),
                Err(error) => {
                    
                    let retryable = matches!(
                        error.kind(),
                        io::ErrorKind::NotFound
                            | io::ErrorKind::WouldBlock
                            | io::ErrorKind::PermissionDenied
                            | io::ErrorKind::TimedOut
                    );
                    last_error = Some(error);
                    if !retryable || tokio::time::Instant::now() >= deadline {
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                }
            }
        }
        Err(ToolError::new(
            "TOOL_HOST_UNAVAILABLE",
            format!(
                "tool host pipe {} is unavailable: {}",
                pipe.display(),
                last_error
                    .map(|error| error.to_string())
                    .unwrap_or_else(|| "connect failed".to_owned())
            ),
        ))
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = config;
        Err(ToolError::new(
            "TOOL_HOST_UNAVAILABLE",
            "the tool host transport is not implemented on this platform",
        ))
    }
}
