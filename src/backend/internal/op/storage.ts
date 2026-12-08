import { resolvePath, getDb, saveDb } from "../model/db"
import { FileItem, StorageDriver, calcFileType } from "../driver/base"
import {
  type ListingCacheRequest,
  invalidateListingPaths,
  invalidateStorageListing,
  readListingCache,
  resolveCacheExpirationMs,
  writeListingCache,
} from "./listing_cache"
import { Onedrive } from "../../drivers/onedrive/driver"
import { AliyundriveOpen } from "../../drivers/aliyundrive_open/driver"
import { GoogleDrive } from "../../drivers/google_drive/driver"
import { QuarkDriver } from "../../drivers/quark/driver"
import { Pan123Driver } from "../../drivers/123pan/driver"
import {
  BaiduDriver,
  normalizeBaiduAddition,
} from "../../drivers/baidu_netdisk/driver"
import { Pan115Driver } from "../../drivers/115open/driver"
import { GithubDriver } from "../../drivers/github/driver"
import {
  ThunderDriver,
  ThunderExpertDriver,
} from "../../drivers/thunder/driver"
import { Cloud189Driver } from "../../drivers/189/driver"
import { LanzouDriver } from "../../drivers/lanzou/driver"
import { WebdavDriver } from "../../drivers/webdav/driver"
import { NeteaseMusicDriver } from "../../drivers/netease_music/driver"
import { PikPakDriver } from "../../drivers/pikpak/driver"
import { SeafileDriver } from "../../drivers/seafile/driver"
import { UssDriver } from "../../drivers/uss/driver"
import { TeambitionDriver } from "../../drivers/teambition/driver"
import { MediaTrackDriver } from "../../drivers/mediatrack/driver"
import { YandexDiskDriver } from "../../drivers/yandex_disk/driver"
import { TeraboxDriver } from "../../drivers/terabox/driver"
import { UcDriver } from "../../drivers/uc/driver"
import { Cloud139Driver } from "../../drivers/139/driver"
import { MediaFireDriver } from "../../drivers/mediafire/driver"
import { AListV3Driver } from "../../drivers/alist_v3/driver"
import { OpenListShareDriver } from "../../drivers/openlist_share/driver"
import { MisskeyDriver } from "../../drivers/misskey/driver"
import { EmbyDriver } from "../../drivers/emby/driver"
import { WopanDriver } from "../../drivers/wopan/driver"
import { KodBoxDriver } from "../../drivers/kodbox/driver"
import { CnbReleasesDriver } from "../../drivers/cnb_releases/driver"
import { AliyundriveShareDriver } from "../../drivers/aliyundrive_share/driver"
import { GithubReleasesDriver } from "../../drivers/github_releases/driver"
import { GooglePhotoDriver } from "../../drivers/google_photo/driver"
import { DropboxDriver } from "../../drivers/dropbox/driver"
import { FebBoxDriver } from "../../drivers/febbox/driver"
import { PikPakShareDriver } from "../../drivers/pikpak_share/driver"
import { LenovoNasShareDriver } from "../../drivers/lenovonas_share/driver"
import { CloudflareImgBedDriver } from "../../drivers/cloudflare_imgbed/driver"
import { AliDocDriver } from "../../drivers/alidoc/driver"
import { CloudreveDriver } from "../../drivers/cloudreve/driver"
import { CloudreveV4Driver } from "../../drivers/cloudreve_v4/driver"
import { ChaoxingDriver } from "../../drivers/chaoxing/driver"
import { BunnyStorageDriver } from "../../drivers/bunny_storage/driver"
import { OnedriveSharelinkDriver } from "../../drivers/onedrive_sharelink/driver"
import { TeldriveDriver } from "../../drivers/teldrive/driver"
import { Pan123ShareDriver } from "../../drivers/123_share/driver"
import { DegooDriver } from "../../drivers/degoo/driver"
import { WpsDriver } from "../../drivers/wps/driver"
import { GuangYaPanDriver } from "../../drivers/guangyapan/driver"
import { DoubaoDriver } from "../../drivers/doubao/driver"
// ── Ported HTTP drivers (from OpenList-Worker) ──────────────────────────────
import { DriverQuarkOpen } from "../../drivers/quark_open/driver"
import { DriverQuarkUcTv } from "../../drivers/quark_uc_tv/driver"
import { Pan115ShareDriver } from "../../drivers/115_share/driver"
import { Driver123Open } from "../../drivers/123_open/driver"
import { Driver189TV } from "../../drivers/189_tv/driver"
import { DriverBaiduPhoto } from "../../drivers/baidu_photo/driver"
import { DriverHalalCloudOpen } from "../../drivers/halalcloud_open/driver"
import { DriverIpfs } from "../../drivers/ipfs_api/driver"
import { MegaDriver } from "../../drivers/mega/driver"
import { MoPanDriver, normalizeMoPanAddition } from "../../drivers/mopan/driver"
import { DriverOpenlist } from "../../drivers/openlist/driver"
import { S3Driver, normalizeS3Addition } from "../../drivers/s3/driver"
import {
  WeiyunDriver,
  normalizeWeiyunAddition,
} from "../../drivers/weiyun/driver"
import { AzureBlobDriver } from "../../drivers/azure_blob/driver"
import { R2BindingDriver } from "../../drivers/r2_binding/driver"

/**
 * 存储被修改 / 禁用 / 删除时清空该存储的全部目录列表缓存。
 * 本次写集不含 admin 侧，故只以导出函数形式留好接线点：
 * admin 的存储增删改分支在落库成功后调用 invalidateStorageListing(id)。
 */
export { invalidateStorageListing }

// LocalDriver is not available in Cloudflare Workers (no fs module).
// When running in Node.js container mode, import dynamically on first use.
let _localDriver: StorageDriver | null = null
async function getLocalDriver(): Promise<StorageDriver> {
  if (!_localDriver) {
    const { LocalDriver } = await import("../../drivers/local")
    _localDriver = new LocalDriver()
  }
  return _localDriver
}

const driverCache = new Map<string, StorageDriver>()

/** Persist a set of addition fields back into the storage config in the DB. */
async function persistAdditionFields(
  storageConfig: any,
  fields: Record<string, any>,
): Promise<void> {
  const storageId = storageConfig?.id
  if (!storageId) return
  try {
    const db = await getDb()
    const st = (db.storages || []).find(
      (s: any) => String(s.id) === String(storageId),
    )
    if (!st) return
    const stAddition =
      typeof st.addition === "string"
        ? JSON.parse(st.addition || "{}")
        : st.addition || {}
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined && value !== null) {
        stAddition[key] = value
      }
    }
    st.addition = JSON.stringify(stAddition)
    if (String(storageConfig.id) === String(storageId)) {
      storageConfig.addition = st.addition
    }
    await saveDb(db)
  } catch (e) {
    console.warn("[storage] failed to persist driver state:", e)
  }
}

