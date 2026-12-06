import { currentSession, saveSession, sessionFromAuth } from "../session/session";
import type { AuthPayload } from "./types";

export class BackendError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const API_BASE = import.meta.env.VITE_API_BASE ?? "";

type ApiOptions = {
  method?: "GET" | "POST" | "DELETE";
  userId?: string | null;
  idempotencyKey?: string;
  body?: unknown;
  /** Public auth calls must not send a Bearer token. */
  skipAuth?: boolean;
  retried?: boolean;
};

let refreshing: Promise<string | null> | null = null;

function readNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function readResources(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object") {
    return {};
  }
  const result: Record<string, number> = {};
  for (const [key, amount] of Object.entries(value as Record<string, unknown>)) {
    const number = readNumber(amount, Number.NaN);
    if (key && Number.isFinite(number) && number > 0) {
      result[key] = number;
    }
  }
  return result;
}

export function readGuest(value: Record<string, unknown>): boolean {
  return Boolean(value.isGuest ?? value.guest);
}

function parseStoredAuth(raw: Record<string, unknown>): AuthPayload {
  return {
    userId: String(raw.userId ?? ""),
    isGuest: Boolean(raw.isGuest ?? raw.guest),
    displayName: typeof raw.displayName === "string" ? raw.displayName : null,
    credits: readNumber(raw.credits),
    diamonds: readNumber(raw.diamonds),
    clickPower: readNumber(raw.clickPower, 1),
    accessToken: typeof raw.accessToken === "string" ? raw.accessToken : null,
    refreshToken: typeof raw.refreshToken === "string" ? raw.refreshToken : null,
    expiresIn: readNumber(raw.expiresIn),
  };
}

async function refreshAccess(): Promise<string | null> {
  const session = currentSession();
  if (!session?.refreshToken) {
    return null;
  }
  if (!refreshing) {
    const refreshToken = session.refreshToken;
    refreshing = (async () => {
      try {
        const response = await fetch(`${API_BASE}/api/v1/auth/refresh`, {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/json" },
          body: JSON.stringify({ refreshToken }),
        });
        const text = await response.text();
        const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
        if (!response.ok || typeof data.accessToken !== "string") {
          saveSession(null);
          return null;
        }
        const next = sessionFromAuth(parseStoredAuth(data), currentSession());
        saveSession(next);
        return next.accessToken;
      } catch {
        saveSession(null);
        return null;
      } finally {
        refreshing = null;
      }
    })();
  }
  return refreshing;
}

export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const accessToken = options.skipAuth ? null : currentSession()?.accessToken;
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }
  if (options.userId) {
    headers["X-User-Id"] = options.userId;
  }
  if (options.idempotencyKey) {
    headers["Idempotency-Key"] = options.idempotencyKey;
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new BackendError("NETWORK_ERROR", "Backend is unavailable", 0);
  }

  if (response.status === 401 && !options.skipAuth && !options.retried) {
    const nextToken = await refreshAccess();
    if (nextToken) {
      return api<T>(path, { ...options, retried: true });
    }
  }

  const text = await response.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = {};
    }
  }
  if (!response.ok) {
    throw new BackendError(
      typeof data.error_code === "string" ? data.error_code : "HTTP_ERROR",
      typeof data.message === "string" ? data.message : response.statusText,
      response.status,
    );
  }
  return data as T;
}

export { readNumber };
