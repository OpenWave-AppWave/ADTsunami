export type Health = { ok: true; db: "up" } | { ok: false; db: "down" };

export async function checkHealth(pingDb: () => Promise<unknown>): Promise<Health> {
  try {
    await pingDb();
    return { ok: true, db: "up" };
  } catch (error) {
    console.error("health: database ping failed", error);
    return { ok: false, db: "down" };
  }
}
