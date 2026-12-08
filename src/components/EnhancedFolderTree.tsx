import { createEffect, createSignal, lazy, on, Suspense } from "solid-js"
import type { Setter } from "solid-js"
import { FullLoading } from "./FullLoading"
import type {
  EnhancedFolderTreeHandler,
  EnhancedFolderTreeProps,
} from "./EnhancedFolderTreeImpl"

export type {
  EnhancedFolderTreeHandler,
  EnhancedFolderTreeProps,
} from "./EnhancedFolderTreeImpl"

const LazyEnhancedFolderTree = lazy(() =>
  import("./EnhancedFolderTreeImpl").then((module) => ({
    default: module.EnhancedFolderTree,
  })),
)

/**
 * EnhancedFolderTree 按需加载，props 契约保持不变。
 * handle 在包装层同步可用，实际树加载完成后再回放挂起的 setPath。
 */
export const EnhancedFolderTree = (props: EnhancedFolderTreeProps) => {
  const [implHandler, setImplHandler] =
    createSignal<EnhancedFolderTreeHandler>()
  let pendingPath: string | undefined

  const setPath = ((
    value?: string | ((prev: string) => string),
  ) => {
    const next =
      typeof value === "function" ? value(pendingPath ?? "/") : value
    if (next !== undefined) pendingPath = next
    if (pendingPath !== undefined) implHandler()?.setPath(pendingPath)
    return pendingPath ?? "/"
  }) as Setter<string>

  props.handle?.({ setPath })

  createEffect(
    on(implHandler, (handler) => {
      if (handler && pendingPath !== undefined) handler.setPath(pendingPath)
    }),
  )

  return (
    <Suspense fallback={<FullLoading py="$6" size="md" />}>
      <LazyEnhancedFolderTree
        {...props}
        handle={(handler) => setImplHandler(handler)}
      />
    </Suspense>
  )
}