/** Persister for drivers whose callback is (accessToken, refreshToken). */
function makeTokenPersister(
  storageConfig: any,
): (accessToken: string, refreshToken: string) => Promise<void> {
  return async (accessToken: string, refreshToken: string) => {
    await persistAdditionFields(storageConfig, {
      access_token: accessToken,
      refresh_token: refreshToken,
    })
  }
}

/** Persister for drivers whose callback receives a token object. */
function makeTokenObjectPersister(
  storageConfig: any,
  keys?: string[],
): (tokens: Record<string, any>) => void | Promise<void> {
  return async (tokens: Record<string, any>) => {
    const fields: Record<string, any> = {}
    for (const key of keys || Object.keys(tokens || {})) {
      if (tokens && tokens[key] !== undefined) fields[key] = tokens[key]
    }
    await persistAdditionFields(storageConfig, fields)
  }
}

/** Persister for drivers that refresh a cookie (cloudreve / chaoxing). */
function makeCookiePersister(
  storageConfig: any,
): (cookie: string) => void | Promise<void> {
  return async (cookie: string) => {
    await persistAdditionFields(storageConfig, { cookie })
  }
}

/** Persister for emby (api_key + user_id after username login). */
function makeCredentialsPersister(
  storageConfig: any,
): (apiKey: string, userId: string) => void | Promise<void> {
  return async (apiKey: string, userId: string) => {
    await persistAdditionFields(storageConfig, {
      api_key: apiKey,
      user_id: userId,
    })
  }
}

/** Persister for degoo (tokens + auto-detected root folder id). */
function makeDegooStatePersister(
  storageConfig: any,
): (state: {
  access_token: string
  refresh_token: string
  root_folder_id?: string
}) => void {
  return (state) => {
    void persistAdditionFields(storageConfig, {
      access_token: state.access_token,
      refresh_token: state.refresh_token,
      root_folder_id: state.root_folder_id,
    })
  }
}

function parseAddition(storageConfig?: any): any {
  const additionStr = storageConfig?.addition
  if (!additionStr) return {}
  return typeof additionStr === "string"
    ? JSON.parse(additionStr || "{}")
    : additionStr
}

// ── 目录列表缓存接线（实现见 ./listing_cache.ts）───────────────────────────
//
// 缓存键 = 存储 id + 归一化物理路径 + 排序参数；值 = driver.list 的原始结果。
// 失效点放在本层（所有写操作的唯一收敛点：fs.ts / webdav.ts / 内部递归调用
// 都经过这里），而不是散落在各个 HTTP handler 里——否则 webdav 的 PUT/DELETE
// 之后仍会读到 30 秒内的旧列表。

/** 存储行 cache_expiration（秒）→ 毫秒 TTL；0 / 负数表示不缓存。 */
function storageListingTtlMs(storageConfig?: any): number {
  let raw = storageConfig?.cache_expiration
  if (raw === undefined || raw === null || raw === "") {
    // 兼容把该字段写进 addition 的历史配置。
    try {
      raw = parseAddition(storageConfig).cache_expiration
    } catch {
      raw = undefined
    }
  }
  return resolveCacheExpirationMs(raw)
}

/**
 * 参与服务端排序的参数：驱动读 addition.order_by / order_direction，
 * OpenList 兼容行可能把它们放在存储行顶层。存储行值为空时回落到 addition，
 * 两处都纳入缓存键，避免不同排序共用一条缓存。
 */
function pickSortValue(rowValue: unknown, additionValue: unknown): string {
  for (const candidate of [rowValue, additionValue]) {
    if (candidate === undefined || candidate === null) continue
    const text = String(candidate).trim()
    if (text !== "") return text
  }
  return ""
}

function storageListingSort(storageConfig?: any): {
  orderBy: string
  orderDirection: string
} {
  let addition: any = {}
  try {
    addition = parseAddition(storageConfig) || {}
  } catch {
    addition = {}
  }
  return {
    orderBy: pickSortValue(storageConfig?.order_by, addition?.order_by),
    orderDirection: pickSortValue(
      storageConfig?.order_direction,
      addition?.order_direction,
    ),
  }
}

function storageListingCacheRequest(
  storageConfig: any,
  physicalPath: string,
): ListingCacheRequest {
  return {
    storageId: storageConfig?.id,
    physicalPath,
    ...storageListingSort(storageConfig),
    // 存储配置代际：admin 侧还没有接线 invalidateStorageListing，
    // 用 modified 作键的一部分，保证编辑存储后不会读到旧配置的结果。
    configVersion: storageConfig?.modified,
  }
}

/**
 * 清除某个物理目录的列表缓存。
 * `includeDescendants` 用于目录本身被删除 / 重命名 / 移动的场景：其子目录
 * 缓存挂在旧物理路径上，必须一并作废，否则同路径重新创建后会读到旧内容。
 */
function invalidatePhysicalListing(
  storageConfig: any,
  physicalPath: string | null | undefined,
  includeDescendants = false,
): void {
  if (!storageConfig?.id || !physicalPath) return
  invalidateListingPaths(storageConfig.id, [
    { path: physicalPath, includeDescendants },
  ])
}

/**
 * 父目录物理路径（仅限存储内部）。physical 由 resolvePath 归一化，直接截掉
 * 最后一段；相对路径为空（挂载根）时没有父目录，返回 null。
 */
function physicalParentOf(
  physicalPath: string | null | undefined,
  relativePath: string | null | undefined,
): string | null {
  if (!physicalPath) return null
  const relSegments = String(relativePath || "/")
    .split("/")
    .filter(Boolean)
  if (relSegments.length === 0) return null
  const index = physicalPath.lastIndexOf("/")
  if (index <= 0) return null
  return physicalPath.slice(0, index)
}

/** 目录物理路径 + 子项名 → 子项物理路径。 */
function physicalChildOf(
  parentPhysical: string | null | undefined,
  name: string,
): string | null {
  if (!parentPhysical) return null
  const cleanName = String(name || "")
    .split("/")
    .filter(Boolean)
    .join("/")
  if (!cleanName) return null
  const base = String(parentPhysical).replace(/\/+$/, "")
  return (base ? base + "/" : "/") + cleanName
}

/**
 * 清某个具名目标（可能带子路径，如 "a/b.txt"）相关的缓存：
 * 沿途每一级中间目录的列表都变了，目标自身则连同子树一起失效。
 */
