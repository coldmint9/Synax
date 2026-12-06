









import { describe, expect, it } from "vitest";
import { contentText } from "../../agent-runtime/content-parts.js";
import { flowTurnInput } from "../delivery-adapter.js";
import { composeMemberTurn } from "../member-inbox-service.js";

const ASSET = "asset_0123456789abcdef0123456789abcdef";
const image = { type: "image" as const, assetId: ASSET };

describe("flowTurnInput", () => {
  it("群消息带文字与图片：文字是第一个部件，收件箱正文不会丢", () => {
    const turn = composeMemberTurn([
      {
        index: 1,
        origin: "agent",
        kind: "user_message",
        messageId: "m1",
        text: "看这张报错截图",
        at: "2026-11-23T09:59:00.000Z",
      },
    ]);

    const input = flowTurnInput(turn, { origin: "agent", mode: "turn" }, [image]);

    
    expect(input.contentParts?.map((part) => part.type)).toEqual(["text", "image"]);
    expect(input.contentParts?.[1]).toEqual(image);
    
    const sent = contentText(input.contentParts ?? []);
    expect(sent).toContain("以下是本轮收件箱");
    expect(sent).toContain("看这张报错截图");
    expect(sent).toContain("消息 m1");
    expect(sent).toContain("本轮必须用 flow.post 回复");
    
    expect(input.message).toBe(turn);
  });

  it("纯文字不带附件：仍只按 message 投递，不产生部件", () => {
    expect(flowTurnInput("只看文字", { origin: "user", mode: "turn" })).toEqual({
      message: "只看文字",
      messageSource: "user",
    });
  });

  it("没有消息的接续回合不带任何输入", () => {
    expect(flowTurnInput(null, { origin: "user", mode: "continue" }, [image])).toEqual({});
  });
});
