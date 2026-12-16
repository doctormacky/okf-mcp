"use strict";

const { DatabaseSync } = require("node:sqlite");

const SQL_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

function quoteIdentifier(value) {
  if (typeof value !== "string" || !SQL_IDENTIFIER.test(value)) {
    throw new Error(`Unsafe SQL identifier in trusted query plan: ${value}`);
  }
  return `"${value}"`;
}

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, "\\$&");
}

function predicate(filter, params) {
  const column = quoteIdentifier(filter.column);
  switch (filter.operator) {
    case "eq":
      params.push(filter.value);
      return `${column} = ?`;
    case "ne":
      params.push(filter.value);
      return `${column} <> ?`;
    case "gt":
      params.push(filter.value);
      return `${column} > ?`;
    case "gte":
      params.push(filter.value);
      return `${column} >= ?`;
    case "lt":
      params.push(filter.value);
      return `${column} < ?`;
    case "lte":
      params.push(filter.value);
      return `${column} <= ?`;
    case "contains":
      params.push(`%${escapeLike(filter.value)}%`);
      return `CAST(${column} AS TEXT) LIKE ? ESCAPE '\\'`;
    case "in": {
      if (!Array.isArray(filter.value) || filter.value.length === 0) {
        throw new Error("The in operator requires a non-empty array.");
      }
      filter.value.forEach((value) => params.push(value));
      return `${column} IN (${filter.value.map(() => "?").join(", ")})`;
    }
    case "isNull":
      return `${column} IS NULL`;
    case "isNotNull":
      return `${column} IS NOT NULL`;
    default:
      throw new Error(`Unsupported filter operator in plan: ${filter.operator}`);
  }
}

class SQLiteQueryRepository {
  constructor(database) {
    this.database = database;
  }

  async query(plan) {
    if (!plan || !Array.isArray(plan.fields) || !Array.isArray(plan.filters)
      || !Array.isArray(plan.rowFilters) || !plan.orderBy) {
      throw new Error("Invalid query plan supplied to SQLiteQueryRepository.");
    }
    if (!Number.isSafeInteger(plan.limit) || plan.limit < 1
      || !Number.isSafeInteger(plan.offset) || plan.offset < 0) {
      throw new Error("Invalid limit or offset supplied to SQLiteQueryRepository.");
    }
    const dataset = quoteIdentifier(plan.dataset);
    const selections = plan.fields.map((field, index) => (
      `${quoteIdentifier(field.column)} AS ${quoteIdentifier(`__p${index}`)}`
    ));
    const params = [];
    const allFilters = plan.filters.concat(plan.rowFilters);
    const where = allFilters.length
      ? ` WHERE ${allFilters.map((filter) => predicate(filter, params)).join(" AND ")}`
      : "";
    const orderColumn = quoteIdentifier(plan.orderBy.column);
    const sql = [
      `SELECT ${selections.join(", ")} FROM ${dataset}`,
      where,
      `ORDER BY ${orderColumn} ASC`,
      "LIMIT ? OFFSET ?",
    ].join(" ");
    params.push(plan.limit, plan.offset);
    const statement = this.database.prepare(sql);
    const rawRows = statement.all(...params);
    const rows = rawRows.map((raw) => {
      const row = {};
      plan.fields.forEach((field, index) => {
        row[field.property] = raw[`__p${index}`];
      });
      return row;
    });
    return {
      rows,
      sql,
      parameters: params.slice(),
    };
  }
}

module.exports = {
  SQLiteQueryRepository,
  quoteIdentifier,
};
