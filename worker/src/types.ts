export interface D1Meta {
  changes?: number
  duration?: number
  last_row_id?: number
  rows_read?: number
  rows_written?: number
}

export interface D1Result<T = unknown> {
  results?: T[]
  success: boolean
  meta?: D1Meta
  error?: string
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement
  first<T = unknown>(colName?: string): Promise<T | null>
  all<T = unknown>(): Promise<D1Result<T>>
  run<T = unknown>(): Promise<D1Result<T>>
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>
}

export interface Env {
  DB: D1Database
}
