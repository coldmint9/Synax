package com.synax.demo;

import java.io.IOException;
import java.util.UUID;
import java.util.concurrent.*;

final class Approval {
    final String id = UUID.randomUUID().toString();
    final String description;
    private final transient CompletableFuture<Boolean> decision = new CompletableFuture<>();

    Approval(String description) { this.description = description; }

    static boolean ask(ChatStore.Chat chat, String description) throws IOException {
        Approval approval = new Approval(description);
        chat.approval = approval;
        try {
            return approval.decision.get(5, TimeUnit.MINUTES);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("审批已中断", e);
        } catch (ExecutionException | TimeoutException e) {
            throw new IOException("审批已结束，请重新发送消息", e);
        } finally {
            chat.approval = null;
        }
    }

    boolean decide(boolean allow) { return decision.complete(allow); }
}
