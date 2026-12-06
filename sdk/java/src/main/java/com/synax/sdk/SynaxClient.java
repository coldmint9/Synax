package com.synax.sdk;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.Closeable;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.TimeUnit;


public final class SynaxClient implements Closeable {
    private final Process process;
    private final BufferedReader reader;
    private final BufferedWriter writer;
    private long nextId;

    public static final class RpcException extends IOException {
        public final int code;

        private RpcException(JsonObject error) {
            super(error.get("message").getAsString());
            code = error.get("code").getAsInt();
        }
    }

    public static final class Reply {
        public final String text;
        public final String stopReason;

        private Reply(String text, String stopReason) {
            this.text = text;
            this.stopReason = stopReason;
        }
    }

    public static SynaxClient start() throws IOException {
        return start(Arrays.asList("synax", "acp"));
    }

    
    public static SynaxClient start(List<String> command) throws IOException {
        Process process = new ProcessBuilder(command).redirectError(ProcessBuilder.Redirect.INHERIT).start();
        SynaxClient client = new SynaxClient(process);
        try {
            JsonObject params = new JsonObject();
            params.addProperty("protocolVersion", 1);
            params.add("clientCapabilities", new JsonObject());
            JsonObject result = client.call("initialize", params, null);
            if (result.get("protocolVersion").getAsInt() != 1) throw new IOException("Unsupported ACP version");
            return client;
        } catch (IOException | RuntimeException error) {
            client.close();
            throw error;
        }
    }

    private SynaxClient(Process process) {
        this.process = process;
        reader = new BufferedReader(new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8));
        writer = new BufferedWriter(new OutputStreamWriter(process.getOutputStream(), StandardCharsets.UTF_8));
    }

    public String newSession(Path cwd) throws IOException {
        JsonObject params = new JsonObject();
        params.addProperty("cwd", cwd.toAbsolutePath().normalize().toString());
        params.add("mcpServers", new JsonArray());
        return call("session/new", params, null).get("sessionId").getAsString();
    }

    public interface PermissionHandler {
        boolean allowOnce(String description) throws IOException;
    }

    public Reply prompt(String sessionId, String message) throws IOException {
        return prompt(sessionId, message, null);
    }

    public Reply prompt(String sessionId, String message, PermissionHandler handler) throws IOException {
        JsonObject params = sessionParams(sessionId);
        JsonObject block = new JsonObject();
        block.addProperty("type", "text");
        block.addProperty("text", message);
        JsonArray blocks = new JsonArray();
        blocks.add(block);
        params.add("prompt", blocks);
        StringBuilder text = new StringBuilder();
        JsonObject result = call("session/prompt", params, text, handler);
        return new Reply(text.toString(), result.get("stopReason").getAsString());
    }

    public void cancel(String sessionId) throws IOException {
        send(request("session/cancel", sessionParams(sessionId)));
    }

    private static JsonObject sessionParams(String sessionId) {
        JsonObject params = new JsonObject();
        params.addProperty("sessionId", sessionId);
        return params;
    }

    private static JsonObject request(String method, JsonObject params) {
        JsonObject frame = new JsonObject();
        frame.addProperty("jsonrpc", "2.0");
        frame.addProperty("method", method);
        frame.add("params", params);
        return frame;
    }

    private void send(JsonObject frame) throws IOException {
        synchronized (writer) {
            writer.write(frame.toString());
            writer.newLine();
            writer.flush();
        }
    }

    private synchronized JsonObject call(String method, JsonObject params, StringBuilder text) throws IOException {
        return call(method, params, text, null);
    }

    private synchronized JsonObject call(String method, JsonObject params, StringBuilder text, PermissionHandler handler) throws IOException {
        long id = ++nextId;
        JsonObject frame = request(method, params);
        frame.addProperty("id", id);
        send(frame);
        String line;
        while ((line = reader.readLine()) != null) {
            try {
                JsonObject response = JsonParser.parseString(line).getAsJsonObject();
                if (!"2.0".equals(response.get("jsonrpc").getAsString())) throw new IOException("Invalid JSON-RPC version");
                if (response.has("id") && response.has("method")) {
                    JsonObject answer = new JsonObject();
                    answer.addProperty("jsonrpc", "2.0");
                    answer.add("id", response.get("id"));
                    if ("session/request_permission".equals(response.get("method").getAsString())) {
                        JsonObject request = response.getAsJsonObject("params");
                        JsonObject outcome = new JsonObject();
                        outcome.addProperty("outcome", "cancelled");
                        if (handler != null && request.get("sessionId").equals(params.get("sessionId"))) {
                            boolean allow = handler.allowOnce(request.getAsJsonObject("toolCall").get("title").getAsString());
                            String kind = allow ? "allow_once" : "reject_once";
                            for (com.google.gson.JsonElement item : request.getAsJsonArray("options")) {
                                JsonObject option = item.getAsJsonObject();
                                if (kind.equals(option.get("kind").getAsString())) {
                                    outcome.addProperty("outcome", "selected");
                                    outcome.add("optionId", option.get("optionId"));
                                    break;
                                }
                            }
                        }
                        JsonObject result = new JsonObject();
                        result.add("outcome", outcome);
                        answer.add("result", result);
                    } else {
                        JsonObject error = new JsonObject();
                        error.addProperty("code", -32601);
                        error.addProperty("message", "Method not found");
                        answer.add("error", error);
                    }
                    send(answer);
                    continue;
                }
                if (response.has("id")) {
                    if (response.get("id").getAsLong() != id) throw new IOException("Unexpected ACP response ID");
                    if (response.has("error")) throw new RpcException(response.getAsJsonObject("error"));
                    return response.getAsJsonObject("result");
                }
                if (text != null && "session/update".equals(response.get("method").getAsString())) {
                    JsonObject updateParams = response.getAsJsonObject("params");
                    JsonObject update = updateParams.getAsJsonObject("update");
                    if (params.get("sessionId").equals(updateParams.get("sessionId"))
                            && "agent_message_chunk".equals(update.get("sessionUpdate").getAsString())) {
                        JsonObject content = update.getAsJsonObject("content");
                        if ("text".equals(content.get("type").getAsString())) text.append(content.get("text").getAsString());
                    }
                }
            } catch (RuntimeException error) {
                throw new IOException("Malformed ACP response", error);
            }
        }
        throw new EOFException("Synax ACP process closed its output");
    }

    @Override
    public void close() throws IOException {
        try {
            writer.close();
            if (!process.waitFor(5, TimeUnit.SECONDS)) process.destroyForcibly();
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            process.destroyForcibly();
        } finally {
            if (process.isAlive()) process.destroyForcibly();
            reader.close();
        }
    }
}
