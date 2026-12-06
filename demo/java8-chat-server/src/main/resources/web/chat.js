"use strict";
const byId = (id) => document.getElementById(id);
const list = byId("list"),
  thread = byId("thread"),
  input = byId("input");
const chats = new Map(),
  drafts = new Map(),
  sending = new Map(),
  errors = new Map();
let active = null,
  creating = false;

async function api(path, body) {
  const options =
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        };
  const response = await fetch("/api/chats" + path, options);
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "请求失败");
  return data;
}

function bubble(role, text) {
  const article = document.createElement("article");
  article.className = role;
  const label = document.createElement("small");
  label.textContent = role === "user" ? "你" : "Synax";
  const p = document.createElement("p");
  p.textContent = text;
  article.append(label, p);
  thread.append(article);
}

function render() {
  const chat = chats.get(active);
  list.replaceChildren();
  for (const item of [...chats.values()].sort(
    (a, b) => b.updated - a.updated,
  )) {
    const button = document.createElement("button");
    button.textContent = item.title;
    button.title = item.title;
    button.disabled = creating;
    button.setAttribute("aria-current", String(item.id === active));
    button.onclick = () => select(item.id);
    list.append(button);
  }
  byId("title").textContent = chat?.title || "新对话";
  thread.replaceChildren();
  for (const turn of chat?.turns || []) {
    bubble("user", turn.user);
    bubble("assistant", turn.assistant);
  }
  if (sending.has(active)) bubble("user", sending.get(active));
  if (chat?.approval) {
    const card = document.createElement("article");
    const heading = document.createElement("strong");
    heading.textContent = "需要批准工具调用";
    const details = document.createElement("p");
    details.textContent = chat.approval.description;
    const actions = document.createElement("div");
    actions.className = "approval-actions";
    const approvalId = chat.approval.id;
    for (const [choice, label] of [
      ["reject", "拒绝"],
      ["once", "仅允许这次"],
    ]) {
      const button = document.createElement("button");
      button.textContent = label;
      button.onclick = async () => {
        for (const element of actions.children) element.disabled = true;
        try {
          await api(
            "/" + chat.id + "/permissions/" + approvalId + "/" + choice,
            {},
          );
          chat.approval = null;
        } catch (e) {
          errors.set(chat.id, e.message);
        }
        render();
      };
      actions.append(button);
    }
    card.append(heading, details, actions);
    thread.append(card);
  }
  if (!thread.childElementCount) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = chat && !chat.turns ? "正在读取对话…" : "开始新的对话";
    thread.append(empty);
  }
  const busy = sending.has(active) || chat?.busy;
  byId("status").textContent =
    errors.get(active) || (busy ? "Synax正在回复…" : "");
  byId("send").disabled = creating || !!busy || (!!chat && !chat.turns);
  byId("create").disabled = creating;
  input.disabled = creating;
  input.value = drafts.get(active) || "";
  thread.scrollTop = thread.scrollHeight;
}

async function select(id) {
  active = id;
  localStorage.setItem("synax-demo-chat", id);
  render();
  try {
    
    if (sending.has(id)) return;
    const chat = await api("/" + id);
    if (sending.has(id)) return;
    chats.set(id, chat);
    if (active === id) {
      render();
      if (chat.busy)
        setTimeout(() => {
          if (active === id) select(id);
        }, 900);
    }
  } catch (e) {
    errors.set(id, e.message);
    render();
  }
}

async function create() {
  creating = true;
  render();
  try {
    const chat = await api("", {});
    chats.set(chat.id, chat);
    active = chat.id;
    localStorage.setItem("synax-demo-chat", active);
    return active;
  } finally {
    creating = false;
    render();
  }
}

byId("create").onclick = async () => {
  try {
    await create();
    input.focus();
  } catch (e) {
    errors.set(active, e.message);
    render();
  }
};
input.oninput = () => drafts.set(active, input.value);
input.onkeydown = (event) => {
  if (
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.isComposing &&
    event.keyCode !== 229
  ) {
    event.preventDefault();
    if (!byId("send").disabled) input.form.requestSubmit();
  }
};
input.form.onsubmit = async (event) => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text || byId("send").disabled) return;
  let id = active;
  try {
    if (!id) id = await create();
    drafts.delete(id);
    sending.set(id, text);
    errors.delete(id);
    render();
    let watching = true;
    async function watchApproval() {
      if (!watching) return;
      try {
        const snapshot = await api("/" + id);
        if (watching && snapshot.approval?.id !== chats.get(id)?.approval?.id) {
          chats.set(id, snapshot);
          if (active === id) render();
        }
      } catch (e) {
        
      }
      if (watching) setTimeout(watchApproval, 750);
    }
    setTimeout(watchApproval, 400);
    try {
      chats.set(id, await api("/" + id + "/messages", { text }));
    } finally {
      watching = false;
    }
  } catch (e) {
    errors.set(id, e.message);
    if (!drafts.get(id)) drafts.set(id, text);
  } finally {
    if (chats.has(id)) {
      chats.get(id).busy = false;
      chats.get(id).approval = null;
    }
    sending.delete(id);
    render();
  }
};

async function start() {
  byId("send").disabled = true;
  for (const chat of await api("")) chats.set(chat.id, chat);
  const previous = localStorage.getItem("synax-demo-chat");
  if (chats.size)
    await select(chats.has(previous) ? previous : chats.keys().next().value);
  else render();
}
start().catch((e) => {
  errors.set(active, e.message);
  render();
});
