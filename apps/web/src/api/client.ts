import { showError } from "../components/toast";

export const activeAccount = typeof window === "undefined" ? "1" : window.sessionStorage.getItem("simulation-account") || "1";

const configuredBase = import.meta.env.VITE_API_BASE_URL?.toString().replace(/\/$/, "") ?? "";

/** 默认空字符串，开发/预览时走 Vite `/api` 代理；生产可设 VITE_API_BASE_URL 或由 Nginx 同域转发。 */
export const API_BASE = configuredBase;

/** 构建 API 路径；避免 API_BASE 为空时 new URL('/api/...') 在浏览器中报错。 */
export function buildApiUrl(path: string, params?: Record<string, string | undefined>): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const base = API_BASE ? `${API_BASE}${normalizedPath}` : normalizedPath;
  if (!params) return base;

  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, value);
  }
  const query = search.toString();
  return query ? `${base}?${query}` : base;
}

export type ApiFetchOptions = {
  /** 为 true 时不弹出错误提示，由调用方自行处理。 */
  silent?: boolean;
};

export type ApiError = Error & { notified?: boolean };

function createApiError(message: string, notified: boolean): ApiError {
  const error = new Error(message) as ApiError;
  error.notified = notified;
  return error;
}

export async function extractErrorMessage(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as { detail?: string | Array<{ msg?: string }> };
    if (typeof payload.detail === "string" && payload.detail.trim()) return payload.detail;
    if (Array.isArray(payload.detail)) {
      const message = payload.detail.map((item) => item.msg).filter(Boolean).join("；");
      if (message) return message;
    }
  } catch {
    // 代理或网关错误可能返回非 JSON 响应
  }

  if (response.status === 503) {
    return "服务暂时不可用，请确认后端已启动或稍后重试";
  }
  if (response.status === 502 || response.status === 504) {
    return "无法连接后端服务，请确认 API 已启动";
  }

  return response.statusText || `请求失败（${response.status}）`;
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit, options: ApiFetchOptions = {}): Promise<Response> {
  let response: Response;

  try {
    const headers = new Headers(init?.headers);
    headers.set("X-Account-Id", activeAccount);
    response = await fetch(input, { ...init, headers });
  } catch {
    const message = "无法连接服务器，请确认后端已启动且网络正常";
    if (!options.silent) showError(message);
    throw createApiError(message, !options.silent);
  }

  if (!response.ok) {
    const message = await extractErrorMessage(response);
    if (!options.silent) showError(message);
    throw createApiError(message, !options.silent);
  }

  return response;
}

export async function apiJson<T>(input: RequestInfo | URL, init?: RequestInit, options?: ApiFetchOptions): Promise<T> {
  const response = await apiFetch(input, init, options);
  return response.json() as Promise<T>;
}