function invalidateNamedTarget(
  storageConfig: any,
  dirPhysical: string | null | undefined,
  name: string,
): void {
  if (!storageConfig?.id || !dirPhysical) return
  const segments = String(name || "")
    .split("/")
    .filter(Boolean)
  if (segments.length === 0) return
  let parentPhysical: string | null = dirPhysical
  for (let index = 0; index < segments.length - 1; index++) {
    parentPhysical = physicalChildOf(parentPhysical, segments[index])
    invalidatePhysicalListing(storageConfig, parentPhysical)
  }
  invalidatePhysicalListing(
    storageConfig,
    physicalChildOf(parentPhysical, segments[segments.length - 1]),
    true,
  )
}

/**
 * 目录内批量写操作（remove / move / copy）成功后的失效：
 *  - 目录自身的列表必然变化；
 *  - 每个具名子项（可能是目录、可能带子路径）的子树缓存作废；
 *  - names 为空表示操作对象就是目录本身：父目录与自身子树一起失效。
 */
function invalidateAfterDirectoryWrite(
  resolved: {
    storage?: any
    physical?: string | null
    relative?: string | null
  },
  names: string[] | undefined,
): void {
  const storageConfig = resolved?.storage
  if (!storageConfig?.id) return
  if (names && names.length > 0) {
    invalidatePhysicalListing(storageConfig, resolved.physical)
    for (const name of names) {
      invalidateNamedTarget(storageConfig, resolved.physical, name)
    }
    return
  }
  invalidatePhysicalListing(
    storageConfig,
    physicalParentOf(resolved.physical, resolved.relative),
  )
  invalidatePhysicalListing(storageConfig, resolved.physical, true)
}

/**
 * 按虚拟路径失效列表缓存：清除其父目录的列表，`includeDescendants` 时连同
 * 该路径自身的子树一起清除。
 * 供绕过本文件写操作层的调用方使用（如 fs.ts 分片上传完成后直接落盘）。
 */
export async function invalidateListingForVirtualPath(
  virtualPath: string,
  options: { includeDescendants?: boolean } = {},
): Promise<void> {
  try {
    const resolved = await resolvePath(virtualPath)
    const storageConfig = resolved.storage
    if (!storageConfig) return
    invalidatePhysicalListing(
      storageConfig,
      physicalParentOf(resolved.physical, resolved.relative),
    )
    if (options.includeDescendants) {
      invalidatePhysicalListing(storageConfig, resolved.physical, true)
    }
  } catch {
    // 路径解析不出来（无存储 / 已被删除）时没有可失效的缓存
  }
}

