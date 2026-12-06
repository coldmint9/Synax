package com.synax.demo;

import com.google.gson.Gson;
import java.io.IOException;
import java.io.Reader;
import java.nio.channels.FileChannel;
import java.nio.channels.FileLock;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

final class ChatStore implements AutoCloseable {
    static final class Turn {
        final String user;
        final String assistant;
        Turn(String user, String assistant) {
            this.user = user;
            this.assistant = assistant;
        }
    }

    static final class Chat {
        String id = UUID.randomUUID().toString();
        String title = "新对话";
        long updated = System.currentTimeMillis();
        List<Turn> turns = new ArrayList<>();
        transient volatile Approval approval;
        transient final AtomicBoolean busy = new AtomicBoolean();
    }

    private final Path root;
    private final Map<String, Chat> chats = new ConcurrentHashMap<>();
    private final Gson gson = new Gson();
    private final FileChannel channel;
    private final FileLock lock;

    ChatStore(Path root) throws IOException {
        this.root = Files.createDirectories(root);
        channel = FileChannel.open(root.resolve("server.lock"), StandardOpenOption.CREATE, StandardOpenOption.WRITE);
        lock = channel.tryLock();
        if (lock == null) throw new IOException("已有服务正在使用此数据目录");
        try (DirectoryStream<Path> files = Files.newDirectoryStream(root, "*.json")) {
            for (Path file : files) {
                try (Reader reader = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
                    Chat chat = gson.fromJson(reader, Chat.class);
                    if (!file.getFileName().toString().equals(UUID.fromString(chat.id) + ".json") || chat.turns == null)
                        throw new IOException("无效的会话文件 " + file);
                    chats.put(chat.id, chat);
                }
            }
        }
    }

    Collection<Chat> all() { return chats.values(); }
    Chat get(String id) { return chats.get(id); }

    Chat create() throws IOException {
        Chat chat = new Chat();
        save(chat);
        chats.put(chat.id, chat);
        return chat;
    }

    Path workspace(Chat chat) throws IOException {
        return Files.createDirectories(root.resolve("workspaces").resolve(chat.id));
    }

    void append(Chat chat, String user, String answer) throws IOException {
        synchronized (chat) {
            String title = chat.title;
            long updated = chat.updated;
            if (chat.turns.isEmpty()) {
                String line = user.replaceAll("\\s+", " ");
                chat.title = line.substring(0, line.offsetByCodePoints(0, Math.min(30, line.codePointCount(0, line.length()))));
            }
            chat.updated = System.currentTimeMillis();
            chat.turns.add(new Turn(user, answer));
            try {
                save(chat);
            } catch (IOException e) {
                chat.turns.remove(chat.turns.size() - 1);
                chat.title = title;
                chat.updated = updated;
                throw e;
            }
        }
    }

    private void save(Chat chat) throws IOException {
        Path tmp = Files.createTempFile(root, chat.id, ".tmp");
        try {
            Files.write(tmp, gson.toJson(chat).getBytes(StandardCharsets.UTF_8));
            Files.move(tmp, root.resolve(chat.id + ".json"), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } finally {
            Files.deleteIfExists(tmp);
        }
    }

    public void close() throws IOException {
        lock.release();
        channel.close();
    }
}
