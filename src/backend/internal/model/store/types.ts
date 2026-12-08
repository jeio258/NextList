export interface DbSnapshot {
  settings: any[]
  users: any[]
  storages: any[]
  metas: any[]
  shares: any[]
  plugins: any[]
  [key: string]: any
}

export interface StoreReadResult {
  rev: string
  db: DbSnapshot
}

export interface StoreBackend {
  readonly kind: "d1" | "kv"
  readonly platform: string
  /** 廉价变更探测：返回 null 表示尚无持久化数据（KV 旧布局时返回 legacy 标记） */
  readRevision(): Promise<string | null>
  read(): Promise<StoreReadResult | null>
  /** 按实体做差量落盘；返回新的 revision */
  write(prev: DbSnapshot | null, next: DbSnapshot): Promise<string>
  status(): Promise<Record<string, any>>
}