export async function getDriver(
  driverName: string,
  storageConfig?: any,
): Promise<StorageDriver> {
  const normDriver = (driverName || "").toLowerCase().replace(/_/g, "")
  if (normDriver === "local") {
    // Only available in Node.js container — not in Cloudflare Workers
    if (typeof process !== "undefined" && process.release?.name === "node") {
      return getLocalDriver()
    }
    throw new Error(
      "Local storage driver requires Node.js runtime (not available in Cloudflare Workers)",
    )
  }

  if (!storageConfig) {
    throw new Error(
      "failed get driver: storage config not found for driver " + driverName,
    )
  }

  const cacheKey = `${storageConfig.id}_${storageConfig.modified}`

  if (driverCache.has(cacheKey)) {
    return driverCache.get(cacheKey)!
  }

  let driver: StorageDriver
  if (
    normDriver === "onedrive" ||
    normDriver === "onedriveapp" ||
    normDriver === "onedrivesb"
  ) {
    driver = new Onedrive(
      parseAddition(storageConfig),
      async (refreshToken) => {
        try {
          const db = await getDb()
          const st = (db.storages || []).find(
            (s: any) => s.id === storageConfig?.id,
          )
          if (!st) return
          const stAddition =
            typeof st.addition === "string"
              ? JSON.parse(st.addition || "{}")
              : st.addition || {}
          stAddition.refresh_token = refreshToken
          st.addition = JSON.stringify(stAddition)
          await saveDb(db)
        } catch (e) {
          console.warn("[Onedrive] failed to persist refresh token:", e)
        }
      },
    )
    try {
      await driver.init?.()
    } catch (e) {
      console.error("onedrive init failed:", e)
      throw e
    }
  } else if (
    normDriver === "aliyundrive" ||
    normDriver === "aliyundriveopen" ||
    normDriver === "aliyun"
  ) {
    // 统一只保留阿里云盘 OAuth2 (AliyundriveOpen)
    // Note: "AliyundriveShare" now maps to the dedicated share driver below.
    driver = new AliyundriveOpen(parseAddition(storageConfig))
    await driver.init?.()
  } else if (normDriver === "googledrive") {
    driver = new GoogleDrive(parseAddition(storageConfig))
    await driver.init?.()
  } else if (normDriver === "quark" || normDriver === "quarkuc") {
    driver = new QuarkDriver(parseAddition(storageConfig))
    await driver.init?.()
  } else if (normDriver === "123pan" || normDriver === "123") {
    const addition = parseAddition(storageConfig)
    driver = new Pan123Driver(addition, async (token: string) => {
      // Persist the refreshed 123Pan access_token back to the storage config
      // so subsequent cold starts skip password login (avoiding overseas-IP
      // risk control in Cloudflare Workers).
      try {
        const db = await getDb()
        const st = (db.storages || []).find(
          (s: any) => s.id === storageConfig?.id,
        )
        if (!st) return
        const stAddition =
          typeof st.addition === "string"
            ? JSON.parse(st.addition || "{}")
            : st.addition || {}
        stAddition.access_token = token
        st.addition = JSON.stringify(stAddition)
        await saveDb(db)
      } catch (e) {
        console.warn("[123Pan] failed to persist access_token:", e)
      }
    })
    await driver.init?.()
  } else if (
    normDriver === "baidunetdisk" ||
    normDriver === "baidu" ||
    normDriver === "baiduyun"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new BaiduDriver(addition, async (tokens) => {
      // Persist refreshed tokens (and normalized defaults) back to the
      // storage config so cold starts skip OAuth entirely.
      try {
        const db = await getDb()
        const st = (db.storages || []).find(
          (s: any) => s.id === storageConfig?.id,
        )
        if (!st) return
        const stAddition =
          typeof st.addition === "string"
            ? JSON.parse(st.addition || "{}")
            : st.addition || {}
        stAddition.access_token = tokens.access_token
        stAddition.refresh_token = tokens.refresh_token
        st.addition = JSON.stringify(normalizeBaiduAddition(stAddition))
        await saveDb(db)
      } catch (e) {
        console.warn("[baidu_netdisk] failed to persist token:", e)
      }
    })
    await driver.init?.()
  } else if (
    normDriver === "115open" ||
    normDriver === "115" ||
    normDriver === "115pan"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new Pan115Driver(addition, async (tokens) => {
      // 持久化刷新后的 access_token / refresh_token，避免冷启动重复刷新
      try {
        const db = await getDb()
        const st = (db.storages || []).find(
          (s: any) => s.id === storageConfig?.id,
        )
        if (!st) return
        const stAddition =
          typeof st.addition === "string"
            ? JSON.parse(st.addition || "{}")
            : st.addition || {}
        stAddition.access_token = tokens.access_token
        stAddition.refresh_token = tokens.refresh_token
        st.addition = JSON.stringify(stAddition)
        await saveDb(db)
      } catch (e) {
        console.warn("[115open] failed to persist token:", e)
      }
    })
    await driver.init?.()
  } else if (
    normDriver === "github" ||
    normDriver === "githubapi" ||
    normDriver === "github_api"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new GithubDriver(addition)
    await driver.init?.()
  } else if (normDriver === "thunderexpert") {
    const addition = parseAddition(storageConfig)
    driver = new ThunderExpertDriver(addition, async (tokens) => {
      try {
        const db = await getDb()
        const st = (db.storages || []).find(
          (s: any) => s.id === storageConfig?.id,
        )
        if (!st) return
        const stAddition =
          typeof st.addition === "string"
            ? JSON.parse(st.addition || "{}")
            : st.addition || {}
        if (tokens.refresh_token)
          stAddition.refresh_token = tokens.refresh_token
        if (tokens.captcha_token)
          stAddition.captcha_token = tokens.captcha_token
        if (tokens.device_id) stAddition.device_id = tokens.device_id
        st.addition = JSON.stringify(stAddition)
        await saveDb(db)
      } catch (e) {
        console.warn("[thunderexpert] failed to persist token:", e)
      }
    })
    await driver.init?.()
  } else if (normDriver === "thunder" || normDriver === "xunlei") {
    const addition = parseAddition(storageConfig)
    driver = new ThunderDriver(addition, async (tokens) => {
      try {
        const db = await getDb()
        const st = (db.storages || []).find(
          (s: any) => s.id === storageConfig?.id,
        )
        if (!st) return
        const stAddition =
          typeof st.addition === "string"
            ? JSON.parse(st.addition || "{}")
            : st.addition || {}
        if (tokens.refresh_token)
          stAddition.refresh_token = tokens.refresh_token
        if (tokens.captcha_token)
          stAddition.captcha_token = tokens.captcha_token
        if (tokens.device_id) stAddition.device_id = tokens.device_id
        st.addition = JSON.stringify(stAddition)
        await saveDb(db)
      } catch (e) {
        console.warn("[thunder] failed to persist token:", e)
      }
    })
    await driver.init?.()
  } else if (
    normDriver === "189" ||
    normDriver === "189cloud" ||
    normDriver === "cloud189" ||
    normDriver === "ctyun" ||
    normDriver === "189pan"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new Cloud189Driver(addition)
    await driver.init?.()
  } else if (
    normDriver === "lanzou" ||
    normDriver === "lanzoupan" ||
    normDriver === "ilanzou" ||
    normDriver === "lanzoui" ||
    normDriver === "lanzous"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new LanzouDriver(addition, async (cookie) => {
      try {
        const db = await getDb()
        const st = (db.storages || []).find(
          (s: any) => s.id === storageConfig?.id,
        )
        if (!st) return
        const stAddition =
          typeof st.addition === "string"
            ? JSON.parse(st.addition || "{}")
            : st.addition || {}
        stAddition.cookie = cookie
        st.addition = JSON.stringify(stAddition)
        await saveDb(db)
      } catch (e) {
        console.warn("[Lanzou] failed to persist cookie:", e)
      }
    })
    await driver.init?.()
  } else if (
    normDriver === "webdav" ||
    normDriver === "webdavshare" ||
    normDriver === "dav"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new WebdavDriver(addition)
    await driver.init?.()
  } else if (
    normDriver === "neteasemusic" ||
    normDriver === "netease" ||
    normDriver === "neteasecloud" ||
    normDriver === "cloudmusic"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new NeteaseMusicDriver(addition)
    await driver.init?.()
  } else if (normDriver === "pikpak") {
    const addition = parseAddition(storageConfig)
    driver = new PikPakDriver(addition)
    await driver.init?.()
  } else if (normDriver === "seafile") {
    const addition = parseAddition(storageConfig)
    driver = new SeafileDriver(addition)
    await driver.init?.()
  } else if (normDriver === "uss" || normDriver === "upyun") {
    const addition = parseAddition(storageConfig)
    driver = new UssDriver(addition)
    await driver.init?.()
  } else if (normDriver === "teambition") {
    const addition = parseAddition(storageConfig)
    driver = new TeambitionDriver(addition)
    await driver.init?.()
  } else if (normDriver === "mediatrack" || normDriver === "fenmiao") {
    const addition = parseAddition(storageConfig)
    driver = new MediaTrackDriver(addition)
    await driver.init?.()
  } else if (normDriver === "yandexdisk" || normDriver === "yandex") {
    const addition = parseAddition(storageConfig)
    driver = new YandexDiskDriver(addition)
    await driver.init?.()
  } else if (normDriver === "terabox") {
    const addition = parseAddition(storageConfig)
    driver = new TeraboxDriver(addition)
    await driver.init?.()
  } else if (
    normDriver === "uc" ||
    normDriver === "ucdrive" ||
    normDriver === "ucpan"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new UcDriver(addition)
    await driver.init?.()
  } else if (
    normDriver === "139" ||
    normDriver === "139yun" ||
    normDriver === "139cloud" ||
    normDriver === "mcloud" ||
    normDriver === "caiyun"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new Cloud139Driver(addition)
    await driver.init?.()
  } else if (normDriver === "mediafire") {
    const addition = parseAddition(storageConfig)
    driver = new MediaFireDriver(addition)
    await driver.init?.()
  } else if (
    normDriver === "alistv3" ||
    normDriver === "alist" ||
    normDriver === "alistv2"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new AListV3Driver(addition)
    await driver.init?.()
  } else if (normDriver === "openlistshare" || normDriver === "alistshare") {
    const addition = parseAddition(storageConfig)
    driver = new OpenListShareDriver(addition)
    await driver.init?.()
  } else if (normDriver === "misskey") {
    const addition = parseAddition(storageConfig)
    driver = new MisskeyDriver(addition)
    await driver.init?.()
  } else if (normDriver === "emby") {
    const addition = parseAddition(storageConfig)
    driver = new EmbyDriver(addition, makeCredentialsPersister(storageConfig))
    await driver.init?.()
  } else if (
    normDriver === "wopan" ||
    normDriver === "unicom" ||
    normDriver === "wopanunicom"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new WopanDriver(addition, makeTokenPersister(storageConfig))
    await driver.init?.()
  } else if (normDriver === "kodbox") {
    const addition = parseAddition(storageConfig)
    driver = new KodBoxDriver(addition)
    await driver.init?.()
  } else if (
    normDriver === "cnbreleases" ||
    normDriver === "cnb" ||
    normDriver === "cnbrelease"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new CnbReleasesDriver(addition)
    await driver.init?.()
  } else if (normDriver === "aliyundriveshare") {
    const addition = parseAddition(storageConfig)
    driver = new AliyundriveShareDriver(
      addition,
      makeTokenPersister(storageConfig),
    )
    await driver.init?.()
  } else if (
    normDriver === "githubreleases" ||
    normDriver === "githubrelease"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new GithubReleasesDriver(addition)
    await driver.init?.()
  } else if (normDriver === "googlephoto" || normDriver === "googlephotos") {
    const addition = parseAddition(storageConfig)
    driver = new GooglePhotoDriver(addition)
    await driver.init?.()
  } else if (normDriver === "dropbox") {
    const addition = parseAddition(storageConfig)
    driver = new DropboxDriver(addition, makeTokenPersister(storageConfig))
    await driver.init?.()
  } else if (normDriver === "febbox") {
    const addition = parseAddition(storageConfig)
    driver = new FebBoxDriver(addition, makeTokenObjectPersister(storageConfig))
    await driver.init?.()
  } else if (normDriver === "pikpakshare" || normDriver === "pikpaksharing") {
    const addition = parseAddition(storageConfig)
    driver = new PikPakShareDriver(addition)
    await driver.init?.()
  } else if (normDriver === "lenovonasshare" || normDriver === "lenovonas") {
    const addition = parseAddition(storageConfig)
    driver = new LenovoNasShareDriver(addition)
    await driver.init?.()
  } else if (normDriver === "cloudflareimgbed" || normDriver === "cfimgbed") {
    const addition = parseAddition(storageConfig)
    driver = new CloudflareImgBedDriver(addition)
    await driver.init?.()
  } else if (normDriver === "alidoc" || normDriver === "dingtalkdoc") {
    const addition = parseAddition(storageConfig)
    driver = new AliDocDriver(addition)
    await driver.init?.()
  } else if (normDriver === "cloudreve" || normDriver === "cloudrevev3") {
    const addition = parseAddition(storageConfig)
    driver = new CloudreveDriver(addition, makeCookiePersister(storageConfig))
    await driver.init?.()
  } else if (normDriver === "cloudrevev4" || normDriver === "cloudrevepro") {
    const addition = parseAddition(storageConfig)
    driver = new CloudreveV4Driver(
      addition,
      makeTokenObjectPersister(storageConfig, [
        "access_token",
        "refresh_token",
        "access_expires",
        "refresh_expires",
      ]),
    )
    await driver.init?.()
  } else if (
    normDriver === "chaoxing" ||
    normDriver === "chaoxinggroupdrive" ||
    normDriver === "xuexitong"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new ChaoxingDriver(addition, makeCookiePersister(storageConfig))
    await driver.init?.()
  } else if (normDriver === "bunnystorage" || normDriver === "bunny") {
    const addition = parseAddition(storageConfig)
    const mountPath =
      "/" +
      String(storageConfig?.mount_path || "")
        .split("/")
        .filter(Boolean)
        .join("/")
    driver = new BunnyStorageDriver(addition, mountPath)
    await driver.init?.()
  } else if (
    normDriver === "onedrivesharelink" ||
    normDriver === "onedriveshare"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new OnedriveSharelinkDriver(addition)
    await driver.init?.()
  } else if (normDriver === "teldrive") {
    const addition = parseAddition(storageConfig)
    driver = new TeldriveDriver(addition)
    await driver.init?.()
  } else if (
    normDriver === "123share" ||
    normDriver === "123panshare" ||
    normDriver === "123panlink"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new Pan123ShareDriver(addition)
    await driver.init?.()
  } else if (normDriver === "degoo") {
    const addition = parseAddition(storageConfig)
    driver = new DegooDriver(addition, makeDegooStatePersister(storageConfig))
    await driver.init?.()
  } else if (normDriver === "wps" || normDriver === "kdocs") {
    const addition = parseAddition(storageConfig)
    driver = new WpsDriver(addition)
    await driver.init?.()
  } else if (
    normDriver === "guangyapan" ||
    normDriver === "gsp" ||
    normDriver === "lightspeedpan"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new GuangYaPanDriver(addition)
    await driver.init?.()
  } else if (normDriver === "doubao" || normDriver === "doubaoDrive") {
    const addition = parseAddition(storageConfig)
    driver = new DoubaoDriver(addition)
    await driver.init?.()
  }
  // ── Ported HTTP drivers (from OpenList-Worker) ─────────────────────────────
  else if (normDriver === "quarkopen" || normDriver === "quarkoa") {
    driver = new DriverQuarkOpen(parseAddition(storageConfig))
    await driver.init?.()
  } else if (normDriver === "quarktv" || normDriver === "uctv") {
    driver = new DriverQuarkUcTv(parseAddition(storageConfig))
    await driver.init?.()
  } else if (normDriver === "115share" || normDriver === "115sharelink") {
    const addition = parseAddition(storageConfig)
    driver = new Pan115ShareDriver(addition)
    await driver.init?.()
  } else if (normDriver === "123open" || normDriver === "123cloudopen") {
    driver = new Driver123Open(parseAddition(storageConfig))
    await driver.init?.()
  } else if (
    normDriver === "189tv" ||
    normDriver === "cloud189tv" ||
    normDriver === "189tvcloud"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new Driver189TV(addition, async (accessToken: string) => {
      try {
        const db = await getDb()
        const st = (db.storages || []).find(
          (s: any) => s.id === storageConfig?.id,
        )
        if (!st) return
        const stAddition =
          typeof st.addition === "string"
            ? JSON.parse(st.addition || "{}")
            : st.addition || {}
        stAddition.access_token = accessToken
        st.addition = JSON.stringify(stAddition)
        await saveDb(db)
      } catch (e) {
        console.warn("[189TV] failed to persist access_token:", e)
      }
    })
    await driver.init?.()
  } else if (normDriver === "baiduphoto" || normDriver === "baiduphotos") {
    driver = new DriverBaiduPhoto(parseAddition(storageConfig))
    await driver.init?.()
  } else if (
    normDriver === "halalcloudopen" ||
    normDriver === "halalcloudopenapi"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new DriverHalalCloudOpen(
      addition,
      async (refreshToken: string) => {
        try {
          const db = await getDb()
          const st = (db.storages || []).find(
            (s: any) => s.id === storageConfig?.id,
          )
          if (!st) return
          const stAddition =
            typeof st.addition === "string"
              ? JSON.parse(st.addition || "{}")
              : st.addition || {}
          stAddition.refresh_token = refreshToken
          st.addition = JSON.stringify(stAddition)
          await saveDb(db)
        } catch (e) {
          console.warn("[HalalCloud] failed to persist refresh_token:", e)
        }
      },
    )
    await driver.init?.()
  } else if (normDriver === "ipfs" || normDriver === "ipfsapi") {
    driver = new DriverIpfs(parseAddition(storageConfig))
    await driver.init?.()
  } else if (normDriver === "mega" || normDriver === "meganz") {
    driver = new MegaDriver(parseAddition(storageConfig))
    await driver.init?.()
  } else if (
    normDriver === "mopan" ||
    normDriver === "mobilecloud" ||
    normDriver === "cmcc" ||
    normDriver === "chinamobile"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new MoPanDriver(addition, async (deviceInfo, token) => {
      try {
        const db = await getDb()
        const st = (db.storages || []).find(
          (s: any) => s.id === storageConfig?.id,
        )
        if (!st) return
        const stAddition =
          typeof st.addition === "string"
            ? JSON.parse(st.addition || "{}")
            : st.addition || {}
        stAddition.device_info = deviceInfo
        const cleanToken = String(token).replace(/^Bearer\s+/i, "")
        stAddition.token = cleanToken
        st.addition = JSON.stringify(stAddition)
        await saveDb(db)
      } catch (e) {
        console.warn("[MoPan] failed to persist tokens:", e)
      }
    })
    await driver.init?.()
  } else if (normDriver === "openlist") {
    driver = new DriverOpenlist(parseAddition(storageConfig))
    await driver.init?.()
  } else if (normDriver === "r2binding" || normDriver === "r2bind") {
    driver = new R2BindingDriver(parseAddition(storageConfig))
    await driver.init?.()
  } else if (
    normDriver === "s3" ||
    normDriver === "doge" ||
    normDriver === "minio" ||
    normDriver === "ceph" ||
    normDriver === "aws" ||
    normDriver === "r2" ||
    normDriver === "b2" ||
    normDriver === "cos" ||
    normDriver === "oss" ||
    normDriver === "kodo"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new S3Driver(addition, storageConfig?.driver || "S3")
    await driver.init?.()
  } else if (
    normDriver === "weiyun" ||
    normDriver === "tencentweiyun" ||
    normDriver === "txweiyun"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new WeiyunDriver(addition, async (cookie) => {
      try {
        const db = await getDb()
        const st = (db.storages || []).find(
          (s: any) => s.id === storageConfig?.id,
        )
        if (!st) return
        const stAddition =
          typeof st.addition === "string"
            ? JSON.parse(st.addition || "{}")
            : st.addition || {}
        stAddition.cookies = cookie
        st.addition = JSON.stringify(normalizeWeiyunAddition(stAddition))
        await saveDb(db)
      } catch (e) {
        console.warn("[WeiYun] failed to persist cookies:", e)
      }
    })
    await driver.init?.()
  } else if (
    normDriver === "azureblob" ||
    normDriver === "azure" ||
    normDriver === "azblob"
  ) {
    const addition = parseAddition(storageConfig)
    driver = new AzureBlobDriver(addition)
    await driver.init?.()
  } else {
    throw new Error(
      "failed get driver: unsupported driver '" + driverName + "'",
    )
  }

  driverCache.set(cacheKey, driver)
  return driver
}

