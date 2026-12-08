import {
  Center,
  FormControl,
  FormHelperText,
  FormLabel,
  Input,
  Select,
  Switch as HopeSwitch,
  Textarea,
} from "@hope-ui/solid"
import { Match, Show, Switch } from "solid-js"
import type { Accessor } from "solid-js"
import { useT } from "~/hooks"
import { DriverItem, Type } from "~/types"
import { SelectOptions } from "~/components"

export type ItemProps = DriverItem & {
  readonly?: boolean
  full_name_path?: string
  options_prefix?: string
  driver?: string
} & (
    | {
        type: Type.Bool
        onChange?: (value: boolean) => void
        value: boolean | Accessor<boolean>
      }
    | {
        type: Type.Number
        onChange?: (value: number) => void
        value: number | Accessor<number>
      }
    | {
        type: Type.Float
        onChange?: (value: number) => void
        value: number | Accessor<number>
      }
    | {
        type: Type.String | Type.Text
        onChange?: (value: string) => void
        value: string | Accessor<string>
      }
    | {
        type: Type.Select
        searchable?: boolean
        onChange?: (value: string) => void
        value: string | Accessor<string>
      }
  )

/**
 * 字段说明文案完全由前端词典提供：key = `drivers.fields.<driver>.<field>`。
 * 后端 meta 的 `help` 只作为内部对照（便于核对驱动语义），不参与渲染；
 * 词典缺失时显示显式提示，绝不回退后端英文原文。
 *
 * 公共字段（`driver === "common"`）走存储级命名空间 `storages.common.<field>-tips`；
 * 若将来在 `drivers.fields.common.<field>` 下补词条，会按优先级自动覆盖前者。
 *
 * 词条与后端下发 help 的一一对应关系（meta 驱动 160 条 + admin.ts 内联配置 38 条 = 198 条，
 * 两语言各 198 条 + `__missing__`）可用下面的命令核对（仓库根目录执行，期望缺失/孤儿/漂移均为 0）：
 *
 *   npx tsx -e 'import{readFileSync,readdirSync}from"node:fs";import{pathToFileURL}from"node:url";(async()=>{const R="src/backend/drivers",rows=[],metaSet=new Set();for(const d of readdirSync(R,{withFileTypes:true})){if(!d.isDirectory())continue;try{const m=await import(pathToFileURL(R+"/"+d.name+"/meta.ts").href);for(const c of Object.values(m)){if(!c||!Array.isArray(c.common)||!Array.isArray(c.additional))continue;for(const f of[...c.common,...c.additional]){rows.push([c.name,f.name,String(f.help??"")]);metaSet.add(c.name+"."+f.name)}}}catch{}}const src=readFileSync("src/backend/server/admin.ts","utf8"),a=src.indexOf("const COMMON_FIELDS = ["),b=src.indexOf("...portedDriverConfigs,",a),inline=new Function(src.slice(a,b).replace("const driverConfigs: Record<string, any> = {","const driverConfigs = {")+"};return driverConfigs")();for(const[k,c]of Object.entries(inline))for(const f of[...(c.common||[]),...(c.additional||[])])rows.push([k,f.name,String(f.help??"")]);const need=rows.filter(r=>r[2].trim()&&!/^(1|true|false)$/.test(r[2].trim())),L=p=>JSON.parse(readFileSync(p,"utf8")).fields,zh=L("src/lang/zh-CN/drivers.json"),en=L("src/lang/en/drivers.json"),cnt=t=>Object.keys(t).filter(k=>k!=="__missing__").reduce((n,k)=>n+Object.keys(t[k]).length,0),missing=need.filter(r=>!zh[r[0]]?.[r[1]]||!en[r[0]]?.[r[1]]),orphans=[];for(const d of Object.keys(zh))if(d!=="__missing__")for(const f of Object.keys(zh[d]))if(!need.some(r=>r[0]===d&&r[1]===f))orphans.push(d+"."+f);const drift=need.filter(r=>!/[\u4e00-\u9fff]/.test(r[2])&&en[r[0]][r[1]]!==r[2]);console.log({fields:rows.length,renderedHelp:need.length,metaHelp:need.filter(r=>metaSet.has(r[0]+"."+r[1])).length,zhKeys:cnt(zh),enKeys:cnt(en),missing:missing.length,orphans:orphans.length,enDrift:drift.length});if(missing.length||orphans.length||drift.length||cnt(zh)!==need.length||cnt(en)!==need.length)process.exit(1)})()'
 *
 * 期望输出：{ fields: 621, renderedHelp: 198, metaHelp: 160, zhKeys: 198, enKeys: 198,
 *            missing: 0, orphans: 0, enDrift: 0 }
 */

/** 词条缺失哨兵：用于区分“词条不存在”与“词条内容为空”。 */
const KEY_MISSING = "\u0000missing"

/** meta 中仅表示“必填/开启”的占位 help，不是可展示文案。 */
const PLACEHOLDER_HELPS = new Set(["1", "true", "false"])

