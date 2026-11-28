import { index, integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const agentSoul = sqliteTable("agent_soul", {
  id: integer("id").primaryKey(),
  personaJson: text("persona_json").notNull().default("{}"),
  version: integer("version").notNull().default(1),
  updatedAt: integer("updated_at").notNull(),
});

export const agentTrajectory = sqliteTable(
  "agent_trajectory",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id").notNull().default(""),
    userPrompt: text("user_prompt").notNull(),
    toolsJson: text("tools_json").notNull().default("[]"),
    assistantExcerpt: text("assistant_excerpt").notNull().default(""),
    feedback: integer("feedback").notNull().default(0),
    reflected: integer("reflected", { mode: "boolean" }).notNull().default(false),
    lesson: text("lesson").notNull().default(""),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("idx_agent_traj_reflected").on(t.reflected, t.createdAt),
    index("idx_agent_traj_conv").on(t.conversationId),
  ],
);

export const agentApproval = sqliteTable(
  "agent_approval",
  {
    id: text("id").primaryKey(),
    tool: text("tool").notNull(),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    argsJson: text("args_json").notNull().default("{}"),
    status: text("status").notNull().default("pending"),
    tokenHash: text("token_hash").notNull(),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at").notNull(),
    resolvedAt: integer("resolved_at"),
  },
  (t) => [index("idx_agent_approval_status").on(t.status, t.expiresAt)],
);

export const lifeReport = sqliteTable(
  "life_report",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    periodKey: text("period_key").notNull().unique(),
    kind: text("kind").notNull().default("weekly"),
    title: text("title").notNull(),
    metricsJson: text("metrics_json").notNull().default("{}"),
    narrative: text("narrative").notNull().default(""),
    isPublic: integer("is_public", { mode: "boolean" }).notNull().default(true),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("idx_life_report_kind_period").on(t.kind, t.periodKey)],
);

export const investmentMemo = sqliteTable(
  "investment_memo",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    watchId: integer("watch_id").notNull(),
    action: text("action").notNull().default("note"),
    price: real("price"),
    note: text("note").notNull(),
    postSlug: text("post_slug").notNull().default(""),
    occurredAt: integer("occurred_at").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_investment_memo_watch").on(t.watchId, t.occurredAt)],
);
