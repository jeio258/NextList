import { Suspense, lazy } from "solid-js"
import { FullLoading } from "./FullLoading"
import type { MarkdownProps } from "./MarkdownImpl"

export { isTocVisible, setTocDisabled } from "./markdown-state"
export type { MarkdownProps } from "./MarkdownImpl"

const LazyMarkdown = lazy(() =>
  import("./MarkdownImpl").then((module) => ({ default: module.Markdown })),
)

/**
 * Markdown 渲染器按需加载：remark/rehype/highlight.js 等依赖只在真正渲染
 * Markdown 时才下载，不再进入列表页共享的 components chunk。
 */
export function Markdown(props: MarkdownProps) {
  return (
    <Suspense fallback={<FullLoading py="$6" size="md" />}>
      <LazyMarkdown {...props} />
    </Suspense>
  )
}
