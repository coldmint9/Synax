package com.synax.demo;

import com.google.gson.Gson;
import com.synax.sdk.SynaxClient;
import java.io.IOException;
import java.util.*;

final class ChatEngine implements AutoCloseable {
    private final ChatStore store;
    private final List<String> command;
    private final Map<String, String> sessions = new HashMap<>();
    private SynaxClient client;

    ChatEngine(ChatStore store, String cli) {
        this.store = store;
        command = new ArrayList<>(Arrays.asList("node", cli, "acp"));
        String tokenFile = System.getenv("SYNAX_RUNTIME_TOKEN_FILE");
        if (tokenFile != null && !tokenFile.isEmpty()) {
            command.add("--token-file");
            command.add(tokenFile);
        }
    }

    synchronized void reply(ChatStore.Chat chat, String message) throws IOException {
        if (client == null) client = SynaxClient.start(command);
        try {
            String session = sessions.get(chat.id);
            String prompt = message;
            if (session == null) {
                session = client.newSession(store.workspace(chat));
                sessions.put(chat.id, session);
                if (!chat.turns.isEmpty()) {
                    prompt = "以下 JSON 是已完成的历史对话。请依据历史回答最后的新消息。\n"
                            + new Gson().toJson(chat.turns) + "\n新消息：\n" + message;
                }
            }
            SynaxClient.Reply answer = client.prompt(session, prompt, description -> Approval.ask(chat, description));
            if ("refusal".equals(answer.stopReason)) {
                store.append(chat, message, "已拒绝本次工具调用。");
                return;
            }
            if (!"end_turn".equals(answer.stopReason)) throw new IOException("本轮已结束：" + answer.stopReason);
            store.append(chat, message, answer.text);
        } catch (SynaxClient.RpcException error) {
            sessions.remove(chat.id);
            throw error;
        } catch (IOException error) {
            close();
            throw error;
        }
    }

    public synchronized void close() throws IOException {
        sessions.clear();
        SynaxClient current = client;
        client = null;
        if (current != null) current.close();
    }
}
