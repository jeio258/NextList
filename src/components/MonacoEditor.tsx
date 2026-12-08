import { Suspense, lazy } from "solid-js"
import { FullLoading } from "./FullLoading"
import type { MonacoEditorProps } from "./MonacoEditorImpl"

export type { MonacoEditorProps } from "./MonacoEditorImpl"

const LazyMonacoEditorLoader = lazy(() =>
  import("./MonacoEditorImpl").then((module) => ({
    default: module.MonacoEditorLoader,
  })),
)
const LazyMonacoEditor = lazy(() =>
  import("./MonacoEditorImpl").then((module) => ({
    default: module.MonacoEditor,
  })),
)

/**
 * Monaco 编辑器（含 loader 与 monaco-editor 本体）按需加载，只在文本预览/
 * 编辑时下载，不进入首屏 components chunk。
 */
export const MonacoEditorLoader = (props: MonacoEditorProps) => {
  return (
    <Suspense fallback={<FullLoading py="$8" />}>
      <LazyMonacoEditorLoader {...props} />
    </Suspense>
  )
}

export const MonacoEditor = (props: MonacoEditorProps) => {
  return (
    <Suspense fallback={<FullLoading py="$8" />}>
      <LazyMonacoEditor {...props} />
    </Suspense>
  )
}
