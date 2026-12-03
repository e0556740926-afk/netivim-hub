import { describe, it, expect } from "vitest";
import { TOOL_MAP, ToolCtx } from "./tools";

function ctxWith(routes: Record<string, any>, calls: any[] = []): ToolCtx {
  return {
    user: { id: 1, name: "אלעזר", email: "e@x", role: "admin" },
    async call(method, path, opts = {}) {
      calls.push({ method, path, ...opts });
      const key = `${method} ${path}`;
      if (!(key in routes)) throw new Error("unexpected " + key);
      return typeof routes[key] === "function" ? routes[key](opts) : routes[key];
    },
  };
}

const TASKS = { tasks: [
  { id: 1, title: "להתקשר לרב", status: "todo", due_date: "2020-01-01T00:00:00Z", assignees: ["חיים"], priority: "urgent", type: "call", details: "" },
  { id: 2, title: "פגישה", status: "done", due_date: "2030-01-01", assignees: ["שלמה"], type: "meeting", details: "" },
] };

describe("mcp tools", () => {
  it("list_tasks hides done and filters overdue", async () => {
    const r = await TOOL_MAP.get("list_tasks")!.run({}, ctxWith({ "GET /api/tasks": TASKS }));
    expect(r.items.map((t: any) => t.id)).toEqual([1]);
    const o = await TOOL_MAP.get("list_tasks")!.run({ overdue_only: true }, ctxWith({ "GET /api/tasks": TASKS }));
    expect(o.items[0].due_date).toBe("2020-01-01");
  });

  it("update_task status-only uses the narrow path", async () => {
    const calls: any[] = [];
    await TOOL_MAP.get("update_task")!.run({ id: 1, status: "done" }, ctxWith({ "PATCH /api/tasks": { ok: true } }, calls));
    expect(calls[0].body).toEqual({ id: 1, status: "done", status_only: true });
  });

  it("update_task full edit merges with the existing row", async () => {
    const calls: any[] = [];
    await TOOL_MAP.get("update_task")!.run({ id: 1, title: "חדש", assignees: ["שלמה"] },
      ctxWith({ "GET /api/tasks": TASKS, "PATCH /api/tasks": { ok: true, notified: 1 } }, calls));
    const body = calls.find(c => c.method === "PATCH").body;
    expect(body).toMatchObject({ id: 1, title: "חדש", assignees: ["שלמה"], type: "call", status: "todo", priority: "urgent", due_date: "2020-01-01" });
  });

  it("create_task defaults assignee to the current user", async () => {
    const calls: any[] = [];
    await TOOL_MAP.get("create_task")!.run({ title: "x" }, ctxWith({ "POST /api/tasks": { task: { id: 9, title: "x" } } }, calls));
    expect(calls[0].body.assignees).toEqual(["אלעזר"]);
  });

  it("update_contact keeps untouched fields", async () => {
    const calls: any[] = [];
    await TOOL_MAP.get("update_contact")!.run({ id: 5, status: "active" }, ctxWith({
      "GET /api/contacts/5": { contact: { id: 5, name: "רב", phone: "0501234567", role: "ר״י", org: "ישיבה", type: "partner", status: "cold", owner: "חיים", notes: "n" } },
      "PATCH /api/contacts": { ok: true },
    }, calls));
    const body = calls.find(c => c.method === "PATCH").body;
    expect(body).toMatchObject({ id: 5, name: "רב", phone: "0501234567", role: "ר״י", status: "active", notes: "n", owner: "חיים" });
    expect("coordinator_id" in body).toBe(false);
  });

  it("api_request blocks auth/oauth paths and traversal", async () => {
    const run = TOOL_MAP.get("api_request")!.run;
    const ctx = ctxWith({});
    await expect(run({ method: "GET", path: "/api/oauth/token" }, ctx)).rejects.toThrow();
    await expect(run({ method: "GET", path: "/api/session/me" }, ctx)).rejects.toThrow();
    await expect(run({ method: "GET", path: "/api/tasks/../session" }, ctx)).rejects.toThrow();
    await expect(run({ method: "GET", path: "https://evil.com/api/x" }, ctx)).rejects.toThrow();
  });
});