export interface StorageRequestContext {
  waitUntil?: (promise: Promise<unknown>) => void
}

const cookiePersistenceCache = new Map<string, Promise<void>>()

function isCloud189Driver(driverName: string): boolean {
  const normDriver = (driverName || "").toLowerCase().replace(/[^a-z0-9]/g, "")
  return (
    normDriver === "189" ||
    normDriver === "189cloud" ||
    normDriver === "cloud189" ||
    normDriver === "ctyun" ||
    normDriver === "189pan"
  )
}

export async function scheduleStoragePersistence(
  waitUntil: StorageRequestContext["waitUntil"],
  persistence: Promise<unknown>,
): Promise<void> {
  if (waitUntil) {
    try {
      waitUntil(persistence)
      return
    } catch {
      // Fall back to awaiting when the execution context is unavailable.
    }
  }
  await persistence
}

async function persistStorageCookie(
  storageConfig: any,
  cookie: string,
): Promise<void> {
  const storageId = String(storageConfig?.id || "")
  if (!storageId) return

  const previous = cookiePersistenceCache.get(storageId)
  const task = (previous || Promise.resolve())
    .catch(() => {})
    .then(async () => {
      const db = await getDb()
      const st = (db.storages || []).find(
        (candidate: any) => String(candidate.id) === storageId,
      )
      if (!st) return

      const stAddition =
        typeof st.addition === "string"
          ? JSON.parse(st.addition || "{}")
          : st.addition || {}
      stAddition.cookie = cookie
      st.addition = JSON.stringify(stAddition)
      if (String(storageConfig?.id) === storageId) {
        storageConfig.addition = st.addition
      }
      await saveDb(db)
    })

  cookiePersistenceCache.set(storageId, task)
  try {
    await task
  } finally {
    if (cookiePersistenceCache.get(storageId) === task) {
      cookiePersistenceCache.delete(storageId)
    }
  }
}

