import { Suspense, use, useMemo, useSyncExternalStore } from "react";
import { ArrowLeft, ArrowLeftRight } from "lucide-react";
import { VList } from "virtua";
import { useLocale } from "../../../shared/hooks/useLocale";
import { peerConversationResource } from "../data/flow-peer-conversation";
import { peerRowKey } from "../data/flow-peer-history";
import { FlowAvatar, clockOf } from "./flow-bits";
import { FlowMarkdown } from "./flow-markdown";
import { usePeerFace } from "./PeerReceiptRow";

function WaitForPage({ pending }: { pending: Promise<unknown> }) {
  use(pending);
  return null;
}

export function PeerConversation({ channelId, ownerId, peerId, back }: {
  channelId: string; ownerId: string; peerId: string; back: () => void;
}) {
  const { t } = useLocale();
  const owner = usePeerFace(ownerId);
  const peer = usePeerFace(peerId);
  const resource = useMemo(() => peerConversationResource(channelId, peerId), [channelId, peerId]);
  const { page, pending, failed } = useSyncExternalStore(resource.subscribe, resource.getSnapshot);
  return <section className="flow-pair-page" aria-label={`${owner.name} ↔ ${peer.name}`}>
    <header className="flow-pair-header">
      <button type="button" className="flow-peer-link" autoFocus onClick={back} aria-label={t("flowBack")}><ArrowLeft size={18} /></button>
      <h2><FlowAvatar member={owner} size="sm" /><span title={owner.name}>{owner.name}</span><ArrowLeftRight size={15} /><FlowAvatar member={peer} size="sm" /><span title={peer.name}>{peer.name}</span></h2>
    </header>
    {failed && <div className="flow-loadstate" role="alert">{t("flowLoadFailed")} <button onClick={() => void resource.load(failed === "older")}>{t("flowReload")}</button></div>}
    {!page && pending && <Suspense fallback={<span className="flow-pair-loading" role="status">{t("commonLoading")}</span>}><WaitForPage pending={pending} /></Suspense>}
    {page?.next && <button type="button" className="flow-peer-earlier" disabled={!!pending} onClick={() => void resource.load(true)}>{t("flowPeerEarlier")}</button>}
    {page && (page.rows.length ? <VList className="flow-pair-list" data={page.rows}>
      {(row) => {
        const author = row.from === ownerId ? owner : peer;
        return <article key={peerRowKey(row)} className="flow-item flow-pair-message">
          <div className="flow-msg ag"><FlowAvatar member={author} size="sm" />
            <div className="body"><div className="who"><b>{author.name}</b><time dateTime={row.at}>{new Date(row.at).toLocaleDateString()} {clockOf(row.at)}</time></div>
              <div className="flow-bubble flow-bubble-reply"><FlowMarkdown className="feed-prose flow-md" content={row.text} /></div>
            </div>
          </div>
        </article>;
      }}
    </VList> : <p className="flow-sys">{t("flowNoMessagesYet")}</p>)}
  </section>;
}
