// 管理界面表单：绑定式 R2（与 S3 驱动的区别是不用 endpoint/AK/SK）
export const r2BindingDriverConfig = {
  name: "R2Binding",
  label: "R2 存储桶（绑定）",
  config: {
    name: "R2Binding",
    local_sort: true,
    only_local: false,
    only_proxy: true,
    no_cache: false,
    no_upload: false,
    default_root: "",
    check_status: true,
    alert: "",
  },
  default_mount_path: "/r2",
  common: [
    {
      name: "mount_path",
      type: "string",
      default: "",
      required: true,
      help: "1",
    },
    { name: "order", type: "number", default: "0", required: false, help: "" },
    { name: "remark", type: "string", default: "", required: false, help: "" },
    {
      name: "disabled",
      type: "bool",
      default: false,
      required: false,
      help: "",
    },
  ],
  additional: [
    {
      name: "binding",
      type: "string",
      default: "FILE_STORE",
      required: true,
      help: "wrangler.toml 里 [[r2_buckets]] 的 binding 变量名，代码里用 env.<名字> 访问",
    },
    {
      name: "prefix",
      type: "string",
      default: "",
      required: false,
      help: "可选：只映射桶内的某个前缀目录",
    },
  ],
}
