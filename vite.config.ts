import path from "path"
import { defineConfig } from "vite"
import solidPlugin from "vite-plugin-solid"
import { viteStaticCopy } from "vite-plugin-static-copy"
import devServer from "@hono/vite-dev-server"

export default defineConfig({
  resolve: {
    alias: {
      "~": path.resolve(import.meta.dirname, "src"),
      // "@solidjs/router": path.resolve(import.meta.dirname, "solid-router/src"),
      "solid-icons": path.resolve(
        import.meta.dirname,
        "node_modules/solid-icons",
      ),
    },
  },
  plugins: [
    solidPlugin(),
    devServer({
      entry: "src/backend/index.ts",
      exclude: [
        // WebDAV (/dav) and download paths are handled by the backend;
        // everything else falls through to the Vite frontend
        /^\/(?!api\/|d\/|sd\/|p\/|dav(?:\/|$)).*/,
        /^\/assets\/.*/,
        /^\/favicon.ico$/,
        /^\/manifest.json$/,
      ],
    }),
    process.env.VITE_LITE !== "true"
      ? viteStaticCopy({
          targets: [
            {
              src: "node_modules/monaco-editor/min/*",
              dest: "static/monaco-editor",
            },
            {
              src: "node_modules/katex/dist/katex.min.css",
              dest: "static/katex",
            },
            {
              // katex.min.css 的 @font-face src 顺序为 woff2 → woff → ttf，
              // 构建目标（chrome105/safari16.4/edge105/firefox106）全部支持 woff2，
              // 后两种格式永远不会被目标浏览器下载，仅白占 dist 体积。
              src: "node_modules/katex/dist/fonts/*.woff2",
              dest: "static/katex/fonts",
            },
            {
              src: "node_modules/mermaid/dist/mermaid.min.js",
              dest: "static/mermaid",
            },
            {
              src: "node_modules/libheif-js/libheif-wasm/libheif.{js,wasm}",
              dest: "static/libheif",
            },
            {
              src: "node_modules/@jellyfin/libass-wasm/dist/js/subtitles-octopus-worker.{js,wasm}",
              dest: "static/libass-wasm",
            },
            {
              src: "src/components/artplayer-plugin-ass/fonts/*",
              dest: "static/fonts",
            },
          ],
        })
      : null,
  ],
  base: "/",
  build: {
    // @vitejs/plugin-legacy 移除前会隐式把现代构建目标设为下列值；
    // 显式保留可确保现代产物与此前一致（不再生成 legacy 双份包）。
    target: [
      "es2020",
      "edge105",
      "firefox106",
      "chrome105",
      "safari16.4",
      "ios16.4",
    ],
    // 同上：插件曾把 CSS 目标压到 chrome61（rgba 降级），保留以保持产物不变
    cssTarget: "chrome61",
    // 首屏共享 chunk 拆成「第三方 / 应用」两层，只为缓存友好：
    // 拆分前 store-*.js（485.88 kB / gzip 147.91 kB）同时装着 solid + hope-ui +
    // handlebars + axios 与应用 store，任何 src 改动都会让整块 147 kB(gzip) 失效；
    // 拆分后 vendor-* 的 hash 只随依赖变化，纯应用改动只重新下载 store/index 等小 chunk。
    // 分组只覆盖首屏 eager 图内的依赖（逐个核对过 sourcemap），不会把
    // Markdown/artplayer/pdf 等懒加载依赖拉进首屏。
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "vendor-solid",
              test: /[\\/]node_modules[\\/](solid-js|@solidjs[\\/]|@hope-ui[\\/]|@stitches[\\/]|@floating-ui[\\/]|@solid-primitives[\\/](storage|utils|refs|transition-group)|solid-transition-group[\\/]|focus-trap[\\/]|tabbable[\\/]|scroll-lock[\\/])/,
              priority: 30,
            },
            {
              name: "vendor-util",
              test: /[\\/]node_modules[\\/](axios|lodash\.merge|sha256|convert-hex|convert-string|copy-to-clipboard|toggle-selection|mitt|typescript-natural-sort)[\\/]/,
              priority: 20,
            },
            // handlebars + source-map 只有分享模板渲染用到（utils/str.ts 内动态 import），
            // 不能被强制归入首屏 vendor 分组，否则 codeSplitting 会把它们重新拉回 eager 图。
          ],
        },
      },
    },
  },
  server: {
    host: "0.0.0.0",
    port: 3000,
    // 关闭 Vite 自带 CORS：其预检中间件会拦截所有 OPTIONS 请求并返回
    // 204（无 DAV 头），导致 WebDAV 客户端在开发模式下无法探测 /dav。
    // /api 已由后端 Hono cors() 中间件处理；前端同源无需 CORS；
    // WebDAV 客户端（Windows/macOS/rclone）不走 CORS 机制。
    cors: false,
  },
})
