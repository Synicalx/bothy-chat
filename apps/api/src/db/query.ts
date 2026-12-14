// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
/**
 * Small, composable helpers around D1 prepared statements.
 *
 * Every query module passes a static SQL string plus bound values; these
 * helpers never build SQL from caller input.
 */

function statementFor(
  db: D1Database,
  sql: string,
  values: readonly unknown[],
): D1PreparedStatement {
  const statement = db.prepare(sql);
  return values.length === 0 ? statement : statement.bind(...values);
}

export async function queryAll<T>(
  db: D1Database,
  sql: string,
  values: readonly unknown[] = [],
): Promise<T[]> {
  const result = await statementFor(db, sql, values).all<T>();
  return result.results;
}

export async function queryOne<T>(
  db: D1Database,
  sql: string,
  values: readonly unknown[] = [],
): Promise<T | null> {
  return statementFor(db, sql, values).first<T>();
}

export async function runStatement(
  db: D1Database,
  sql: string,
  values: readonly unknown[] = [],
): Promise<D1Result> {
  return statementFor(db, sql, values).run();
}

export function requireRow<T>(row: T | null, operation: string): T {
  if (row === null) {
    // This is an internal invariant, not user-facing output.
    throw new Error(`Database operation returned no row: ${operation}`);
  }
  return row;
}
