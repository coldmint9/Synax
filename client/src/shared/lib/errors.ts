import {
  useNotificationStore,
  type NotificationType,
} from "../state/notificationStore";
import {
  useApiConnectivityStore,
} from "./apiConnectivity";
import {
  AppError,
  createOfflineError,
  isAbortError,
  isOfflineError,
} from "./appError";
import { isRuntimeResourceGone } from "./runtimeResourceRegistry";

export { AppError, createOfflineError, isOfflineError } from "./appError";

type ToastType = NotificationType;

export function errorNotificationId(message: string): string {
  let hash = 2166136261;
  for (let index = 0; index < message.length; index += 1) {
    hash ^= message.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `error-${(hash >>> 0).toString(36)}`;
}

export type ErrorLevel = "system" | "business";

export type BusinessErrorCode =
  | "RATE_LIMITED"
  | "API_KEY_MISSING"
  | "MODEL_UNAVAILABLE"
  | "VALIDATION_FAILED"
  | "SESSION_EXPIRED"
  | "PERMISSION_DENIED"
  | "CONTEXT_LIMIT"
  | "PROVIDER_ERROR"
  | "LLM_PROVIDER_NOT_CONFIGURED";

const ERROR_MESSAGES: Record<string, string> = {
  RATE_LIMITED: "请求过于频繁，请稍后再试",
  API_KEY_MISSING: "LLM 服务未配置 API Key，请前往设置页完成配置",
  MODEL_UNAVAILABLE: "所选模型不可用，请检查配置或更换模型",
  VALIDATION_FAILED: "输入参数有误",
  SESSION_EXPIRED: "会话已过期，请刷新页面",
  PERMISSION_DENIED: "操作被拒绝",
  CONTEXT_LIMIT: "上下文已超出模型限制",
  PROVIDER_ERROR: "LLM 服务调用失败，请检查 API Key 或网络",
  LLM_PROVIDER_NOT_CONFIGURED: "未配置可用的 LLM Provider，请在设置中配置。",
};

const STATUS_TOAST_TYPE: Record<number, ToastType> = {
  429: "warning",
  401: "error",
  403: "error",
  404: "warning",
};

export function classifyError(statusCode?: number, code?: string): ErrorLevel {
  if (statusCode && statusCode >= 500) return "system";
  if (code && code in ERROR_MESSAGES) return "business";
  if (statusCode === 429) return "business";
  if (statusCode === 401 || statusCode === 403) return "business";
  if (statusCode === 400 || statusCode === 422) return "business";
  if (statusCode === 404) return "business";
  if (!statusCode) return "system";
  return "business";
}





const PROGRAMMING_ERROR_NAMES = new Set([
  "TypeError",
  "ReferenceError",
  "RangeError",
  "SyntaxError",
  "EvalError",
]);

function isProgrammingError(err: unknown): boolean {
  return err instanceof Error && PROGRAMMING_ERROR_NAMES.has(err.name);
}

function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError && /fetch|network/i.test(err.message);
}

function toastTypeForError(err: AppError): ToastType {
  if (err.statusCode && err.statusCode in STATUS_TOAST_TYPE) {
    return STATUS_TOAST_TYPE[err.statusCode];
  }
  return "error";
}


const STATUS_FALLBACK: Record<number, string> = {
  404: "目标不存在或已被移除",
  409: "当前状态与操作冲突，请刷新后重试",
  413: "内容过大，请精简后重试",
  422: "输入内容有误，请检查后重试",
  429: "请求过于频繁，请稍后再试",
};


const TECHNICAL_MESSAGE =
  /^(Config API error|HTTP \d{3}|Failed to fetch|NetworkError|Unexpected token|Unexpected end of JSON)/i;

function resolveUserMessage(err: AppError): { message: string; detail?: string } {
  const withDetail = (message: string) => ({
    message,
    detail: err.message === message ? undefined : err.message,
  });
  if (err.code && err.code in ERROR_MESSAGES) {
    return withDetail(ERROR_MESSAGES[err.code]);
  }
  if (err.statusCode && err.statusCode in STATUS_FALLBACK) {
    return withDetail(STATUS_FALLBACK[err.statusCode]);
  }
  if (TECHNICAL_MESSAGE.test(err.message)) {
    return withDetail("操作失败，请稍后重试");
  }
  return { message: err.message };
}