/**
 * One-shot flush of driver state that was refreshed during a request
 * (e.g. 189Cloud Set-Cookie). The driver keeps the live cookie in memory;
 * here it is persisted outside the request's critical path when a
 * `waitUntil` execution context is available.
 */
export async function flushPendingDriverState(
  driverName: string,
  storageConfig: any,
  driver: StorageDriver,
  requestContext?: StorageRequestContext,
): Promise<void> {
  if (!isCloud189Driver(driverName)) return

  const consumePendingCookie = (
    driver as StorageDriver & {
      consumePendingCookie?: () => string | null
    }
  ).consumePendingCookie
  const cookie = consumePendingCookie?.call(driver)
  if (!cookie) return

  const persistence = persistStorageCookie(storageConfig, cookie).catch((e) => {
    console.warn("[189Cloud] failed to persist cookie:", e)
  })
  await scheduleStoragePersistence(requestContext?.waitUntil, persistence)
}

export async function listItems(
  virtualPath: string,
): Promise<{ content: FileItem[]; provider: string }> {
  const resolved = await resolvePath(virtualPath)
  let items: FileItem[] = []
  let driverName = "Virtual"

  if (resolved.storage) {
    const storageConfig = resolved.storage
    driverName = storageConfig.driver
    // 只缓存 driver.list 的原始结果；挂载点合并、类型补齐仍在下面按请求实时
    // 完成，返回结构与分页语义（在 fs.ts）保持不变。
    const cacheRequest = storageListingCacheRequest(
      storageConfig,
      resolved.physical!,
    )
    const ttlMs = storageListingTtlMs(storageConfig)
    const cached = readListingCache(cacheRequest, ttlMs)
    if (cached) {
      items = cached
    } else {
      const driver = await getDriver(driverName, storageConfig)
      try {
        // Get raw items from driver
        items = await driver.list(virtualPath, resolved.physical!)
      } finally {
        await flushPendingDriverState(driverName, storageConfig, driver)
      }
      if (ttlMs > 0) writeListingCache(cacheRequest, items)
    }
  } else if (!resolved.isVirtual) {
    throw new Error("failed get storage: storage not found")
  }

  // Merge virtual child storage mounts if we are listing a directory that contains mount points
  const db = await getDb()
  const activeStorages = (db.storages || []).filter((s: any) => !s.disabled)
  const cleanListedPath = resolved.cleanPath

  activeStorages.forEach((s: any) => {
    const mount =
      "/" + (s.mount_path || "").split("/").filter(Boolean).join("/")
    if (mount === cleanListedPath || mount === "/") return

    const prefix = cleanListedPath === "/" ? "/" : cleanListedPath + "/"
    if (mount.startsWith(prefix)) {
      const name = mount.slice(prefix.length).split("/").filter(Boolean)[0]
      if (name && !items.some((f) => f.name === name)) {
        items.push({
          name,
          size: 0,
          is_dir: true,
          modified: s.modified || new Date().toISOString(),
          sign: "",
          type: 1,
        })
      }
    }
  })

  // Ensure all items have calculated types
  items.forEach((item) => {
    if (!item.type) {
      item.type = calcFileType(item.name, item.is_dir)
    }
  })

  return { content: items, provider: driverName }
}

