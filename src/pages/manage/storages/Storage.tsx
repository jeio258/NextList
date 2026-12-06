import {
  Badge,
  Box,
  Button,
  HStack,
  Td,
  Text,
  Tr,
  useColorModeValue,
  VStack,
  Progress,
  ProgressIndicator,
  ProgressLabel,
} from "@hope-ui/solid"
import { Show, Switch, Match } from "solid-js"
import { useFetch, useRouter, useT } from "~/hooks"
import { getMainColor } from "~/store"
import { MountDetails, PEmptyResp, PResp, Storage } from "~/types"
import {
  handleResp,
  handleRespWithNotifySuccess,
  notify,
  r,
  formatDate,
  showDiskUsage,
  usedPercentage,
  toReadableUsage,
  nearlyFull,
} from "~/utils"
import { DeletePopover } from "../common/DeletePopover"

/**
 * 与后端 src/backend/internal/op/health.ts 的 StorageHealthResult 对齐
 * （只保留前端展示需要的字段）。cached=true 表示后端直接复用了未过期的
 * 探测缓存、没有再次访问外网。
 */
export interface StorageHealthResult {
  id: number
  status: string
  message: string
  checked_at: string
  cached?: boolean
  expires_at?: string
}

interface StorageProps {
  storage: Storage
  refresh: () => void
  /** 外部（如「检测全部」）正在探测中 */
  checking?: boolean
  /** 本页周期内后端返回的探测结果，用于展示缓存状态与时间 */
  health?: StorageHealthResult
  /** 子项拿到探测结果后回传，避免刷新列表后丢失 cached 标记 */
  onHealth?: (result: StorageHealthResult) => void
}

/**
 * Frontend fallback for the effective status: disabled always wins, unknown
 * status strings (legacy rows never probed) degrade to "work". The backend
 * derives the same fields, this is just defense against stale clients.
 */
function effectiveStatus(storage: Storage): string {
  if (storage.disabled) return "disabled"
  if (storage.status === "exception" || storage.status === "disabled") {
    return storage.status
  }
  return "work"
}

function formatCheckedAt(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : formatDate(iso)
}

function StorageStatus(props: {
  storage: Storage
  checking?: boolean
  health?: StorageHealthResult
}) {
  const t = useT()
  const status = () => effectiveStatus(props.storage)
  const checkedAt = () =>
    props.health?.checked_at || props.storage.checked_at || ""
  // 缓存/上次检测的时间脚注：探测进行中时让位给「检测中」标记
  const timeLabel = () => {
    if (props.checking || !checkedAt()) return ""
    const time = formatCheckedAt(checkedAt())
    return props.health?.cached
      ? t("storages.table_fields.status.cached", { time })
      : t("storages.table_fields.status.checked_at", { time })
  }
  return (
    <VStack alignItems="start" spacing="$0_5" w="$full">
      <HStack spacing="$2">
        <Text>{t("storages.common.status")}:&nbsp;</Text>
        <Switch>
          <Match when={status() === "work"}>
            <Badge colorScheme="success">
              {t("storages.table_fields.status.work")}
            </Badge>
          </Match>
          <Match when={status() === "exception"}>
            <Badge colorScheme="danger">
              {t("storages.table_fields.status.exception")}
            </Badge>
          </Match>
          <Match when={status() === "disabled"}>
            <Badge colorScheme="neutral">
              {t("storages.table_fields.status.disabled")}
            </Badge>
          </Match>
        </Switch>
        <Show when={props.checking}>
          <Badge colorScheme="info">
            {t("storages.table_fields.status.checking")}
          </Badge>
        </Show>
      </HStack>
      <Show when={timeLabel()}>
        <Text fontSize="$xs" color="$neutral11">
          {timeLabel()}
        </Text>
      </Show>
      <Show when={status() === "exception" && props.storage.status_message}>
        <Text
          fontSize="$xs"
          color="$danger10"
          css={{ wordBreak: "break-all" }}
          title={props.storage.status_message}
        >
          {props.storage.status_message}
        </Text>
      </Show>
    </VStack>
  )
}

/**
 * Per-storage「立即检测」：永远带 bypass，忽略后端的 TTL 缓存重新探测。
 * URL 与参数语义保持不变，只追加了一个可选的 bypass 查询参数。
 */
function useStorageCheck(props: StorageProps) {
  const [checkLoading, check] = useFetch(
    (bypass: boolean): PResp<StorageHealthResult> =>
      r.post(
        `/admin/storage/check?id=${props.storage.id}${bypass ? "&bypass=1" : ""}`,
      ),
  )
  const runCheck = async (bypass = true) => {
    const resp = await check(bypass)
    handleResp(resp, (data) => {
      if (data) props.onHealth?.(data)
      props.refresh()
    })
  }
  return [checkLoading, runCheck] as const
}

