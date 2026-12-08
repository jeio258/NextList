import {
  Badge,
  Box,
  Button,
  Center,
  Heading,
  HStack,
  Icon,
  Input,
  Select,
  SelectContent,
  SelectIcon,
  SelectListbox,
  SelectOption,
  SelectOptionIndicator,
  SelectOptionText,
  SelectTrigger,
  SelectValue,
  Spinner,
  Table,
  Tbody,
  Td,
  Text,
  Th,
  Thead,
  Tooltip,
  Tr,
  VStack,
} from "@hope-ui/solid"
import { createMemo, createSignal, For, JSXElement, Show } from "solid-js"
import {
  TbAlertTriangle,
  TbChevronDown,
  TbChevronUp,
  TbClock,
  TbCloudUpload,
  TbDatabase,
  TbFileSearch,
  TbFilter,
  TbUsers,
} from "solid-icons/tb"
import { currentLang } from "~/app/i18n"
import { useFetch, useManageTitle, useRouter, useT } from "~/hooks"
import { handleResp, notify, r } from "~/utils"
import { Resp, PPageResp, PEmptyResp } from "~/types"
import { Paginator } from "~/components"
import { DeletePopover } from "../common/DeletePopover"

interface OpLogEntry {
  id: string
  timestamp: string
  user_id?: number
  username: string
  action: string
  paths: string[]
  details?: Record<string, any>
  ip?: string
  user_agent?: string
  success: boolean
  error?: string
  duration_ms?: number
}

interface OpLogStats {
  total: number
  today: number
  failed: number
  unique_users: number
}

const ACTIONS = [
  "mkdir",
  "upload",
  "rename",
  "batch_rename",
  "remove",
  "move",
  "copy",
  "remove_empty_directory",
] as const

type BadgeScheme =
  | "info"
  | "success"
  | "warning"
  | "danger"
  | "accent"
  | "neutral"
  | "primary"

const actionColor = (action: string): BadgeScheme => {
  switch (action) {
    case "upload":
      return "success"
    case "remove":
    case "remove_empty_directory":
      return "danger"
    case "mkdir":
      return "info"
    case "rename":
    case "batch_rename":
      return "warning"
    case "move":
      return "accent"
    case "copy":
      return "primary"
    default:
      return "neutral"
  }
}

// 时间按当前界面语言本地化，避免表格里出现裸 ISO 串
const formatTime = (iso: string): string => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString(currentLang(), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  })
}

const StatCard = (props: {
  label: string
  value: number
  icon: JSXElement
  color: string
}) => (
  <HStack
    spacing="$2"
    alignItems="center"
    px="$3"
    py="$2"
    minW="128px"
    bgColor="$neutral2"
    border="1px solid $neutral6"
    rounded="$md"
  >
    <Box color={props.color} css={{ display: "flex", fontSize: "18px" }}>
      {props.icon}
    </Box>
    <VStack spacing="$0_5" alignItems="flex-start">
      <Text
        css={{
          fontSize: "$lg",
          fontWeight: "$bold",
          lineHeight: "$none",
          color: props.color,
        }}
      >
        {props.value.toLocaleString(currentLang())}
      </Text>
      <Text css={{ fontSize: "$xs", color: "$neutral11" }}>{props.label}</Text>
    </VStack>
  </HStack>
)