export async function getItem(
  virtualPath: string,
): Promise<{ item: FileItem; provider: string; rawUrl: string }> {
  const resolved = await resolvePath(virtualPath)
  if (resolved.isVirtual) {
    const name = resolved.cleanPath.split("/").filter(Boolean).pop() || "root"
    return {
      item: {
        name,
        size: 0,
        is_dir: true,
        modified: new Date().toISOString(),
        sign: "",
        type: 1,
      },
      provider: "Virtual",
      rawUrl: "",
    }
  }

  // 挂载点根目录永远是目录：对象存储类驱动（R2/S3/Azure/USS…）没有"目录对象"，
  // 对根路径调用 get() 会 head 一个空 key 然后抛 "object not found"。
  // 这是一个跨驱动的契约问题，在存储层统一处理，而不是逐个驱动打补丁。
  if (resolved.relative === "/" || resolved.relative === "") {
    const name = resolved.cleanPath.split("/").filter(Boolean).pop() || "/"
    return {
      item: {
        name,
        size: 0,
        is_dir: true,
        modified: new Date().toISOString(),
        sign: "",
        type: 1,
      },
      provider: resolved.storage?.driver || "",
      rawUrl: "",
    }
  }

  const driverName = resolved.storage ? resolved.storage.driver : "Local"
  const driver = await getDriver(driverName, resolved.storage)
  let item: FileItem
  try {
    item = await driver.get(virtualPath, resolved.physical!)
  } finally {
    await flushPendingDriverState(driverName, resolved.storage, driver)
  }
  if (!item.type) {
    item.type = calcFileType(item.name, item.is_dir)
  }
  return {
    item,
    provider: driverName,
    rawUrl: `/api/p${virtualPath.startsWith("/") ? "" : "/"}${virtualPath}`,
  }
}

export async function makeDirectory(virtualPath: string): Promise<void> {
  const resolved = await resolvePath(virtualPath)
  if (resolved.isVirtual) {
    throw new Error("failed get storage: storage not found")
  }
  const driver = await getDriver(resolved.storage!.driver, resolved.storage)
  try {
    await driver.mkdir(virtualPath, resolved.physical!)
  } finally {
    await flushPendingDriverState(
      resolved.storage!.driver,
      resolved.storage,
      driver,
    )
  }
  // 新目录出现在父目录的列表里
  invalidatePhysicalListing(
    resolved.storage,
    physicalParentOf(resolved.physical, resolved.relative),
  )
}

export async function renameItem(
  virtualPath: string,
  newName: string,
): Promise<void> {
  const resolved = await resolvePath(virtualPath)
  if (resolved.isVirtual) {
    throw new Error("failed get storage: storage not found")
  }
  const driver = await getDriver(resolved.storage!.driver, resolved.storage)
  try {
    await driver.rename(virtualPath, resolved.physical!, newName)
  } finally {
    await flushPendingDriverState(
      resolved.storage!.driver,
      resolved.storage,
      driver,
    )
  }
  const parentPhysical = physicalParentOf(resolved.physical, resolved.relative)
  // 父目录列表改名了；旧路径子树作废（否则同路径重建后会读到旧内容）；
  // 新路径沿途的目录与子树同理（newName 可能带子路径）。
  invalidatePhysicalListing(resolved.storage, parentPhysical)
  invalidatePhysicalListing(resolved.storage, resolved.physical, true)
  invalidateNamedTarget(resolved.storage, parentPhysical, newName)
}

export async function removeItems(dir: string, names: string[]): Promise<void> {
  // Drivers expect the physical path of the DIRECTORY containing `names`
  // (they join `physical + name` themselves), so resolve `dir` — not each
  // item. Resolving the item would double-append the name and silently
  // no-op with force:true deletes.
  const dirResolved = await resolvePath(dir)
  if (dirResolved.isVirtual) {
    throw new Error("failed get storage: storage not found")
  }
  const driver = await getDriver(
    dirResolved.storage!.driver,
    dirResolved.storage,
  )
  try {
    await driver.remove(dir, dirResolved.physical!, names)
  } finally {
    await flushPendingDriverState(
      dirResolved.storage!.driver,
      dirResolved.storage,
      driver,
    )
  }
  invalidateAfterDirectoryWrite(dirResolved, names)
}

