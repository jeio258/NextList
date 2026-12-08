import sha256 from "sha256"

// 必须与 OpenList/AList 的 StaticHash 一致：sha256(`${pwd}-${固定盐}`)。
// 换成 argon2 等算法会让既有账号口令、备份导入全部失效，不要改这个盐或算法。
const hash_salt = "https://github.com/alist-org/alist"

export function hashPwd(pwd: string) {
  return sha256(`${pwd}-${hash_salt}`)
}