const commonDriverLabels: Record<string, string> = {
  root_folder_path: "根目录路径",
  root_folder_id: "根目录 ID",
  region: "区域 / 版本",
  is_sharepoint: "是否为 SharePoint 站点",
  use_online_api: "使用在线 API 授权",
  api_url_address: "API 接口地址",
  client_id: "Client ID (客户端 ID)",
  client_secret: "Client Secret (客户端密钥)",
  redirect_uri: "重定向 URI",
  refresh_token: "Refresh Token (刷新令牌)",
  access_token: "Access Token (访问令牌)",
  site_id: "Site ID (站点 ID)",
  chunk_size: "分块上传大小 (MB)",
  custom_host: "自定义下载域名",
  disable_disk_usage: "禁用容量用量计算",
  enable_direct_upload: "开启客户端直传",
  endpoint: "Endpoint 端点节点",
  bucket: "Bucket 存储桶",
  access_key_id: "Access Key ID",
  secret_access_key: "Secret Access Key",
  username: "用户名",
  password: "密码",
  token: "Token 令牌",
  cookie: "Cookie 凭据",
  url: "URL 地址",
  host: "服务器主机地址",
  port: "端口号",
  remark: "备注说明",
  order: "列表显示排序",
  order_by: "默认排序字段",
  order_direction: "默认排序方向",
  limit_rate: "API 请求限速",
  page_size: "单页展示数量",
  upload_threads: "上传并发线程数",
  download_threads: "下载并发线程数",
  show_hidden: "显示隐藏文件",
  directory_size: "统计目录容量",
}

const Item = (props: ItemProps) => {
  const t = useT()
  const getVal = <T,>(v: T | Accessor<T>) =>
    (typeof v === "function" ? (v as Accessor<T>)() : v) as T

  const getLabel = () => {
    const key =
      (props.full_name_path ?? props.driver === "common")
        ? `storages.common.${props.name}`
        : `drivers.${props.driver}.${props.name}`
    const translated = t(key)
    if (
      translated &&
      translated !== key &&
      !translated.startsWith("drivers.") &&
      !translated.startsWith("storages.")
    ) {
      if (
        commonDriverLabels[props.name] &&
        /^[A-Z][a-z0-9_\s]*$/.test(translated)
      ) {
        return commonDriverLabels[props.name]
      }
      return translated
    }
    return commonDriverLabels[props.name] || props.name
  }

  const getTip = (): string => {
    if (!props.driver) return ""
    const translated = t(
      `drivers.fields.${props.driver}.${props.name}`,
      undefined,
      KEY_MISSING,
    )
    if (translated !== KEY_MISSING) return translated
    if (props.driver === "common") {
      const common = t(
        `storages.common.${props.name}-tips`,
        undefined,
        KEY_MISSING,
      )
      return common === KEY_MISSING ? "" : common
    }
    // 后端声明了 help 却没有对应词条：显式提示，禁止回退英文原文
    const metaHelp = (props.help ?? "").trim()
    if (!metaHelp || PLACEHOLDER_HELPS.has(metaHelp)) return ""
    return t("drivers.fields.__missing__", {
      driver: props.driver,
      field: props.name,
    })
  }

  return (
    <FormControl
      w="$full"
      display="flex"
      flexDirection="column"
      required={props.required}
    >
      <FormLabel for={props.name} display="flex" alignItems="center">
        {getLabel()}
      </FormLabel>
      <Switch fallback={<Center>{t("settings.unknown_type")}</Center>}>
        <Match when={props.type === Type.String}>
          <Input
            id={props.name}
            type={props.name == "password" ? "password" : "text"}
            readOnly={props.readonly}
            value={getVal(props.value as string | Accessor<string>)}
            onChange={
              props.type === Type.String
                ? (e) => props.onChange?.(e.currentTarget.value)
                : undefined
            }
          />
        </Match>
        <Match when={props.type === Type.Number}>
          <Input
            type="number"
            id={props.name}
            readOnly={props.readonly}
            value={getVal(props.value as number | Accessor<number>)}
            onInput={
              props.type === Type.Number
                ? (e) => props.onChange?.(parseInt(e.currentTarget.value))
                : undefined
            }
          />
        </Match>
        <Match when={props.type === Type.Float}>
          <Input
            type="number"
            id={props.name}
            readOnly={props.readonly}
            value={getVal(props.value as number | Accessor<number>)}
            onInput={
              props.type === Type.Float
                ? (e) => props.onChange?.(parseFloat(e.currentTarget.value))
                : undefined
            }
          />
        </Match>
        <Match when={props.type === Type.Bool}>
          <HopeSwitch
            id={props.name}
            readOnly={props.readonly}
            checked={getVal(props.value as boolean | Accessor<boolean>)}
            onChange={
              props.type === Type.Bool
                ? (e: any) => props.onChange?.(e.currentTarget.checked)
                : undefined
            }
          />
        </Match>
        <Match when={props.type === Type.Text}>
          <Textarea
            id={props.name}
            readOnly={props.readonly}
            value={getVal(props.value as string | Accessor<string>)}
            onChange={
              props.type === Type.Text
                ? (e) => props.onChange?.(e.currentTarget.value)
                : undefined
            }
          />
        </Match>
        <Match when={props.type === Type.Select}>
          <Select
            id={props.name}
            readOnly={props.readonly}
            value={getVal(props.value as string | Accessor<string>)}
            onChange={
              props.type === Type.Select
                ? (e) => props.onChange?.(e)
                : undefined
            }
          >
            <SelectOptions
              readonly={props.readonly}
              searchable={props.type === Type.Select && props.searchable}
              options={props.options.split(",").map((key) => ({
                key,
                label: t(
                  (props.options_prefix ??
                    (props.driver === "common"
                      ? `storages.common.${props.name}s`
                      : `drivers.${props.driver}.${props.name}s`)) + `.${key}`,
                ),
              }))}
            />
          </Select>
        </Match>
      </Switch>
      <Show when={getTip()}>
        <FormHelperText>{getTip()}</FormHelperText>
      </Show>
    </FormControl>
  )
}

export { Item }