export async function moveItems(
  srcDir: string,
  dstDir: string,
  names: string[],
): Promise<void> {
  // Resolve the source/destination DIRECTORIES: drivers join
  // `physical + name` internally, so passing item paths would double-append.
  const srcDirResolved = await resolvePath(srcDir)
  const dstDirResolved = await resolvePath(dstDir)
  if (srcDirResolved.isVirtual || dstDirResolved.isVirtual) {
    throw new Error("failed get storage: storage not found")
  }

  const driver = await getDriver(
    srcDirResolved.storage!.driver,
    srcDirResolved.storage,
  )
  try {
    await driver.move(
      srcDir,
      dstDir,
      names,
      srcDirResolved.physical!,
      dstDirResolved.physical!,
    )
  } finally {
    await flushPendingDriverState(
      srcDirResolved.storage!.driver,
      srcDirResolved.storage,
      driver,
    )
  }
  // 源目录少了几项、目标目录多了几项；两端可能属于不同存储。
  invalidateAfterDirectoryWrite(srcDirResolved, names)
  invalidateAfterDirectoryWrite(dstDirResolved, names)
}

export async function copyItems(
  srcDir: string,
  dstDir: string,
  names: string[],
): Promise<void> {
  // Resolve the source/destination DIRECTORIES (see moveItems).
  const srcDirResolved = await resolvePath(srcDir)
  const dstDirResolved = await resolvePath(dstDir)
  if (srcDirResolved.isVirtual || dstDirResolved.isVirtual) {
    throw new Error("failed get storage: storage not found")
  }

  const driver = await getDriver(
    srcDirResolved.storage!.driver,
    srcDirResolved.storage,
  )
  try {
    await driver.copy(
      srcDir,
      dstDir,
      names,
      srcDirResolved.physical!,
      dstDirResolved.physical!,
    )
  } finally {
    await flushPendingDriverState(
      srcDirResolved.storage!.driver,
      srcDirResolved.storage,
      driver,
    )
  }
  // 源目录不变，只失效目标端。
  invalidateAfterDirectoryWrite(dstDirResolved, names)
}

export async function putItem(
  virtualPath: string,
  content: Buffer,
): Promise<void> {
  const resolved = await resolvePath(virtualPath)
  if (resolved.isVirtual) {
    throw new Error("failed get storage: storage not found")
  }
  const driver = await getDriver(resolved.storage!.driver, resolved.storage)
  try {
    await driver.put(virtualPath, resolved.physical!, content)
  } finally {
    await flushPendingDriverState(
      resolved.storage!.driver,
      resolved.storage,
      driver,
    )
  }
  // 文件创建 / 覆盖：父目录列表变化
  invalidatePhysicalListing(
    resolved.storage,
    physicalParentOf(resolved.physical, resolved.relative),
  )
}

/**
 * Driver-specific extended operations (e.g. Aliyun video preview).
 * Dispatches to the driver's optional `other(method, params)` hook.
 */
export async function otherOperation(
  virtualPath: string,
  method: string,
  params: any = {},
): Promise<any> {
  const resolved = await resolvePath(virtualPath)
  if (resolved.isVirtual) {
    throw new Error("failed get storage: storage not found")
  }
  const driver = await getDriver(resolved.storage!.driver, resolved.storage)
  const other = (driver as any).other
  if (typeof other !== "function") {
    throw new Error(
      `driver '${resolved.storage.driver}' does not support other method '${method}'`,
    )
  }
  return other.call(driver, method, {
    ...params,
    path: virtualPath,
    physicalPath: resolved.physical,
  })
}

function joinVirtualPath(dir: string, name: string): string {
  const base =
    "/" +
    String(dir || "/")
      .split("/")
      .filter(Boolean)
      .join("/")
  const cleanName = String(name || "")
    .split("/")
    .filter(Boolean)
    .join("/")
  if (!cleanName) return base || "/"
  return (base === "/" ? "/" : base + "/") + cleanName
}

/**
 * Batch rename objects under src_dir.
 * `renameObjects`: [{ src_name, new_name }] (frontend RenameObj shape).
 * Each item is attempted independently; failures are collected and reported
 * together so one bad item does not abort the whole batch.
 * Cache invalidation is inherited from renameItem (per item, after success).
 */
export async function batchRenameItems(
  srcDir: string,
  renameObjects: Array<{ src_name: string; new_name: string }>,
): Promise<{ renamed: number; errors: string[] }> {
  const objects = Array.isArray(renameObjects) ? renameObjects : []
  const errors: string[] = []
  let renamed = 0
  for (const obj of objects) {
    const srcName = obj?.src_name
    const newName = obj?.new_name
    if (!srcName || !newName) {
      errors.push(`Invalid rename object: ${JSON.stringify(obj)}`)
      continue
    }
    try {
      await renameItem(joinVirtualPath(srcDir, srcName), newName)
      renamed++
    } catch (e: any) {
      errors.push(`"${srcName}" -> "${newName}": ${e?.message || e}`)
    }
  }
  return { renamed, errors }
}

/**
 * Recursively remove empty directories under srcDir (bottom-up, so nested
 * empty folders collapse fully). The requested srcDir itself is kept, and
 * storage mount points are never removed. Bounded by MAX_VISITED / MAX_DEPTH
 * to avoid runaway traversal on large trees.
 * Each removal goes through removeItems, so the re-list below always sees a
 * fresh directory (listing cache invalidated by the write itself).
 */
export async function removeEmptyDirectories(srcDir: string): Promise<number> {
  const MAX_VISITED = 2000
  const MAX_DEPTH = 50
  const root =
    "/" +
      String(srcDir || "/")
        .split("/")
        .filter(Boolean)
        .join("/") || "/"
  let visited = 0
  let removed = 0

  async function isMountPoint(dir: string): Promise<boolean> {
    try {
      const db = await getDb()
      const cleanDir =
        "/" + String(dir).split("/").filter(Boolean).join("/") || "/"
      return (db.storages || []).some((s: any) => {
        if (s.disabled) return false
        const mount =
          "/" + (s.mount_path || "").split("/").filter(Boolean).join("/")
        return mount === cleanDir
      })
    } catch {
      return true // be conservative: treat as mount when db is unavailable
    }
  }

  async function walk(dir: string, depth: number): Promise<void> {
    if (visited >= MAX_VISITED || depth > MAX_DEPTH) return
    visited++

    let items: any[]
    try {
      const res = await listItems(dir)
      items = res.content || []
    } catch {
      return // unlistable directory — treat as non-empty
    }

    // Recurse first (bottom-up)
    for (const item of items) {
      if (item.is_dir) {
        await walk(joinVirtualPath(dir, item.name), depth + 1)
      }
    }

    // Remove this directory only if it is a descendant of the requested root
    if (dir === root) return
    if (await isMountPoint(dir)) return

    try {
      const res = await listItems(dir)
      if ((res.content || []).length === 0) {
        const segments = dir.split("/").filter(Boolean)
        const name = segments.pop() || ""
        if (!name) return
        const parent = "/" + segments.join("/") || "/"
        await removeItems(parent, [name])
        removed++
      }
    } catch {
      // skip directories we cannot re-list
    }
  }

  await walk(root, 0)
  return removed
}
