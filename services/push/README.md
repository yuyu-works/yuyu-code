# 鱼鱼 Code 推送网关

[English](README.en.md) · **简体中文**

跑着鱼鱼 Code 的电脑（桌面应用或守护进程）在你离开时通知配对的 iPhone 或 iPad：有请求等你回答、一轮对话结束、运行失败。电脑把每条通知用设备的公钥封好发到这里，网关核对是谁发的，再交给苹果的推送服务（APNs）。网关看不到通知的内容。

协议见主机端的 [`src/shared/remote/push.ts`](../../src/shared/remote/push.ts)。Kettu 自己的网关没有公开，这个是鱼鱼 Code 写的；测试直接读主机端的测试向量（`src/shared/remote/push-vectors.json`），协议改了，一个 PR 改两头。浏览器的网页推送由主机直接发，网关只管苹果设备。

## 检查什么

每个 `POST /v1/push` 依次检查：

1. 客户端地址：每秒最多 10 条，可以先突发 200 条（IPv6 按 /64 算一个地址）；
2. 请求体长度：最多 8,192 字节；
3. 主机的 Ed25519 公钥（`Kettu-Host-Key`）和签名（`Kettu-Signature`）：签的是 `kettu-push-request/1`、网关的 origin、主机 id 和请求体，各占一行，签名只对这个网关的这份请求体有效；
4. 请求体：按主机端的 `parsePushRequest` 读；里面的时间和网关的时钟差不超过五分钟；
5. 主机：每秒最多 1 条，可以先突发 60 条；
6. 访问令牌（`Authorization: Bearer`）属于哪个账号：问账号服务，答复留五分钟，拒绝留 30 秒；
7. 账号：每秒最多 2 条，可以先突发 120 条。

拒绝时返回 `{"error": <原因>}`，和主机端的 `PushRefusal` 一致：

| 状态码 | 原因           | 什么时候                                                    |
| ------ | -------------- | ----------------------------------------------------------- |
| 400    | `malformed`    | 请求体不是推送请求                                          |
| 401    | `unauthorized` | 公钥、签名或时间对不上                                      |
| 403    | `signed_out`   | 访问令牌不属于已登录的账号                                  |
| 410    | `unregistered` | 苹果不再接受这个令牌，主机会删掉它                          |
| 413    | `too_big`      | 请求体超过 8,192 字节                                       |
| 429    | `too_many`     | 这个地址、主机或账号推得太多，或者苹果嫌发给这个令牌的太多；带 `Retry-After` |
| 502    | `apns`         | 苹果拒收或连不上                                            |
| 503    | `unavailable`  | 账号服务暂时答不上来；带 `Retry-After`                      |

主机遇到 429 和 5xx 会重试，其余的不重试。

## 发给苹果的是什么

封好的信封原样转过去。App 的通知服务扩展打开它之前，或者打不开时，通知显示 App 字符串表里的兜底文字。

| 推送     | `apns-push-type` | Topic                                 | 优先级 | 载荷                                                                                                    |
| -------- | ---------------- | ------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------- |
| 提醒     | `alert`          | bundle id                             | 10     | `aps.alert` 用 `push.fallback.title`、`push.fallback.body`，带 `sound`、`mutable-content`；`sealed` 和 `aps` 并列；主机给的标签作 `apns-collapse-id` |
| 后台     | `background`     | bundle id                             | 5      | `aps.content-available`；`sealed` 和 `aps` 并列                                                          |
| 实时活动 | `liveactivity`   | bundle id 加 `.push-type.liveactivity` | 10     | `aps.content-state.sealed`，`timestamp` 和 `stale-date` 按网关的时钟；开始时另带 `WaitingRequestsAttributes` 的 `attributes.sealed`，和用 `push.activity.title`、`push.activity.body` 的提醒；结束时立刻消失 |

提醒按主机给的 `ttl` 过期（没给就是一天），实时活动的推送在它过期时过期，其余一小时。APNs 返回 `410`、`BadDeviceToken` 或 `DeviceTokenNotForTopic` 时答 `unregistered`，主机删掉这个令牌，App 下次连上时会重新发来。

## 运行

设置都从环境变量读；监听的是明文 HTTP，前面要有一个反向代理，在主机推送的 origin 上提供 TLS：

| 变量                    | 默认值                               | 说明                                                             |
| ----------------------- | ------------------------------------ | ---------------------------------------------------------------- |
| `PUSH_LISTEN`           | `:8080`                              | 监听地址                                                         |
| `PUSH_ORIGIN`           | `https://yuyu-code-push.anzhiyu.com` | 主机推送并签名的 origin，多个用逗号隔开                          |
| `PUSH_VERIFY_URL`       | `https://code.anzhiyu.com/api/v1/me` | 账号服务验令牌的地址：https，或者回环地址上的 http               |
| `PUSH_VERIFY_SECRET`    |                                      | 放在 `X-Push-Verify-Secret` 里发过去，给要密钥的验令牌接口用     |
| `PUSH_APNS_KEY_FILE`    |                                      | Apple 开发者账号里生成的 `.p8` 密钥                              |
| `PUSH_APNS_KEY_ID`      |                                      | 它的 Key ID                                                      |
| `PUSH_APNS_TEAM_ID`     |                                      | Team ID                                                          |
| `PUSH_APNS_TOPIC`       | `com.anzhiyu.yuyucode.ios`           | iOS App 的 bundle id                                             |
| `PUSH_CLIENT_IP_HEADER` |                                      | 代理放客户端地址的请求头，比如 `X-Real-IP`：在代理后面一定要设，不然所有推送都算在代理的地址上；没有代理时别设，不然客户端能自己填地址 |
| `PUSH_DRY_RUN`          |                                      | 设为 `1` 时照常检查、记日志，但不发给苹果，不需要密钥           |

验令牌的接口返回 200 和 `{"account": {"id": …}}`（`/api/v1/me` 就是这样），或者 `{"accountId": …, "expiresAt": …}`，`expiresAt` 是毫秒数或 RFC 3339；令牌不属于已登录的账号时返回 401 或 403。中继的 `KETTU_RELAY_VERIFY_URL` 读的也是这两种。

用 Docker：

```sh
docker build -t yuyu-push services/push
docker run -d --name yuyu-push --restart unless-stopped -p 127.0.0.1:8080:8080 \
  -v /etc/yuyu-push/AuthKey.p8:/run/secrets/apns.p8:ro \
  -e PUSH_APNS_KEY_FILE=/run/secrets/apns.p8 -e PUSH_APNS_KEY_ID=<key id> -e PUSH_APNS_TEAM_ID=<team id> \
  -e PUSH_CLIENT_IP_HEADER=X-Real-IP yuyu-push
```

容器以用户 65532 运行，它要能读到密钥。一把密钥同时用于正式和沙盒环境，每个请求自己说用哪个。运行时 `GET /healthz` 返回 200。日志里每条推送记主机、账号、类型、令牌的前八个字符和苹果的答复，不记访问令牌和信封。

## 开发

```sh
cd services/push
go test ./...
go build -o /tmp/yuyu-dev/bin/yuyu-push .
```

[`tools/yuyu/README.md`](../../tools/yuyu/README.md) 里有和其他本机服务一起、以试运行方式跑它的做法，开发版的主机可以往它发。

## 许可

[AGPL-3.0](../../LICENSE)，和鱼鱼 Code 其他部分一样。
