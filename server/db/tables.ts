import { is } from "drizzle-orm";
import {
  getTableConfig,
  SQLiteTable,
  type SQLiteColumn,
} from "drizzle-orm/sqlite-core";
import * as schema from "./schema";

export type ColumnKind =
  | "id"
  | "integer"
  | "text"
  | "boolean"
  | "timestamp"
  | "json";

export interface ColumnMeta {
  name: string;
  kind: ColumnKind;
  sqlType: string;
  nullable: boolean;
}

export interface TableMeta {
  name: string;
  table: SQLiteTable;
  columns: ColumnMeta[];
}

const jsonColumns: Record<string, readonly string[]> = {
  agent_approval: ["args_json"],
  agent_soul: ["persona_json"],
  agent_trajectory: ["tools_json"],
  assistant_conversation: ["messages_json"],
  assistant_memory: ["tags_json"],
  assistant_task: ["payload_json"],
  life_report: ["metrics_json"],
  chatter: ["images"],
  project: ["tech_stack"],
  bookmark_site: ["platforms"],
  admin_audit_log: ["detail"],
  notification_channel: ["config"],
  notification_rule: ["channels", "settings"],
  post_draft: ["snapshot"],
  post_revision: ["snapshot"],
};

function kindOf(column: SQLiteColumn, tableName: string): ColumnKind {
  if (column.primary) return "id";
  if (jsonColumns[tableName]?.includes(column.name)) return "json";
  if (column.dataType === "boolean") return "boolean";
  if (column.dataType === "date") return "timestamp";
  if (column.dataType === "number") return "integer";
  return "text";
}

export const TABLES: TableMeta[] = (Object.values(schema) as unknown[])
  .filter((value): value is SQLiteTable => is(value, SQLiteTable))
  .map((table) => {
    const config = getTableConfig(table);
    return {
      name: config.name,
      table,
      columns: config.columns.map((column) => {
        const kind = kindOf(column, config.name);
        return {
          name: column.name,
          kind,
          sqlType: column.getSQLType(),
          nullable: kind === "id" ? false : !column.notNull,
        };
      }),
    };
  })
  .sort((a, b) => a.name.localeCompare(b.name));
