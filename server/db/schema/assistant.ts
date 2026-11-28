import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const assistantConversation = sqliteTable(
  "assistant_conversation",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull().default("新对话"),
    summary: text("summary").notNull().default(""),
    messagesJson: text("messages_json").notNull().default("[]"),
    titled: integer("titled", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    deletedAt: integer("deleted_at"),
  },
  (t) => [index("idx_assistant_conv_updated").on(t.updatedAt)],
);

export const assistantMemory = sqliteTable(
  "assistant_memory",
  {
    id: text("id").primaryKey(),
    text: text("text").notNull(),
    tagsJson: text("tags_json").notNull().default("[]"),
    source: text("source").notNull().default("auto"),
    hits: integer("hits").notNull().default(0),
    lastUsedAt: integer("last_used_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    deletedAt: integer("deleted_at"),
  },
  (t) => [index("idx_assistant_mem_updated").on(t.updatedAt)],
);

export const assistantTask = sqliteTable(
  "assistant_task",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    status: text("status").notNull().default("todo"),
    payloadJson: text("payload_json").notNull().default("{}"),
    dueAt: integer("due_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    deletedAt: integer("deleted_at"),
  },
  (t) => [
    index("idx_assistant_task_updated").on(t.updatedAt),
    index("idx_assistant_task_status_due").on(t.status, t.dueAt),
  ],
);

export const assistantNote = sqliteTable(
  "assistant_note",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull().default(""),
    text: text("text").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    deletedAt: integer("deleted_at"),
  },
  (t) => [index("idx_assistant_note_updated").on(t.updatedAt)],
);

export const assistantSkill = sqliteTable(
  "assistant_skill",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    emoji: text("emoji").notNull().default("✨"),
    whenText: text("when_text").notNull().default(""),
    stepsText: text("steps_text").notNull().default(""),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    builtin: integer("builtin", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    deletedAt: integer("deleted_at"),
  },
  (t) => [index("idx_assistant_skill_updated").on(t.updatedAt)],
);
