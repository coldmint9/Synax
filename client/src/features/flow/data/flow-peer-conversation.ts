import { compareFlowPeers, type FlowPeerMessage, type FlowPeerPage } from "../../../../../packages/contracts/flow";
import { flowApi } from "../../../adapters/transport/flow";
import { useFlowStore } from "./flow-store";
import { peerRowKey } from "./flow-peer-history";

type ConversationPage = FlowPeerPage<FlowPeerMessage>;
type PageResult = ConversationPage | null;
type ConversationView = { page?: ConversationPage; pending?: Promise<PageResult>; failed?: "older" | "latest" };

const requests = new Map<string, Promise<PageResult>>();

function readPage(channelId: string, peerId: string, revision: string, cursor?: string) {
  const key = JSON.stringify([channelId, peerId, revision, cursor]);
  const cached = requests.get(key);
  if (cached) return cached;
  const request = flowApi.peerConversation(channelId, peerId, cursor)
    .catch(() => null)
    .finally(() => requests.delete(key));
  requests.set(key, request);
  return request;
}


export function peerConversationResource(channelId: string, peerId: string) {
  let view: ConversationView = {};
  let generation = 0;
  let latestRevision = "";
  let refreshAfterLoad = false;
  const listeners = new Set<() => void>();
  const publish = (next: ConversationView) => {
    view = next;
    for (const listener of listeners) listener();
  };
  const load = async (older = false) => {
    const gen = generation;
    const cursor = older ? view.page?.next : undefined;
    if (view.pending) {
      if (!older) refreshAfterLoad = true;
      return;
    }
    if (older && !cursor) return;
    const pending = readPage(channelId, peerId, latestRevision, cursor);
    publish({ page: view.page, pending });
    const result = await pending;
    if (gen !== generation) return;
    if (!result) {
      publish({ page: view.page, failed: older ? "older" : "latest" });
    } else {
      const prev = view.page;
      const overlap = !older && prev && result.rows.some(row =>
        compareFlowPeers(row, prev.rows[prev.rows.length - 1] ?? row) <= 0);
      if (prev && (older || overlap)) {
        const rows = new Map(prev.rows.map(row => [peerRowKey(row), row]));
        for (const row of result.rows) rows.set(peerRowKey(row), row);
        publish({ page: { rows: [...rows.values()].sort(compareFlowPeers), next: older ? result.next : prev.next } });
      } else {
        publish({ page: result });
      }
    }
    if (refreshAfterLoad) {
      refreshAfterLoad = false;
      void load();
    }
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    let observed = useFlowStore.getState().channels[channelId]?.peerReceipts;
    const revision = () => {
      if (observed) for (let i = observed.length - 1; i >= 0; i--) {
        const row = observed[i];
        if (row.from === peerId || row.to === peerId) return peerRowKey(row);
      }
      return "";
    };
    latestRevision = revision();
    void load();
    const off = useFlowStore.subscribe(s => {
      const rows = s.channels[channelId]?.peerReceipts;
      if (rows === observed) return;
      observed = rows;
      const version = revision();
      if (version && latestRevision !== version) {
        latestRevision = version;
        void load();
      }
    });
    return () => {
      off();
      listeners.delete(listener);
      generation++;
      refreshAfterLoad = false;
      view = { page: view.page };
    };
  };
  return { subscribe, getSnapshot: () => view, load };
}