export function handleError(err: unknown): AppError {
  
  if (isAbortError(err)) {
    return new AppError(err.message || "Request aborted", {
      level: "business",
      code: "REQUEST_ABORTED",
    });
  }

  if (err instanceof AppError) {
    if (isOfflineError(err) || isNetworkAppError(err)) {
      routeConnectivityError(err.message);
      return err;
    }
    routeError(err);
    return err;
  }

  if (isNetworkError(err)) {
    useApiConnectivityStore.getState().markFailure();
    const appErr = createOfflineError();
    routeConnectivityError(appErr.message);
    return appErr;
  }

  const raw = err instanceof Error ? err.message : String(err);
  const appErr = new AppError(raw, { level: "business" });
  
  if (isProgrammingError(err)) {
    console.error("[bug]", raw);
    return appErr;
  }
  routeError(appErr);
  return appErr;
}

function isNetworkAppError(err: AppError): boolean {
  return (
    err.level === "system" &&
    (err.statusCode === 0 || err.statusCode === undefined)
  );
}

function routeConnectivityError(message: string): void {
  console.error("[connectivity]", message);
}

const LLM_CONFIG_ERROR_CODES = new Set([
  "LLM_PROVIDER_NOT_CONFIGURED",
  "API_KEY_MISSING",
]);






function isExpectedMissingRuntimeResource(err: AppError): boolean {
  if (err.code !== "NOT_FOUND") return false;
  const match = /^Agent runtime resource not found:\s*(\S+)/i.exec(err.message);
  return Boolean(match && isRuntimeResourceGone(match[1]));
}

const TRANSIENT_RUNTIME_CODES = new Set([
  "PROJECTION_RECOVERING",
  "PROJECTION_MISSING",
  "PROJECTION_MIGRATION_REQUIRED",
]);





function isTransientRuntimeError(err: AppError): boolean {
  return Boolean(err.code && TRANSIENT_RUNTIME_CODES.has(err.code));
}

const SETTLED_PERMISSION_CODES = new Set([
  "PERMISSION_CONFLICT",
  "PERMISSION_EXPIRED",
]);







export function isSettledPermissionReply(error: unknown): boolean {
  if (!(error instanceof AppError)) return false;
  if (error.code && SETTLED_PERMISSION_CODES.has(error.code)) return true;
  if (error.statusCode !== 400 && error.statusCode !== 409) return false;
  return /permission .*already resolved|no longer belongs to the active execution/i.test(
    error.message,
  );
}

function routeError(err: AppError): void {
  if (err.level === "system") {
    console.error(
      "[system]",
      err.message,
      err.code ?? "",
      err.statusCode ?? "",
    );
    return;
  }
  console.warn("[business]", err.message, err.code ?? "", err.statusCode ?? "");
  
  if (isTransientRuntimeError(err)) return;
  if (isSettledPermissionReply(err)) return;
  const { message, detail } = resolveUserMessage(err);
  if (isExpectedMissingRuntimeResource(err)) return;
  const isMissingRuntimeResource =
    err.code === "NOT_FOUND" &&
    /^Agent runtime resource not found:/i.test(err.message);
  if (isMissingRuntimeResource) {
    useNotificationStore.getState().pushAggregated({
      id: "err-agent-runtime-resource-not-found",
      type: toastTypeForError(err),
      message,
      ...(detail && { detail }),
      duration: 5000,
    });
    return;
  }
  useNotificationStore.getState().pushAggregated({
    id: errorNotificationId(message),
    type: toastTypeForError(err),
    message,
    ...(detail && { detail }),
    ...(err.code &&
      LLM_CONFIG_ERROR_CODES.has(err.code) && {
        action: {
          label: "前往配置",
          onClick: () => {
            window.location.href = "/settings";
          },
        },
        duration: 8000,
      }),
  });
}

export function createAppError(
  message: string,
  statusCode: number,
  code?: string,
): AppError {
  const level = classifyError(statusCode, code);
  return new AppError(message, { level, code, statusCode });
}
