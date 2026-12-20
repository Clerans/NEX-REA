import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { apiFetch, setOnSessionExpired } from "./api";
import type { AuthUser, WorkspaceSummary } from "./types";

interface AuthContextValue {
  readonly user: AuthUser | null;
  readonly workspaces: readonly WorkspaceSummary[];
  readonly activeWorkspaceId: string | null;
  readonly activeWorkspace: WorkspaceSummary | null;
  readonly isLoading: boolean;
  readonly setActiveWorkspaceId: (workspaceId: string) => void;
  readonly login: (input: {
    email: string;
    password: string;
  }) => Promise<{ mfaRequired: boolean; challengeToken?: string; mfaEnrollmentRequired?: boolean }>;
  readonly verifyMfaChallenge: (input: {
    challengeToken: string;
    code?: string;
    recoveryCode?: string;
  }) => Promise<void>;
  readonly register: (input: { email: string; password: string; displayName: string }) => Promise<void>;
  readonly logout: () => Promise<void>;
  readonly logoutAll: () => Promise<number>;
  readonly reloadSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { readonly children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [workspaces, setWorkspaces] = useState<readonly WorkspaceSummary[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceIdState] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const loadWorkspaces = useCallback(async (preferredId?: string | null) => {
    const data = await apiFetch<{ workspaces: WorkspaceSummary[] }>("/api/v1/workspaces");
    setWorkspaces(data.workspaces);
    setActiveWorkspaceIdState((current) => {
      const target = preferredId ?? current;
      if (target && data.workspaces.some((w) => w.id === target)) {
        return target;
      }
      return data.workspaces[0]?.id ?? null;
    });
  }, []);

  const reloadSession = useCallback(async () => {
    try {
      const me = await apiFetch<{ user: AuthUser }>("/api/v1/auth/me");
      setUser(me.user);
      await loadWorkspaces();
    } catch {
      setUser(null);
      setWorkspaces([]);
      setActiveWorkspaceIdState(null);
    } finally {
      setIsLoading(false);
    }
  }, [loadWorkspaces]);

  useEffect(() => {
    setOnSessionExpired(() => {
      setUser(null);
      setWorkspaces([]);
      setActiveWorkspaceIdState(null);
      queryClient.clear();
    });
    void reloadSession();
    return () => setOnSessionExpired(null);
  }, [queryClient, reloadSession]);

  const login = useCallback(
    async (input: { email: string; password: string }) => {
      const res = await apiFetch<
        | {
            mfaRequired: true;
            mfaEnrollmentRequired: boolean;
            challengeToken: string;
          }
        | {
            mfaRequired?: false;
            user: { id: string; email: string; displayName: string };
            defaultWorkspaceId: string | null;
          }
      >("/api/v1/auth/login", {
        method: "POST",
        body: input,
        skipAuthRefresh: true,
      });
      if ("mfaRequired" in res && res.mfaRequired) {
        return {
          mfaRequired: true,
          challengeToken: res.challengeToken,
          mfaEnrollmentRequired: res.mfaEnrollmentRequired,
        };
      }
      const me = await apiFetch<{ user: AuthUser }>("/api/v1/auth/me");
      setUser(me.user);
      await loadWorkspaces(res.defaultWorkspaceId);
      return { mfaRequired: false };
    },
    [loadWorkspaces],
  );

  const verifyMfaChallenge = useCallback(
    async (input: { challengeToken: string; code?: string; recoveryCode?: string }) => {
      const res = await apiFetch<{
        user: { id: string; email: string; displayName: string };
        defaultWorkspaceId: string | null;
      }>("/api/v1/auth/mfa/verify", {
        method: "POST",
        body: input,
        skipAuthRefresh: true,
      });
      const me = await apiFetch<{ user: AuthUser }>("/api/v1/auth/me");
      setUser(me.user);
      await loadWorkspaces(res.defaultWorkspaceId);
    },
    [loadWorkspaces],
  );

  const register = useCallback(
    async (input: { email: string; password: string; displayName: string }) => {
      const res = await apiFetch<{
        user: { id: string; email: string; displayName: string };
        defaultWorkspaceId: string;
      }>("/api/v1/auth/register", {
        method: "POST",
        body: input,
        skipAuthRefresh: true,
      });
      const me = await apiFetch<{ user: AuthUser }>("/api/v1/auth/me");
      setUser(me.user);
      await loadWorkspaces(res.defaultWorkspaceId);
    },
    [loadWorkspaces],
  );

  const logout = useCallback(async () => {
    try {
      await apiFetch<void>("/api/v1/auth/logout", { method: "POST" });
    } finally {
      setUser(null);
      setWorkspaces([]);
      setActiveWorkspaceIdState(null);
      queryClient.clear();
    }
  }, [queryClient]);

  const logoutAll = useCallback(async (): Promise<number> => {
    const res = await apiFetch<{ revokedCount: number }>("/api/v1/auth/logout-all", {
      method: "POST",
    });
    setUser(null);
    setWorkspaces([]);
    setActiveWorkspaceIdState(null);
    queryClient.clear();
    return res.revokedCount;
  }, [queryClient]);

  const activeWorkspace = workspaces.find((w) => w.id === activeWorkspaceId) ?? null;

  return (
    <AuthContext.Provider
      value={{
        user,
        workspaces,
        activeWorkspaceId,
        activeWorkspace,
        isLoading,
        setActiveWorkspaceId: setActiveWorkspaceIdState,
        login,
        verifyMfaChallenge,
        register,
        logout,
        logoutAll,
        reloadSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
