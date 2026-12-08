import {
  Center,
  FormControl,
  FormHelperText,
  FormLabel,
  Icon,
  Input,
  Select,
  SelectContent,
  SelectIcon,
  SelectListbox,
  SelectOption,
  SelectOptionIndicator,
  SelectOptionText,
  SelectPlaceholder,
  SelectTrigger,
  SelectValue,
  Switch as HopeSwitch,
  Textarea,
} from "@hope-ui/solid"
import { For, Match, Show, Switch } from "solid-js"
import { useT } from "~/hooks"
import { Flag, SettingItem, Type } from "~/types"
import { TiDelete } from "solid-icons/ti"

export type ItemProps = SettingItem & {
  onChange?: (value: string) => void
  onDelete?: () => void
  hideLabel?: boolean
  w?: string
}

/**
 * 设置项文案完全由前端词典 `settings` 命名空间提供：
 *   标题 key = `settings.<setting_key>`
 *   说明 key = `settings.<setting_key>-help`
 * 后端 `defaultDb.settings[].help`（全英文）只作为数据来源，不再参与渲染；
 * 词典缺失时显示 `settings.__missing__` 显式提示，绝不回退英文原文。
 *
 * 73 个设置项在 `src/backend/internal/model/db.ts` 的 `defaultDb.settings[].key` 中定义，
 * zh-CN / en 的 `settings.json` 各含 73 个标题 + 73 个 `-help` 说明，逐一对应。
 * 核对命令（仓库根目录执行，期望 73 / 73 / 73 / 73 且 bad 为空、退出码 0）：
 *
 *   node -e 'const fs=require("fs");const src=fs.readFileSync("src/backend/internal/model/db.ts","utf8");const a=src.indexOf("settings: ["),b=src.indexOf("\n  ],",a);const keys=src.slice(a,b).split(/\n    \{\n/).slice(1).map(x=>x.match(/key:\s*"([^"]+)"/)?.[1]);const zh=require("./src/lang/zh-CN/settings.json"),en=require("./src/lang/en/settings.json");const bad=["zh-CN","en"].flatMap(l=>{const d=l==="zh-CN"?zh:en;return [...keys.filter(k=>typeof d[k]!=="string"||typeof d[k+"-help"]!=="string").map(k=>l+":"+k),...Object.keys(d).filter(k=>k.endsWith("-help")&&!keys.includes(k.slice(0,-5))).map(k=>l+":orphan:"+k)]});console.log({setupKeys:keys.length,zhTitles:keys.filter(k=>typeof zh[k]==="string").length,zhHelp:Object.keys(zh).filter(k=>k.endsWith("-help")).length,enTitles:keys.filter(k=>typeof en[k]==="string").length,enHelp:Object.keys(en).filter(k=>k.endsWith("-help")).length,bad});if(keys.length!==73||bad.length)process.exit(1)'
 *
 * 死键 / 动态键核对由统一检查器负责：`npx tsx scripts/i18n-check.mts --strict`
 */
const helpKeyOf = (settingKey: string) => `settings.${settingKey}-help`

const Item = (props: ItemProps) => {
  const t = useT()
  return (
    <FormControl w={props.w ?? "100%"} display="flex" flexDirection="column">
      <Show when={!props.hideLabel}>
        <FormLabel for={props.key} display="flex" alignItems="center">
          {t(`settings.${props.key}`)}
          <Show when={props.flag === Flag.DEPRECATED}>
            <Icon
              ml="$2"
              as={TiDelete}
              boxSize="$5"
              color="$danger9"
              verticalAlign="middle"
              cursor="pointer"
              onClick={() => {
                props.onDelete?.()
              }}
            />
          </Show>
        </FormLabel>
      </Show>
      <Switch fallback={<Center>{t("settings_other.unknown_type")}</Center>}>
        <Match when={[Type.String, Type.Number].includes(props.type)}>
          <Input
            type={props.type === Type.Number ? "number" : ""}
            id={props.key}
            value={props.value}
            onInput={(e) => props.onChange?.(e.currentTarget.value)}
            readOnly={props.flag === Flag.READONLY}
          />
        </Match>
        <Match when={props.type === Type.Bool}>
          <HopeSwitch
            id={props.key}
            checked={props.value === "true"}
            onChange={(e: { currentTarget: HTMLInputElement }) =>
              props.onChange?.(e.currentTarget?.checked ? "true" : "false")
            }
            readOnly={props.flag === Flag.READONLY}
          />
        </Match>
        <Match when={props.type === Type.Text}>
          <Textarea
            id={props.key}
            value={props.value}
            onChange={(e) => props.onChange?.(e.currentTarget.value)}
            readOnly={props.flag === Flag.READONLY}
          />
        </Match>
        <Match when={props.type === Type.Select}>
          <Select
            id={props.key}
            value={props.value}
            onChange={(e) => props.onChange?.(e)}
            readOnly={props.flag === Flag.READONLY}
          >
            <SelectTrigger>
              <SelectPlaceholder>{t("global.choose")}</SelectPlaceholder>
              <SelectValue />
              <SelectIcon />
            </SelectTrigger>
            <SelectContent>
              <SelectListbox>
                <For each={props.options?.split(",")}>
                  {(item) => (
                    <SelectOption value={item}>
                      <SelectOptionText>
                        {t(`settings.${props.key}s.${item}`)}
                      </SelectOptionText>
                      <SelectOptionIndicator />
                    </SelectOption>
                  )}
                </For>
              </SelectListbox>
            </SelectContent>
          </Select>
        </Match>
      </Switch>
      {/* 说明文案只走词典，缺失时给出显式提示（不回退后端英文 help） */}
      <FormHelperText>
        {t(
          helpKeyOf(props.key),
          undefined,
          t("settings.__missing__", {
            key: props.key,
          }),
        )}
      </FormHelperText>
    </FormControl>
  )
}

export { Item }
