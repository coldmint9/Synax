package com.synax.demo;

import com.google.gson.*;
import com.sun.net.httpserver.*;
import java.io.*;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;

public final class ChatServer {
    private final ChatStore store;
    private final ChatEngine engine;
    private final Gson gson = new Gson();
    private final int port;
    private final Semaphore promptSlot = new Semaphore(1);

    private ChatServer(ChatStore store, ChatEngine engine, int port) {
        this.store = store;
        this.engine = engine;
        this.port = port;
    }

    public static void main(String[] args) throws Exception {
        int port = Integer.parseInt(System.getenv().getOrDefault("CHAT_PORT", "8787"));
        Path data = Paths.get(System.getenv().getOrDefault("CHAT_DATA_DIR", "data")).toAbsolutePath();
        ChatStore store = new ChatStore(data);
        ChatEngine engine = new ChatEngine(store, args[0]);
        HttpServer http = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 16);
        ChatServer app = new ChatServer(store, engine, port);
        ExecutorService workers = Executors.newFixedThreadPool(8);
        http.setExecutor(workers);
        http.createContext("/", app::handle);
        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            http.stop(1);
            workers.shutdownNow();
            try { engine.close(); store.close(); } catch (IOException e) { System.err.println(e.getMessage()); }
        }));
        http.start();
        System.out.println("Synax Chat  http://127.0.0.1:" + port + "  " + data);
    }

    private void handle(HttpExchange x) throws IOException {
        try {
            String host = x.getRequestHeaders().getFirst("Host");
            String origin = x.getRequestHeaders().getFirst("Origin");
            if (!(("127.0.0.1:" + port).equals(host) || ("localhost:" + port).equals(host))
                    || (origin != null && !origin.equals("http://" + host))) {
                error(x, 403, "仅支持本机同源访问"); return;
            }
            String path = x.getRequestURI().getPath();
            String method = x.getRequestMethod();
            if (method.equals("GET") && Arrays.asList("/", "/chat.css", "/chat.js").contains(path)) {
                asset(x, path); return;
            }
            if (path.equals("/api/chats")) {
                if (method.equals("GET")) {
                    List<JsonObject> list = new ArrayList<>();
                    for (ChatStore.Chat chat : store.all()) list.add(view(chat, false));
                    list.sort(Comparator.comparingLong((JsonObject item) -> item.get("updated").getAsLong()).reversed());
                    json(x, 200, gson.toJsonTree(list));
                } else if (method.equals("POST")) {
                    if (!acceptJson(x)) return;
                    json(x, 201, view(store.create(), true));
                } else error(x, 405, "请求方法无效");
                return;
            }
            String[] parts = path.split("/");
            if (parts.length >= 4 && parts[1].equals("api") && parts[2].equals("chats")) {
                ChatStore.Chat chat = store.get(parts[3]);
                if (chat == null) { error(x, 404, "会话不存在"); return; }
                if (parts.length == 4 && method.equals("GET")) { json(x, 200, view(chat, true)); return; }
                if (parts.length == 7 && parts[4].equals("permissions") && method.equals("POST")) {
                    if (!acceptJson(x)) return;
                    Approval approval = chat.approval;
                    if (!Arrays.asList("once", "reject").contains(parts[6])) { error(x, 400, "无效的审批选项"); return; }
                    if (approval == null || !approval.id.equals(parts[5]) || !approval.decide(parts[6].equals("once"))) {
                        error(x, 409, "该审批已结束"); return;
                    }
                    json(x, 200, new JsonObject());
                    return;
                }
                if (parts.length == 5 && parts[4].equals("messages") && method.equals("POST")) {
                    if (acceptJson(x)) message(x, chat);
                    return;
                }
            }
            error(x, 404, "地址不存在");
        } catch (JsonParseException | IllegalArgumentException e) {
            error(x, 400, "请求格式无效");
        } catch (Exception e) {
            error(x, 500, "请求失败：" + e.getMessage());
        } finally { x.close(); }
    }

    private boolean acceptJson(HttpExchange x) throws IOException {
        String type = x.getRequestHeaders().getFirst("Content-Type");
        if (type != null && type.split(";", 2)[0].trim().equalsIgnoreCase("application/json")) return true;
        error(x, 415, "需要 application/json");
        return false;
    }

    private void message(HttpExchange x, ChatStore.Chat chat) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = x.getRequestBody().read(buf)) != -1) {
            if (bytes.size() + n > 65536) { error(x, 413, "消息超过 64 KiB"); return; }
            bytes.write(buf, 0, n);
        }
        JsonElement body = JsonParser.parseString(bytes.toString("UTF-8"));
        JsonElement text = body.isJsonObject() ? body.getAsJsonObject().get("text") : null;
        if (text == null || !text.isJsonPrimitive() || !text.getAsJsonPrimitive().isString() || text.getAsString().trim().isEmpty()) {
            error(x, 400, "请输入消息"); return;
        }
        if (!chat.busy.compareAndSet(false, true)) { error(x, 409, "此会话正在回复"); return; }
        if (!promptSlot.tryAcquire()) {
            chat.busy.set(false);
            error(x, 409, "另一个会话正在执行，请稍后重试");
            return;
        }
        try {
            engine.reply(chat, text.getAsString().trim());
        } finally { chat.busy.set(false); promptSlot.release(); }
        json(x, 200, view(chat, true));
    }

    private JsonObject view(ChatStore.Chat chat, boolean detail) {
        synchronized (chat) {
            JsonObject o = new JsonObject();
            o.addProperty("id", chat.id);
            o.addProperty("title", chat.title);
            o.addProperty("updated", chat.updated);
            o.addProperty("busy", chat.busy.get());
            if (detail) o.add("approval", gson.toJsonTree(chat.approval));
            if (detail) o.add("turns", gson.toJsonTree(chat.turns));
            return o;
        }
    }

    private void asset(HttpExchange x, String path) throws IOException {
        String file = path.equals("/") ? "/index.html" : path;
        try (InputStream in = ChatServer.class.getResourceAsStream("/web" + file)) {
            ByteArrayOutputStream body = new ByteArrayOutputStream();
            byte[] buf = new byte[4096]; int n;
            while ((n = in.read(buf)) != -1) body.write(buf, 0, n);
            String type = path.equals("/") ? "text/html" : path.endsWith(".js") ? "text/javascript" : "text/css";
            write(x, 200, type, body.toByteArray());
        }
    }

    private void error(HttpExchange x, int status, String msg) throws IOException {
        JsonObject o = new JsonObject(); o.addProperty("error", msg); json(x, status, o);
    }
    private void json(HttpExchange x, int status, JsonElement obj) throws IOException {
        write(x, status, "application/json", gson.toJson(obj).getBytes(StandardCharsets.UTF_8));
    }
    private void write(HttpExchange x, int status, String type, byte[] bytes) throws IOException {
        x.getResponseHeaders().set("Content-Type", type + "; charset=utf-8");
        x.getResponseHeaders().set("Cache-Control", "no-store");
        x.sendResponseHeaders(status, bytes.length);
        x.getResponseBody().write(bytes);
    }
}