const Logs = () => {
  const t = useT()
  const { to } = useRouter()
  // 动作名走 i18n，未收录时退回原始 action，避免页面出现生英文
  const actionLabel = (action: string) => {
    const key = `logs.action.${action}`
    const label = t(key)
    return label === key ? action : label
  }
  useManageTitle("manage.sidemenu.logs")
  const PAGE_SIZE = 30

  const [logs, setLogs] = createSignal<OpLogEntry[]>([])
  const [total, setTotal] = createSignal(0)
  const [page, setPage] = createSignal(1)
  const [stats, setStats] = createSignal<OpLogStats | null>(null)

  // filters
  const [showFilters, setShowFilters] = createSignal(false)
  const [fUsername, setFUsername] = createSignal("")
  const [fAction, setFAction] = createSignal("")
  const [fKeyword, setFKeyword] = createSignal("")
  const [fSuccess, setFSuccess] = createSignal("")

  const activeFilterCount = createMemo(
    () =>
      [fUsername(), fAction(), fKeyword(), fSuccess()].filter((v) => v !== "")
        .length,
  )

  const [loading, getLogs] = useFetch(
    (): PPageResp<OpLogEntry> =>
      r.get(
        `/admin/oplog/list?page=${page()}&per_page=${PAGE_SIZE}` +
          `&username=${encodeURIComponent(fUsername())}` +
          `&action=${encodeURIComponent(fAction())}` +
          `&keyword=${encodeURIComponent(fKeyword())}` +
          `&success=${fSuccess()}`,
      ),
  )

  const loadStats = async () => {
    try {
      const resp: Resp<OpLogStats> = await r.get("/admin/oplog/stats")
      if (resp.code === 200) setStats(resp.data)
    } catch {
      // 统计失败不影响列表
    }
  }

  const refresh = async (resetPage = false) => {
    if (resetPage) setPage(1)
    const resp = await getLogs()
    handleResp(resp, (data) => {
      setLogs(data.content || [])
      setTotal(data.total || 0)
    })
    loadStats()
  }
  refresh()

  const resetFilters = () => {
    setFUsername("")
    setFAction("")
    setFKeyword("")
    setFSuccess("")
    refresh(true)
  }

  const [clearLoading, clearLogs] = useFetch(
    (): PEmptyResp => r.post("/admin/oplog/clear"),
  )

  return (
    <VStack spacing="$4" alignItems="stretch" w="$full">
      {/* 标题 + 统计卡 */}
      <HStack
        spacing="$3"
        alignItems="center"
        flexWrap="wrap"
        justifyContent="space-between"
        w="$full"
      >
        <VStack spacing="$1" alignItems="flex-start">
          <HStack spacing="$2" alignItems="center">
            <Heading level={2} fontSize="$2xl">
              {t("manage.sidemenu.logs")}
            </Heading>
            <Show when={activeFilterCount() > 0}>
              <Badge colorScheme="accent" variant="subtle">
                {t("logs.filter_active", { n: activeFilterCount() })}
              </Badge>
            </Show>
          </HStack>
          <Text css={{ fontSize: "$sm", color: "$neutral10" }}>
            {t("logs.subtitle")}
          </Text>
        </VStack>
        <HStack spacing="$2" flexWrap="wrap">
          <StatCard
            label={t("logs.stat_total")}
            value={stats()?.total ?? 0}
            icon={<TbDatabase />}
            color="$primary9"
          />
          <StatCard
            label={t("logs.stat_today")}
            value={stats()?.today ?? 0}
            icon={<TbClock />}
            color="$info9"
          />
          <StatCard
            label={t("logs.stat_failed")}
            value={stats()?.failed ?? 0}
            icon={<TbAlertTriangle />}
            color="$danger9"
          />
          <StatCard
            label={t("logs.stat_users")}
            value={stats()?.unique_users ?? 0}
            icon={<TbUsers />}
            color="$success9"
          />
        </HStack>
      </HStack>

      {/* 工具栏：折叠筛选 + 刷新 / 清空 */}
      <HStack spacing="$2" flexWrap="wrap" w="$full">
        <Button
          variant="subtle"
          colorScheme="neutral"
          leftIcon={<Icon as={TbFilter} />}
          rightIcon={<Icon as={showFilters() ? TbChevronUp : TbChevronDown} />}
          onClick={() => setShowFilters((v) => !v)}
        >
          {showFilters() ? t("logs.filter_hide") : t("logs.filter_show")}
        </Button>
        <Button
          colorScheme="accent"
          loading={loading()}
          onClick={() => refresh()}
        >
          {t("global.refresh")}
        </Button>
        <DeletePopover
          name={t("logs.all_logs")}
          loading={clearLoading()}
          onClick={async () => {
            const resp = await clearLogs()
            handleResp(resp, () => {
              notify.success(t("global.success"))
              refresh()
            })
          }}
        />
      </HStack>

      {/* 筛选面板 */}
      <Show when={showFilters()}>
        <Box
          w="$full"
          p="$3"
          bgColor="$neutral2"
          border="1px solid $neutral6"
          rounded="$md"
        >
          <HStack spacing="$2" flexWrap="wrap" alignItems="center">
            <Input
              w="$40"
              placeholder={t("logs.filter_username")}
              value={fUsername()}
              onInput={(e) => setFUsername(e.currentTarget.value)}
              onKeyDown={(e) => e.key === "Enter" && refresh(true)}
            />
            <Select value={fAction()} onChange={(v) => setFAction(v || "")}>
              <SelectTrigger as={Button} variant="outline">
                <SelectValue _placeholder={{ color: "$neutral10" }}>
                  {fAction() || t("logs.filter_action")}
                </SelectValue>
                <SelectIcon />
              </SelectTrigger>
              <SelectContent>
                <SelectListbox>
                  <SelectOption value="">
                    <SelectOptionText>
                      {t("logs.filter_all_actions")}
                    </SelectOptionText>
                    <SelectOptionIndicator />
                  </SelectOption>
                  <For each={[...ACTIONS]}>
                    {(action) => (
                      <SelectOption value={action}>
                        <SelectOptionText>
                          {actionLabel(action)}
                        </SelectOptionText>
                        <SelectOptionIndicator />
                      </SelectOption>
                    )}
                  </For>
                </SelectListbox>
              </SelectContent>
            </Select>
            <Select value={fSuccess()} onChange={(v) => setFSuccess(v || "")}>
              <SelectTrigger as={Button} variant="outline">
                <SelectValue _placeholder={{ color: "$neutral10" }}>
                  {fSuccess() === "true"
                    ? t("logs.result_success")
                    : fSuccess() === "false"
                      ? t("logs.result_failed")
                      : t("logs.filter_result")}
                </SelectValue>
                <SelectIcon />
              </SelectTrigger>
              <SelectContent>
                <SelectListbox>
                  <SelectOption value="">
                    <SelectOptionText>
                      {t("logs.filter_all_results")}
                    </SelectOptionText>
                    <SelectOptionIndicator />
                  </SelectOption>
                  <SelectOption value="true">
                    <SelectOptionText>
                      {t("logs.result_success")}
                    </SelectOptionText>
                    <SelectOptionIndicator />
                  </SelectOption>
                  <SelectOption value="false">
                    <SelectOptionText>
                      {t("logs.result_failed")}
                    </SelectOptionText>
                    <SelectOptionIndicator />
                  </SelectOption>
                </SelectListbox>
              </SelectContent>
            </Select>
            <Input
              w="$52"
              placeholder={t("logs.filter_keyword")}
              value={fKeyword()}
              onInput={(e) => setFKeyword(e.currentTarget.value)}
              onKeyDown={(e) => e.key === "Enter" && refresh(true)}
            />
            <Button colorScheme="accent" onClick={() => refresh(true)}>
              {t("logs.search")}
            </Button>
            <Button
              variant="ghost"
              colorScheme="neutral"
              onClick={resetFilters}
            >
              {t("logs.filter_reset")}
            </Button>
          </HStack>
        </Box>
      </Show>

      {/* 日志表格 / 空态 */}
      <Box
        w="$full"
        border="1px solid $neutral6"
        rounded="$md"
        overflowX="auto"
      >
        <Show when={logs().length > 0}>
          <Table highlightOnHover dense>
            <Thead>
              <Tr>
                <Th css={{ minW: "190px", whiteSpace: "nowrap" }}>
                  {t("logs.col_time")}
                </Th>
                <Th css={{ minW: "110px", whiteSpace: "nowrap" }}>
                  {t("logs.col_user")}
                </Th>
                <Th css={{ minW: "120px", whiteSpace: "nowrap" }}>
                  {t("logs.col_action")}
                </Th>
                <Th css={{ minW: "240px" }}>{t("logs.col_paths")}</Th>
                <Th css={{ minW: "90px", whiteSpace: "nowrap" }}>
                  {t("logs.col_result")}
                </Th>
                <Th css={{ minW: "130px", whiteSpace: "nowrap" }}>
                  {t("logs.col_ip")}
                </Th>
                <Th css={{ minW: "90px", whiteSpace: "nowrap" }}>
                  {t("logs.col_duration")}
                </Th>
              </Tr>
            </Thead>
            <Tbody>
              <For each={logs()}>
                {(log) => (
                  <Tr>
                    <Td css={{ whiteSpace: "nowrap" }}>
                      {formatTime(log.timestamp)}
                    </Td>
                    <Td css={{ fontWeight: "$semibold" }}>{log.username}</Td>
                    <Td>
                      <Badge
                        colorScheme={actionColor(log.action)}
                        variant="subtle"
                      >
                        {actionLabel(log.action)}
                      </Badge>
                    </Td>
                    <Td css={{ maxW: "480px", overflow: "hidden" }}>
                      <VStack spacing="$0_5" alignItems="start">
                        <For each={log.paths || []}>
                          {(p) => (
                            <Text
                              css={{
                                fontSize: "$xs",
                                wordBreak: "break-all",
                                color: "$neutral11",
                              }}
                            >
                              {p}
                            </Text>
                          )}
                        </For>
                      </VStack>
                    </Td>
                    <Td>
                      <Show
                        when={log.success}
                        fallback={
                          <Tooltip
                            label={log.error || ""}
                            disabled={!log.error}
                          >
                            <Badge colorScheme="danger" variant="subtle">
                              {t("logs.result_failed")}
                            </Badge>
                          </Tooltip>
                        }
                      >
                        <Badge colorScheme="success" variant="subtle">
                          {t("logs.result_success")}
                        </Badge>
                      </Show>
                    </Td>
                    <Td
                      css={{
                        whiteSpace: "nowrap",
                        fontSize: "$xs",
                        color: "$neutral11",
                      }}
                    >
                      {log.ip || "-"}
                    </Td>
                    <Td css={{ whiteSpace: "nowrap", color: "$neutral11" }}>
                      {log.duration_ms !== undefined
                        ? `${log.duration_ms} ms`
                        : "-"}
                    </Td>
                  </Tr>
                )}
              </For>
            </Tbody>
          </Table>
        </Show>
        <Show when={!loading() && logs().length === 0}>
          <Center py="$10">
            <VStack spacing="$3" alignItems="center" maxW="420px">
              <Icon as={TbFileSearch} boxSize="40px" color="$neutral8" />
              <Text css={{ fontSize: "$md", fontWeight: "$semibold" }}>
                {t("logs.empty")}
              </Text>
              <Text
                css={{
                  fontSize: "$sm",
                  color: "$neutral10",
                  textAlign: "center",
                }}
              >
                {t("logs.empty_hint")}
              </Text>
              <Button
                colorScheme="accent"
                leftIcon={<Icon as={TbCloudUpload} />}
                onClick={() => to("/")}
              >
                {t("logs.empty_action")}
              </Button>
            </VStack>
          </Center>
        </Show>
        <Show when={loading() && logs().length === 0}>
          <Center py="$10">
            <Spinner size="lg" />
          </Center>
        </Show>
      </Box>

      <Paginator
        total={total()}
        defaultPageSize={PAGE_SIZE}
        onChange={(p) => {
          setPage(p)
          refresh()
        }}
      />
    </VStack>
  )
}

export default Logs
