import { objStore } from "~/store"
import { FormUpload } from "./form"
import { StreamUpload } from "./stream"
import { HttpDirectUpload } from "./direct"
import { ChunkedUpload } from "./chunked"
import { Upload } from "./types"

type Uploader = {
  upload: Upload
  id: string
  available: () => boolean
}

// All upload methods
const AllUploads: Uploader[] = [
  {
    id: "http_direct",
    upload: HttpDirectUpload,
    available: () => {
      return objStore.direct_upload_tools?.includes("HttpDirect") || false
    },
  },
  {
    id: "stream",
    upload: StreamUpload,
    available: () => true,
  },
  {
    id: "form",
    upload: FormUpload,
    available: () => true,
  },
  {
    id: "chunked",
    upload: ChunkedUpload,
    available: () => true,
  },
]

export const getUploads = (): Pick<Uploader, "id" | "upload">[] => {
  return AllUploads.filter((u) => u.available())
}
