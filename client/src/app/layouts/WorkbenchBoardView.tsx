import { useNavigate } from "react-router-dom";
import { FlowAvatar } from "../../features/flow/ui/flow-bits";
import { useLocale } from "../../shared/hooks/useLocale";
import type { I18nKey } from "../../shared/lib/i18n";
import { useFlowStore } from "../../features/flow/data/flow-store";
import { requestFlowOpen } from "../../features/flow/attach/flow-open-target";
import {
  groupWorkbenchBoardItems,
  WORKBENCH_BOARD_COLUMNS,
  type WorkbenchBoardCard,
  type WorkbenchBoardColumnId,
} from "../../features/agent-workspace/workbenchBoardItems";

const COLUMN_LABEL: Record<WorkbenchBoardColumnId, I18nKey> = {
  working: "workbenchBoardWorking",
  waiting: "workbenchBoardWaiting",
  done: "workbenchBoardDone",
};

interface Props {
  cards: readonly WorkbenchBoardCard[];
}

export function WorkbenchBoardView({ cards }: Props) {
  const { t } = useLocale();
  const navigate = useNavigate();
  const columns = groupWorkbenchBoardItems(cards);

  const openCard = (card: WorkbenchBoardCard) => {
    if (card.channelId) {
      requestFlowOpen({ channelId: card.channelId });
      useFlowStore.getState().setActiveChannel(card.channelId);
      if (card.threadId) {
        useFlowStore.getState().setDrawer({
          open: true,
          threadId: card.threadId,
          tab: "threads",
        });
      }
    }
    navigate(card.href);
  };

  return (
    <div className="workbench-board" data-testid="workbench-board">
      {WORKBENCH_BOARD_COLUMNS.map((column) => {
        const items = columns[column];
        return (
          <section
            key={column}
            className="workbench-board__col"
            data-column={column}
            aria-label={t(COLUMN_LABEL[column])}
          >
            <h2>
              {t(COLUMN_LABEL[column])}
              <span>{items.length}</span>
            </h2>
            {items.length === 0 ? (
              <p className="workbench-board__empty">{t("workbenchBoardEmpty")}</p>
            ) : (
              items.map((card) => (
                <button
                  key={card.id}
                  type="button"
                  className="workbench-board__card"
                  data-kind={card.kind}
                  onClick={() => openCard(card)}
                >
                  {card.kind !== "session" && card.ownerAgentId ? (
                    <FlowAvatar
                      member={{
                        agentId: card.ownerAgentId,
                        name: card.ownerName ?? card.title,
                        hue: card.ownerHue ?? 250,
                      }}
                      seed={card.ownerAgentId}
                      size="xs"
                    />
                  ) : null}
                  <span className="workbench-board__card-copy">
                    <b>{card.title}</b>
                    {card.note ? <span>{card.note}</span> : null}
                  </span>
                </button>
              ))
            )}
          </section>
        );
      })}
    </div>
  );
}
