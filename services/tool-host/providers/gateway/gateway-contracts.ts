






import type { DeliveryEffect } from "../../../local-node/modules/agent-runtime/contracts.js";

export const GATEWAY_TOOL_EXECUTE_PATH = "/v1/tool-execute";
export const GATEWAY_STREAM_CONTENT_TYPE = "application/x-ndjson";


export interface GatewayToolExecuteRequest {
  sessionId: string;
  toolName: string;
  input: unknown;
  
  runId?: string;
  
  callId?: string;
}

export interface GatewayProgressEvent {
  type: "progress";
  progress: {
    message?: string;
    data?: unknown;
  };
}






export interface GatewayHeartbeatEvent {
  type: "heartbeat";
}

export interface GatewayResultEvent {
  type: "result";
  result: unknown;
  deliveryEffect?: DeliveryEffect;
  
  isError?: boolean;
}

export interface GatewayErrorEvent {
  type: "error";
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}




export type GatewayStreamEvent =
  | GatewayProgressEvent
  | GatewayHeartbeatEvent
  | GatewayResultEvent
  | GatewayErrorEvent;

export interface GatewayErrorResponse {
  error?:
    | {
        code?: string;
        message?: string;
      }
    | string;
  code?: string;
  message?: string;
}
