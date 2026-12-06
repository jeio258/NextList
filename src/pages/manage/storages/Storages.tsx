import {
  Box,
  Button,
  Grid,
  HStack,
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
  Table,
  Tbody,
  Th,
  Thead,
  Tr,
  VStack,
  Switch as HopeSwitch,
} from "@hope-ui/solid"
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { useFetch, useManageTitle, useRouter, useT } from "~/hooks"
import { handleResp, notify, r } from "~/utils"
import { EmptyResp, PageResp, PResp, Resp, Storage } from "~/types"
import {
  StorageGridItem,
  StorageListItem,
  StorageHealthResult,
} from "./Storage"
import { createStorageSignal } from "@solid-primitives/storage"

const Storages = () => {
  const t = useT()
  useManageTitle("manage.sidemenu.storages")
  const { to } = useRouter()
  const [getStoragesLoading, getStorages] = useFetch(
    (): Promise<PageResp<Storage>> => r.get("/admin/storage/list"),
  )
  const [storages, setStorages] = createSignal<Storage[]>([])
  const refresh = async () => {
    const resp = await getStorages()
    handleResp(resp, (data) => setStorages(data.content))
  }
  // 后端本轮返回的探测结果（含 cached 标记），按存储 id 索引
  const [healthById, setHealthById] = createSignal<
    Record<number, StorageHealthResult>
  >({})
  const rememberHealth = (results: StorageHealthResult[] | undefined) => {
    if (!Array.isArray(results)) return
    const next: Record<number, StorageHealthResult> = {}
    for (const result of results) next[result.id] = result
    setHealthById(next)
  }
  // 单个存储的检测结果：合并进映射，刷新列表后 cached 标记不丢
  const rememberHealthById = (result: StorageHealthResult) => {
    setHealthById((prev) => ({ ...prev, [result.id]: result }))
  }
  const [checkAllLoading, checkAll] = useFetch(
    // 页面进入时复用未过期的缓存；用户点「检测全部」传 bypass 强制重测
    (bypass: boolean): PResp<StorageHealthResult[]> =>
      r.post(`/admin/storage/check_all${bypass ? "?bypass=1" : ""}`),
  )
  const runCheckAll = async (
    opts: { silent?: boolean; bypass?: boolean } = {},
  ) => {
    const resp = await checkAll(opts.bypass === true)
    handleResp(resp, (data) => {
      rememberHealth(data)
      if (!opts.silent) notify.success(t("storages.other.check_success"))
      refresh()
    })
  }
  const [drivers, setDrivers] = createSignal<string[]>([])
  const [selectedDrivers, setSelectedDrivers] = createSignal<string[]>([])
  const getDrivers = async () => {
    const resp: Resp<string[]> = await r.get("/admin/driver/names")
    handleResp(resp, (data) => setDrivers(data))
  }
  getDrivers()
  refresh()
  // Probe every storage once on page entry so statuses reflect reality
  // (silent: errors are shown per-storage in the list, not as a toast).
  // 不传 bypass：60s 内的探测结果直接复用，避免每次进页面都打外网。
  void runCheckAll({ silent: true })
  const loadAll = async () => {
    const resp: EmptyResp = await r.post("/admin/storage/load_all")
    handleResp(resp, () => {
      notify.success(t("storages.other.start_load_success"))
    })
  }
  const shownStorages = createMemo(() => {
    return storages().filter((storage) => {
      if (selectedDrivers().length === 0) {
        return true
      }
      return selectedDrivers().includes(storage.driver)
    })
  })
  const [layout, setLayout] = createStorageSignal(
    "storages-layout",
    "grid" as "grid" | "table",
  )
  return (
    <VStack spacing="$3" alignItems="start" w="$full">
      <HStack
        spacing="$2"
        gap="$2"
        w="$full"
        wrap={{
          "@initial": "wrap",
          "@md": "unset",
        }}
      >
        <Button
          colorScheme="accent"
          loading={getStoragesLoading()}
          onClick={refresh}
        >
          {t("global.refresh")}
        </Button>
        <Button
          onClick={() => {
            to("/@manage/storages/add")
          }}
        >
          {t("global.add")}
        </Button>
        <Button
          colorScheme="warning"
          loading={getStoragesLoading()}
          onClick={loadAll}
        >
          {t("storages.other.load_all")}
        </Button>
        <Button
          loading={checkAllLoading()}
          onClick={() => runCheckAll({ bypass: true })}
        >
          {t("storages.other.check_all")}
        </Button>
        <Show when={drivers().length > 0}>
          <Select
            multiple
            value={selectedDrivers()}
            onChange={setSelectedDrivers}
            // variant="outline"
          >
            <SelectTrigger>
              <SelectPlaceholder>
                {t("storages.other.filter_by_driver")}
              </SelectPlaceholder>
              <SelectValue />
              <SelectIcon />
            </SelectTrigger>
            <SelectContent>
              <SelectListbox>
                <For each={drivers()}>
                  {(item) => (
                    <SelectOption value={item}>
                      <SelectOptionText>
                        {t(`drivers.drivers.${item}`)}
                      </SelectOptionText>
                      <SelectOptionIndicator />
                    </SelectOption>
                  )}
                </For>
              </SelectListbox>
            </SelectContent>
          </Select>
        </Show>
        <HopeSwitch
          checked={layout() === "table"}
          onChange={(e: Event) => {
            setLayout(
              (e.currentTarget as HTMLInputElement).checked ? "table" : "grid",
            )
          }}
        >
          {t("storages.other.table_layout")}
        </HopeSwitch>
      </HStack>
      <Switch>
        <Match when={layout() === "grid"}>
          <Grid
            w="$full"
            gap="$2_5"
            templateColumns={{
              "@initial": "1fr",
              "@lg": "repeat(auto-fill, minmax(324px, 1fr))",
            }}
          >
            <For each={shownStorages()}>
              {(storage) => (
                <StorageGridItem
                  storage={storage}
                  refresh={refresh}
                  checking={checkAllLoading()}
                  health={healthById()[storage.id]}
                  onHealth={rememberHealthById}
                />
              )}
            </For>
          </Grid>
        </Match>
        <Match when={layout() === "table"}>
          <Box w="$full" overflowX="auto">
            <Table highlightOnHover dense>
              <Thead>
                <Tr>
                  <For
                    each={[
                      "mount_path",
                      "driver",
                      "order",
                      "usage",
                      "status",
                      "remark",
                    ]}
                  >
                    {(title) => <Th>{t(`storages.common.${title}`)}</Th>}
                  </For>
                  <Th>{t("global.operations")}</Th>
                </Tr>
              </Thead>
              <Tbody>
                <For each={shownStorages()}>
                  {(storage) => (
                    <StorageListItem
                      storage={storage}
                      refresh={refresh}
                      checking={checkAllLoading()}
                      health={healthById()[storage.id]}
                      onHealth={rememberHealthById}
                    />
                  )}
                </For>
              </Tbody>
            </Table>
          </Box>
        </Match>
      </Switch>
    </VStack>
  )
}

export default Storages
