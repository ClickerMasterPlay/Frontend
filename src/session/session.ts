import type { AuthPayload } from "../api/types";

const STORAGE_KEY = "kraft-clicker-session";

export type SessionState = {
  userId: string;
  isGuest: boolean;
  displayName: string | null;
  accessToken: string | null;
  refreshToken: string | null;
  /** Unix ms when the access token should be refreshed. */
  accessExpiresAt: number | null;
};

let memory: SessionState | null = null;

export function currentSession(): SessionState | null {
  return memory;
}

export function loadSession(): SessionState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<SessionState>;
    if (typeof parsed.userId !== "string" || !parsed.userId) {
      return null;
    }
    if (typeof parsed.accessToken !== "string" || !parsed.accessToken) {
      return null;
    }
    const session: SessionState = {
      userId: parsed.userId,
      isGuest: Boolean(parsed.isGuest),
      displayName: typeof parsed.displayName === "string" ? parsed.displayName : null,
      accessToken: parsed.accessToken,
      refreshToken: typeof parsed.refreshToken === "string" ? parsed.refreshToken : null,
      accessExpiresAt: typeof parsed.accessExpiresAt === "number" ? parsed.accessExpiresAt : null,
    };
    memory = session;
    return session;
  } catch {
    return null;
  }
}

export function saveSession(session: SessionState | null) {
  memory = session;
  if (!session) {
    localStorage.removeItem(STORAGE_KEY);
    return;
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
}

export function sessionFromAuth(auth: AuthPayload, previous?: SessionState | null): SessionState {
  const accessToken = auth.accessToken ?? previous?.accessToken ?? null;
  const refreshToken = auth.refreshToken ?? previous?.refreshToken ?? null;
  const expiresMs = auth.expiresIn > 0 ? auth.expiresIn * 1000 : 0;
  return {
    userId: auth.userId,
    isGuest: auth.isGuest,
    displayName: auth.displayName,
    accessToken,
    refreshToken,
    accessExpiresAt: expiresMs > 0 ? Date.now() + expiresMs : previous?.accessExpiresAt ?? null,
  };
}
