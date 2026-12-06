import { terminalUseApi } from "../../adapters/transport/terminalUse";
import { useTerminalStore } from "../terminal/terminalStore";
import { sealSecret, type SealableSecretForm } from "./sealSecret";








export const terminalUseActions = {
  
  takeover: (projectId: string, sessionId: string) =>
    terminalUseApi.lease(projectId, sessionId, "take"),
  
  handback: (projectId: string, sessionId: string) =>
    terminalUseApi.lease(projectId, sessionId, "release"),
  




  replySecret: async (
    projectId: string,
    sessionId: string,
    form: SealableSecretForm,
    value: string,
  ) => {
    const sealed = await sealSecret(form, value);
    return terminalUseApi.answerSecret(projectId, sessionId, { formId: form.formId, ...sealed });
  },
  
  openDrawer: (projectId: string, terminalId: string): void => {
    void useTerminalStore.getState().openTerminal(projectId, terminalId);
  },
};
