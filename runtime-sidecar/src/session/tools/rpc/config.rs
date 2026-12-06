





use std::fmt;
use std::path::Path;
use std::path::PathBuf;
use std::time::Duration;

use crate::session::tools::ToolError;





pub const DEFAULT_MAX_RESPONSE_BYTES: usize = 16 * 1024 * 1024;


pub const DEFAULT_MAX_HEADER_BYTES: usize = 64 * 1024;


pub const DEFAULT_COMPLETED_CALLS: usize = 1024;


pub const DEFAULT_COMPLETED_BYTES: usize = 8 * 1024 * 1024;






fn is_endpoint_path(path: &Path) -> bool {
    if path.is_absolute() {
        return true;
    }
    #[cfg(windows)]
    {
        let text = path.as_os_str().to_string_lossy();
        if text.starts_with(r"\\.\pipe\") || text.starts_with(r"\\?\pipe\") {
            return true;
        }
    }
    false
}


#[derive(Clone)]
pub struct RpcToolHostConfig {
    socket_path: PathBuf,
    token: String,
    connect_timeout: Duration,
    request_timeout: Duration,
    default_deadline: Duration,
    cancel_timeout: Duration,
    max_response_bytes: usize,
    max_header_bytes: usize,
    completed_calls: usize,
    completed_bytes: usize,
}

impl fmt::Debug for RpcToolHostConfig {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("RpcToolHostConfig")
            .field("socket_path", &self.socket_path)
            .field("token", &"<redacted>")
            .field("connect_timeout", &self.connect_timeout)
            .field("request_timeout", &self.request_timeout)
            .field("default_deadline", &self.default_deadline)
            .field("cancel_timeout", &self.cancel_timeout)
            .field("max_response_bytes", &self.max_response_bytes)
            .field("max_header_bytes", &self.max_header_bytes)
            .field("completed_calls", &self.completed_calls)
            .field("completed_bytes", &self.completed_bytes)
            .finish()
    }
}

impl RpcToolHostConfig {
    
    pub fn new(socket_path: impl Into<PathBuf>, token: impl Into<String>) -> Self {
        Self {
            socket_path: socket_path.into(),
            token: token.into(),
            
            connect_timeout: Duration::from_secs(5),
            
            request_timeout: Duration::from_secs(10),
            
            default_deadline: Duration::from_secs(10 * 60),
            cancel_timeout: Duration::from_secs(2),
            max_response_bytes: DEFAULT_MAX_RESPONSE_BYTES,
            max_header_bytes: DEFAULT_MAX_HEADER_BYTES,
            completed_calls: DEFAULT_COMPLETED_CALLS,
            completed_bytes: DEFAULT_COMPLETED_BYTES,
        }
    }

    pub fn with_connect_timeout(mut self, timeout: Duration) -> Self {
        self.connect_timeout = timeout;
        self
    }

    pub fn with_request_timeout(mut self, timeout: Duration) -> Self {
        self.request_timeout = timeout;
        self
    }

    
    pub fn with_default_deadline(mut self, deadline: Duration) -> Self {
        self.default_deadline = deadline;
        self
    }

    pub fn with_cancel_timeout(mut self, timeout: Duration) -> Self {
        self.cancel_timeout = timeout;
        self
    }

    
    
    pub fn with_max_response_bytes(mut self, bytes: usize) -> Self {
        self.max_response_bytes = bytes;
        self
    }

    pub fn with_max_header_bytes(mut self, bytes: usize) -> Self {
        self.max_header_bytes = bytes;
        self
    }

    
    
    pub fn with_completed_calls(mut self, calls: usize) -> Self {
        self.completed_calls = calls;
        self
    }

    
    pub fn with_completed_bytes(mut self, bytes: usize) -> Self {
        self.completed_bytes = bytes;
        self
    }

    pub fn socket_path(&self) -> &Path {
        &self.socket_path
    }

    pub(crate) fn token(&self) -> &str {
        &self.token
    }

    pub(crate) fn connect_timeout(&self) -> Duration {
        self.connect_timeout
    }

    pub(crate) fn request_timeout(&self) -> Duration {
        self.request_timeout
    }

    pub(crate) fn default_deadline(&self) -> Duration {
        self.default_deadline
    }

    pub(crate) fn cancel_timeout(&self) -> Duration {
        self.cancel_timeout
    }

    pub(crate) fn max_response_bytes(&self) -> usize {
        self.max_response_bytes
    }

    pub(crate) fn max_header_bytes(&self) -> usize {
        self.max_header_bytes
    }

    pub(crate) fn completed_calls(&self) -> usize {
        self.completed_calls
    }

    pub(crate) fn completed_bytes(&self) -> usize {
        self.completed_bytes
    }

    
    
    pub(crate) fn validate(&self) -> Result<(), ToolError> {
        let unavailable = |message: String| ToolError::new("TOOL_HOST_UNAVAILABLE", message);
        if self.token.trim().is_empty() {
            return Err(unavailable(
                "tool host config: the bearer token must not be empty".into(),
            ));
        }
        if self.token.contains('\r') || self.token.contains('\n') {
            return Err(unavailable(
                "tool host config: the bearer token must not contain a line break".into(),
            ));
        }
        if !is_endpoint_path(&self.socket_path) {
            return Err(unavailable(format!(
                "tool host config: socket path {} must be absolute",
                self.socket_path.display()
            )));
        }
        if self
            .socket_path
            .as_os_str()
            .to_string_lossy()
            .contains('\0')
        {
            return Err(unavailable(
                "tool host config: socket path must not contain NUL".into(),
            ));
        }
        for (name, timeout) in [
            ("connect_timeout", self.connect_timeout),
            ("request_timeout", self.request_timeout),
            ("default_deadline", self.default_deadline),
            ("cancel_timeout", self.cancel_timeout),
        ] {
            if timeout.is_zero() {
                return Err(unavailable(format!(
                    "tool host config: {name} must be greater than zero"
                )));
            }
        }
        if self.max_response_bytes == 0 {
            return Err(unavailable(
                "tool host config: max_response_bytes must be greater than zero".into(),
            ));
        }
        if self.max_header_bytes == 0 {
            return Err(unavailable(
                "tool host config: max_header_bytes must be greater than zero".into(),
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_never_prints_the_token() {
        let config = RpcToolHostConfig::new("/tmp/tool-host.sock", "super-secret-token");
        let debug = format!("{config:?}");
        assert!(!debug.contains("super-secret-token"));
        assert!(debug.contains("<redacted>"));
    }

    #[test]
    fn a_broken_token_or_relative_socket_is_rejected() {
        let error = RpcToolHostConfig::new("/tmp/tool-host.sock", "  ")
            .validate()
            .expect_err("empty token");
        assert_eq!(error.code, "TOOL_HOST_UNAVAILABLE");
        assert!(!error.message.contains("secret"));

        let error = RpcToolHostConfig::new("/tmp/tool-host.sock", "token\nInjected: x")
            .validate()
            .expect_err("header injection");
        assert_eq!(error.code, "TOOL_HOST_UNAVAILABLE");

        let error = RpcToolHostConfig::new("relative.sock", "token")
            .validate()
            .expect_err("relative path");
        assert_eq!(error.code, "TOOL_HOST_UNAVAILABLE");
    }
}
