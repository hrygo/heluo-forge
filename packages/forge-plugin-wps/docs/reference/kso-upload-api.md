# KSO 文件上传：官方字段速查

> 来源：WPS 开放平台《文件传输》三篇（内网文档站 `https://v7.kso.net/developer/document/app/wps365/server/yun-doc/file-transfer/`）
> 核对日期：2026-12-10 · 适用版本：`>= v7.0.2411a.20241114`
>
> 这份是**摘录**，只保留实现需要的字段与约束。字段含义有疑问时以官方页面为准。
> 早期版本这里写的是"官方只给流程不给字段"——那句话是错的，官方是字段级的。

## 流程

```
① POST /v7/drives/{drive_id}/files/{parent_id}/request_upload    领取投递位（文件尚未落地）
② 按 ① 返回的 store_request 把字节投给对象存储                    （不带 KSO 签名、不带 Bearer）
③ POST /v7/drives/{drive_id}/files/{parent_id}/commit_upload     提交（文件这时才进目录）
```

注意事项（官方「文件传输概述」）：

- ① 里的 `size` 必须与 ② 实际发送的字节数一致；
- 服务端调用 ② 时要把文件大小塞进 `Content-Length`；
- 单块上传上限 5TB；网关有 2 小时超时，带宽不够的大文件会因超时失败。

## ① request_upload

签名 `KSO-1`，权限 `kso.file.readwrite`（应用授权与用户授权都要）。

**路径参数**

| 名称 | 类型 | 必填 | 说明 |
|---|---|---|---|
| drive_id | string | 是 | 云盘 id，≤1024 |
| parent_id | string | 是 | 父目录 id，根目录为 `0` |

**请求体**

| 名称 | 类型 | 必填 | 说明 |
|---|---|---|---|
| name | string | 是 | 文件名（含后缀），禁用 `\/:*?"<>|`，长度 1–240 |
| size | int64 | 是 | 文件字节数 |
| hashes | object[] | 否 | 完整性校验，≤1024 项 |
| ∟ sum | string | 是 | 哈希结果 |
| ∟ type | string | 是 | 仅 `sha256` |
| parent_path | string[] | 否 | 父路径（不存在则创建） |
| on_name_conflict | string | 否 | `fail` / `rename` / `overwrite` / `replace`，**默认 `rename`** |
| on_parent_path_conflict | string | 否 | `rename` / `overwrite`，默认合并；更新文件时忽略 |
| method | string | 否 | `PUT` 或 `WPS3 POST`（私有化默认 `WPS3 POST`） |
| file_id | string | 否 | **更新上传时指定文件 id** |

**响应**

| 名称 | 类型 | 说明 |
|---|---|---|
| data.id | string | **上传标识**，给 ③ 用（不是文件 id） |
| data.store_request | object | ② 的投递参数 |
| ∟ method | string | `PUT` / `WPS3 POST` |
| ∟ url | string | 投递地址（预签名，含凭证） |
| ∟ headers | object[] | `[{name, value}]`，原样带上 |
| ∟ body_params | object[] | `[{name, value}]`，表单字段；空数组表示裸 body |
| data.store_response_keys | object | ③ 要回传哪些字段 |
| ∟ header_keys | string[] | 从 ② 的**响应头**取（典型 `X-Wps3-Info-Token`） |
| ∟ body_keys | string[] | 从 ② 的**响应体**取 |

## ② 上传实体文件

- 地址与方法：① 的 `store_request.url` / `store_request.method`
- 请求头：① 的 `store_request.headers` 原样带上（`Content-Type`、`X-Amz-Date`、`X-Amz-Content-Sha256`、`Authorization`）
- 请求体：二进制实体文件
- 签名：**无**（地址自带一次性凭证；多带 KSO 签名头反而会被拒）
- 响应：按 `data.store_response_keys.header_keys` 列出名字，从**本次响应头**取值

`WPS3 POST` 含空格，不是合法的 HTTP 方法名。它是"按 WPS3 表单协议 POST"的协议标识，实际动词是 `POST`；`body_params` 为空数组时就是裸 body 直发。

## ③ commit_upload

签名 `KSO-1`，权限 `kso.file.readwrite`。

**请求体**

| 名称 | 类型 | 必填 | 说明 |
|---|---|---|---|
| id | string | 是 | ① 的 `data.id`（上传标识） |
| store_response | object[] | 是 | ② 里按 `header_keys` 取到的回传值 |
| ∟ name | string | 是 | 回传字段名 |
| ∟ value | string | 是 | 回传字段值 |

```json
{ "id": "string", "store_response": [{ "name": "X-Wps3-Info-Token", "value": "string" }] }
```

**响应**：`data` 是一个完整文件对象，其中 `data.id` 才是**文件 id**，另有 `version`、`size`、`mtime`、`created_by`、`modified_by`、`hash{sum,type:"s2s"}` 等。

## 与本插件的关系

- 三个阶段在 `src/kso-client.mjs` 的 `requestUpload` / `putObject` / `commitUpload`，形状由 `test/upload-wire.test.mjs` 钉住。
- 覆盖已有文件走 `file_id`（官方语义是"更新上传"），同名兜底靠 `on_name_conflict: overwrite`。协议里**没有** `If-Match`/版本前置条件，所以"别人改过没有"必须由客户端自己判——见设计文档 §6.2。
- 现场核对某个实例是否合规：`node scripts/probe-upload.mjs --commit`（会真的写一个 `probe-*.txt`，记得删）。
