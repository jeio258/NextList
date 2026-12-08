import { Suspense, lazy } from "solid-js"
import { FullLoading } from "./FullLoading"
import type { MultiPathInputProps } from "./MultiPathInputImpl"

export type { MultiPathInputProps } from "./MultiPathInputImpl"

const LazyMultiPathInput = lazy(() =>
  import("./MultiPathInputImpl").then((module) => ({
    default: module.MultiPathInput,
  })),
)

/**
 * 多路径输入按需加载。它内部依赖 EnhancedFolderTree，只在分享/存储配置
 * 等表单真正渲染时才下载。
 */
export const MultiPathInput = (props: MultiPathInputProps) => {
  return (
    <Suspense fallback={<FullLoading py="$4" />}>
      <LazyMultiPathInput {...props} />
    </Suspense>
  )
}
