import { createStorageSignal } from "@solid-primitives/storage"
import { createSignal } from "solid-js"

/**
 * Markdown 阅读界面的共享状态。
 *
 * 单独的轻量模块，避免工具栏等首屏组件为了读取 TOC 状态而静态引入
 * Markdown 渲染实现（remark/rehype/highlight.js 等）。
 */
export const [isTocVisible, setVisible] = createSignal(false)
export const [isTocDisabled, setTocDisabled] = createStorageSignal(
  "isMarkdownTocDisabled",
  true,
  {
    serializer: (v: boolean) => JSON.stringify(v),
    deserializer: (v) => JSON.parse(v),
  },
)
