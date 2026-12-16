/** Corrida S, parte 4 — lo que /api/health dice del canal del teléfono (sin mostrar claves). */
import { pushStatus } from "./channel";

type Env = Record<string, string | undefined>;

export function pushHealth(env: Env = process.env): { ready: boolean; reason?: string } {
  const s = pushStatus(env);
  return s.ready ? { ready: true } : { ready: false, reason: s.reason };
}