function StorageOp(
  props: StorageProps & { checkLoading: boolean; onCheck: () => void },
) {
  const t = useT()
  const { to } = useRouter()
  const [deleteLoading, deleteStorage] = useFetch(
    (): PEmptyResp => r.post(`/admin/storage/delete?id=${props.storage.id}`),
  )
  const [enableOrDisableLoading, enableOrDisable] = useFetch(
    (): PEmptyResp =>
      r.post(
        `/admin/storage/${props.storage.disabled ? "enable" : "disable"}?id=${
          props.storage.id
        }`,
      ),
  )
  return (
    <>
      <Button
        onClick={() => {
          to(`/@manage/storages/edit/${props.storage.id}`)
        }}
      >
        {t("global.edit")}
      </Button>
      <Button
        loading={enableOrDisableLoading()}
        colorScheme={props.storage.disabled ? "success" : "warning"}
        onClick={async () => {
          const resp = await enableOrDisable()
          handleRespWithNotifySuccess(resp, () => {
            props.refresh()
          })
        }}
      >
        {t(`global.${props.storage.disabled ? "enable" : "disable"}`)}
      </Button>
      <Button loading={props.checkLoading} onClick={props.onCheck}>
        {t("storages.common.check")}
      </Button>
      <DeletePopover
        name={props.storage.mount_path}
        loading={deleteLoading()}
        onClick={async () => {
          const resp = await deleteStorage()
          handleResp(resp, () => {
            notify.success(t("global.delete_success"))
            props.refresh()
          })
        }}
      />
    </>
  )
}

function StorageUsage(props: { details: MountDetails | undefined }) {
  return (
    <Show when={props.details}>
      <Progress
        class="disk-usage-percentage"
        trackColor="$info3"
        rounded="$full"
        size="md"
        value={usedPercentage(props.details!)}
      >
        <ProgressIndicator
          color={nearlyFull(props.details!) ? "$danger6" : "$info6"}
          rounded="$md"
        />
        <ProgressLabel class="disk-usage-text">
          {toReadableUsage(props.details!)}
        </ProgressLabel>
      </Progress>
    </Show>
  )
}

export function StorageGridItem(props: StorageProps) {
  const t = useT()
  const [checkLoading, runCheck] = useStorageCheck(props)
  const checking = () => props.checking === true || checkLoading() === true
  return (
    <VStack
      w="$full"
      spacing="$2"
      rounded="$lg"
      border="1px solid $neutral7"
      background={useColorModeValue("$neutral2", "$neutral3")()}
      // alignItems="start"
      p="$3"
      _hover={{
        border: `1px solid ${getMainColor()}`,
      }}
    >
      <HStack spacing="$2">
        <Text
          fontWeight="$medium"
          css={{
            wordBreak: "break-all",
          }}
        >
          {props.storage.mount_path}
        </Text>
        <Badge colorScheme="info">
          {t(`drivers.drivers.${props.storage.driver}`)}
        </Badge>
        <Show when={props.storage.mount_details}>
          <Badge
            colorScheme={
              nearlyFull(props.storage.mount_details!) ? "danger" : "success"
            }
          >
            {toReadableUsage(props.storage.mount_details!)}
          </Badge>
        </Show>
      </HStack>
      <HStack>
        <StorageStatus
          storage={props.storage}
          checking={checking()}
          health={props.health}
        />
      </HStack>
      <Text css={{ wordBreak: "break-all" }}>{props.storage.remark}</Text>
      <HStack spacing="$2">
        <StorageOp
          {...props}
          checkLoading={checking()}
          onCheck={() => runCheck(true)}
        />
      </HStack>
    </VStack>
  )
}

export function StorageListItem(props: StorageProps) {
  const t = useT()
  const [checkLoading, runCheck] = useStorageCheck(props)
  const checking = () => props.checking === true || checkLoading() === true
  return (
    <Tr>
      <Td>{props.storage.mount_path}</Td>
      <Td>{t(`drivers.drivers.${props.storage.driver}`)}</Td>
      <Td>{props.storage.order}</Td>
      <Td>
        <StorageUsage details={props.storage.mount_details} />
      </Td>
      <Td>
        <StorageStatus
          storage={props.storage}
          checking={checking()}
          health={props.health}
        />
      </Td>
      <Td>{props.storage.remark}</Td>
      <Td>
        <HStack spacing="$2">
          <StorageOp
            {...props}
            checkLoading={checking()}
            onCheck={() => runCheck(true)}
          />
        </HStack>
      </Td>
    </Tr>
  )
}
