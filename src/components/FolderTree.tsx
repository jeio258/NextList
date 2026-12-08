import {
  Box,
  Button,
  createDisclosure,
  HStack,
  Input,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
} from "@hope-ui/solid"
import {
  createEffect,
  createSignal,
  lazy,
  on,
  Show,
  Suspense,
} from "solid-js"
import type { JSXElement, Setter } from "solid-js"
import { useT } from "~/hooks"
import { FullLoading } from "./FullLoading"
import type { FolderTreeHandler, FolderTreeProps } from "./FolderTreeImpl"

export type { FolderTreeHandler, FolderTreeProps } from "./FolderTreeImpl"

const LazyFolderTree = lazy(() =>
  import("./FolderTreeImpl").then((module) => ({
    default: module.FolderTree,
  })),
)

/**
 * FolderTree 按需加载。目录树实现依赖 fsDirs/递归节点等逻辑，
 * 只有侧边栏或选择目录的弹窗真正需要时才下载。
 *
 * handle 回调需要在首屏挂载后立即可用，因此这里提供一个代理 handler：
 * 实现 chunk 加载前先缓存 setPath/startCreateFolder 请求，加载完成后再回放。
 */
export const FolderTree = (props: FolderTreeProps) => {
  const [implHandler, setImplHandler] = createSignal<FolderTreeHandler>()
  let pendingPath: string | undefined
  let pendingCreateFolder = false

  const setPath = ((
    value?: string | ((prev: string) => string),
  ) => {
    const next =
      typeof value === "function" ? value(pendingPath ?? "/") : value
    if (next !== undefined) pendingPath = next
    if (pendingPath !== undefined) implHandler()?.setPath(pendingPath)
    return pendingPath ?? "/"
  }) as Setter<string>

  const startCreateFolder = () => {
    const handler = implHandler()
    if (handler) {
      handler.startCreateFolder()
    } else {
      pendingCreateFolder = true
    }
  }

  props.handle?.({ setPath, startCreateFolder })

  createEffect(
    on(implHandler, (handler) => {
      if (!handler) return
      if (pendingPath !== undefined) handler.setPath(pendingPath)
      if (pendingCreateFolder) {
        pendingCreateFolder = false
        handler.startCreateFolder()
      }
    }),
  )

  return (
    <Suspense fallback={<FullLoading py="$6" size="md" />}>
      <LazyFolderTree
        {...props}
        handle={(handler) => setImplHandler(handler)}
      />
    </Suspense>
  )
}

export type ModalFolderChooseProps = {
  opened: boolean
  onClose: () => void
  onSubmit?: (text: string) => void
  type?: string
  defaultValue?: string | (() => string)
  loading?: boolean
  footerSlot?: JSXElement
  headerSlot?: (handler: FolderTreeHandler | undefined) => JSXElement
  children?: JSXElement
  header: string
}

export const ModalFolderChoose = (props: ModalFolderChooseProps) => {
  const t = useT()
  const [value, setValue] = createSignal("/")
  const [handler, setHandler] = createSignal<FolderTreeHandler>()
  createEffect(() => {
    if (!props.opened) return
    handler()?.setPath(value())
  })
  if (typeof props.defaultValue === "function") {
    createEffect(() => {
      setValue((props.defaultValue as () => string)())
    })
  } else if (typeof props.defaultValue === "string") {
    setValue(props.defaultValue)
  }
  return (
    <Modal
      size="xl"
      blockScrollOnMount={false}
      opened={props.opened}
      onClose={props.onClose}
    >
      <ModalOverlay />
      <ModalContent>
        {/* <ModalCloseButton /> */}
        <ModalHeader w="$full" css={{ overflowWrap: "break-word" }}>
          <HStack w="$full" justifyContent="space-between" alignItems="center">
            <Box css={{ overflowWrap: "break-word" }}>{props.header}</Box>
            <Show when={props.headerSlot && handler()}>
              {props.headerSlot!(handler()!)}
            </Show>
          </HStack>
        </ModalHeader>
        <ModalBody>
          {props.children}
          <FolderTree
            onChange={setValue}
            handle={(h) => setHandler(h)}
            autoOpen
          />
        </ModalBody>
        <ModalFooter
          display="flex"
          w="$full"
          gap="$4"
          alignItems="flex-end"
          justifyContent="flex-end"
        >
          <Show when={props.footerSlot}>
            <Box mr="auto">{props.footerSlot}</Box>
          </Show>
          <HStack spacing="$2">
            <Button onClick={props.onClose} colorScheme="neutral">
              {t("global.cancel")}
            </Button>
            <Button
              loading={props.loading}
              onClick={() => props.onSubmit?.(value())}
            >
              {t("global.ok")}
            </Button>
          </HStack>
        </ModalFooter>
      </ModalContent>
    </Modal>
  )
}

export const FolderChooseInput = (props: {
  value: string
  onChange: (path: string) => void
  id?: string
  onlyFolder?: boolean
}) => {
  const { isOpen, onOpen, onClose } = createDisclosure()
  const t = useT()
  return (
    <>
      <HStack w="$full" spacing="$2">
        <Input
          id={props.id}
          value={props.value}
          onInput={(e) => props.onChange(e.currentTarget.value)}
          readOnly={props.onlyFolder}
          onClick={props.onlyFolder ? onOpen : () => {}}
          placeholder={t(
            `global.${
              props.onlyFolder ? "choose_folder" : "choose_or_input_path"
            }`,
          )}
        />
        <Show when={!props.onlyFolder}>
          <Button onClick={onOpen}>{t("global.choose")}</Button>
        </Show>
      </HStack>
      <Modal size="xl" opened={isOpen()} onClose={onClose}>
        <ModalOverlay />
        <ModalContent>
          <ModalCloseButton />
          <ModalHeader>{t("global.choose_folder")}</ModalHeader>
          <ModalBody>
            <FolderTree forceRoot onChange={props.onChange} />
          </ModalBody>
          <ModalFooter>
            <Button onClick={onClose}>{t("global.confirm")}</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  )
}
