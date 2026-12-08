# cfnew-node

一个 Node 进程，只依赖 `ws`，跑 VLESS + WS + XHTTP。订阅格式和优选地址跟 CFnew 面板一个路子，变量名也一样。

我是在 Enzonic Deploy 的免费档上搭的。平台给 HTTPS 和 `<项目名>.enzonic.dev` 域名，前面就是 Cloudflare，所以优选 IP 直接能用。XHTTP 走同一个 HTTPS 端口，不用额外开端口。

## 部署

1. 把仓库打成 zip，或者整个文件夹拖进 New project 的 Upload 页。平台会认出 Node.js Server，启动命令是 `node server.js`。
2. 环境变量加一个 `u`，值是你的 UUID，在终端执行 `uuidgen` 就能生成一个。
3. 起个项目名，部署。

别的平台只要能跑 `npm start`、给 HTTPS 域名、支持 WebSocket 或普通 HTTP 长连接，做法一样。端口读平台注入的 `PORT`，没有就用 3000。

## 订阅

先用浏览器打开 `https://<域名><SUB_PAGE_PATH>`，默认是 `/<UUID>`；页面会列出下面几条订阅地址。`SUB_PAGE_PATH` 只改这个展示页面的路径，订阅内容地址仍然是 `https://<域名>/<UUID>/sub`。

- `https://<域名>/<UUID>/sub`：base64，v2rayN、Karing、Shadowrocket 用；默认 `xhttp=1`，只输出 XHTTP 节点，`xhttp=0` 时只输出 WS
- 后面加 `?target=clash`：Clash Verge、FlClash 这类 mihomo 客户端用，带「自动选择」分组，同样跟随 `xhttp` 开关
- 后面加 `?target=singbox`：Karing 这类魔改 sing-box 用；跟随 `xhttp` 开关，默认输出 XHTTP 节点
- 后面加 `?target=singbox-ws`：官方 sing-box 用；它不支持 XHTTP，所以始终只输出 WS 节点

WS 节点路径是 `/?ed=2048`，开了 early data。XHTTP 默认路径是 `/xhttp-<UUID前8位>`，模式是 `packet-up`。`h3=1` 时 XHTTP 全局用 HTTP/3，节点名带 `-XHTTP-H3`。

想让页面路径不带 UUID，可以设 `SUB_PAGE_PATH=/links` 或 `SUB_PAGE_PATH=my-links`，然后打开 `https://<域名>/links`。支持多级路径，前面有没有 `/` 都行。原来的 `/<UUID>` 不再显示链接页，但 `/<UUID>/sub` 订阅内容地址不受影响。

## XHTTP / H3 开关

- `xhttp=1`：默认，订阅只输出 VLESS + XHTTP，不输出 WS
- `xhttp=0`：订阅只输出 VLESS + WS
- `h3=1`：XHTTP 全局用 HTTP/3；默认 `h3=0`，用 h2/http1.1

`h3=1` 时只输出 TLS 节点，因为 HTTP/3 需要 TLS。服务端只实现 `packet-up`：上行是多个 POST，下行是一个长 GET，和 Xray 的实现一致。TCP 全部转发；UDP 还是只转发 53 端口的 DNS。

客户端支持情况：

- v2rayN / v2rayNG、Shadowrocket：支持
- Karing：支持，走它自己改的 sing-box 内核；VLESS-XHTTP 从 1.2.9 起，建议 1.2.16 以上（修了上传问题），当前稳定版 1.2.26
- mihomo / Clash Meta 1.19.22+：支持，配置里是 `network: xhttp` + `xhttp-opts`
- 官方 sing-box：不支持 XHTTP，用 `?target=singbox-ws`；不要用 `?target=singbox`，官方内核不认识 `transport.type=xhttp`

h3 只作用于客户端到 Cloudflare 这一段，Cloudflare 回源仍然是 HTTP/1.1 或 h2，Node 源站本身不跑 h3。需要客户端支持 h3（mihomo 可以配 `alpn: [h3]`，Karing 的 h3 没实测），而且 UDP 被封时会直接失败，所以默认不用 h3。

`XHTTP_PATH` 改完要重新导入订阅；旧链接不会自动跟着变。`XHTTP_HOST` 只在想让 XHTTP 走另一个域名时用，只写域名，不带协议、端口和路径。

旧变量 `XHTTP_ENABLE` 仍兼容 `xhttp`；旧 `XHTTP_ALPN=h3` 仍能识别 h3。新配置建议只用 `xhttp` 和 `h3`。

## 优选地址

默认和 CFnew 面板一样，订阅里有三类地址：

- 原生地址，就是你的项目域名
- 8 个直连优选域名
- 微测网站上按移动、联通、电信分好的优选 IP，IPv4、IPv6 各 15 条，节点名是「移动-HKG-01」这种

这份 IP 读的是 cfnew-panel 仓库 `preferred-data` 分支里的快照，最多 5 分钟读一次，读不到就用仓库里带的 `preferred-catalog.json`。同一份快照里还有 VPS789 网站的优选榜单，默认不用，要的话在 `yxURL` 里切。

默认只出 TLS 节点，没写端口的地址走 443。

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `u` | 必填，你的 UUID。写成 `UUID` 也认 |
| `yx` | 手填优选，逗号分隔，格式 `地址[:端口][#备注]`。填了就只用手填的 |
| `yxURL` | 在线优选列表的地址，逗号分隔。写 `cfnew:ip=20&domain=10` 换成 VPS789 榜单，档位有 10、20、100 |
| `epd` `epi` `egi` | 优选域名、优选 IP、在线优选列表三个开关，默认开，填 `no` 关 |
| `ipv4` `ipv6` | 微测优选 IP 里要不要 IPv4、IPv6，默认都要 |
| `ispMobile` `ispUnicom` `ispTelecom` | 微测优选 IP 里要不要移动、联通、电信，默认都要 |
| `dkby` | 默认 `yes`。填 `no` 会多出 80 这类明文端口的节点 |
| `yxby` | 填 `yes` 关掉优选，只留原生地址 |
| `SUB_HOST` | 订阅里写的域名，默认从请求头里取 |
| `SUB_PAGE_PATH` | 订阅链接展示页路径，默认 `/<UUID>`；只改页面，不改 `/<UUID>/sub` 内容地址 |
| `WS_PATH` | WebSocket 路径，默认 `/` |
| `xhttp` | 默认 `1`，全部输出 XHTTP；填 `0` 全部输出 WS |
| `h3` | 默认 `0`；填 `1` 时 XHTTP 全局用 HTTP/3，只输出 TLS 节点 |
| `XHTTP_PATH` | XHTTP 路径，默认 `xhttp-<UUID前8位>`。改完要重新导入订阅 |
| `XHTTP_HOST` | XHTTP 链接里用的域名，默认跟订阅域名一样。只写域名 |
| `XHTTP_IDLE_MS` | XHTTP 会话空闲回收时间，默认 300000（5 分钟） |

别用 `HOST` 这个名字。Enzonic 会把它设成监听地址 `0.0.0.0`，自己加同名变量也盖不住。我第一次就是这样拿到一份全是 `0.0.0.0` 的订阅。

## 测过什么

2026-12-07 部署在 Enzonic Deploy 免费档上，从一台日本 VPS 用 sing-box 1.14.8 拉订阅，每个 WS 节点单独测 `generate_204`，39 个 TLS 节点全通。当时明文节点也开着，加上它们一共 78 个，也全通。

2026-12-08 本地用 Xray 26.11.9 测 XHTTP：TCP 下载 10MB、上传 10MB（本地回环目标）、UDP DNS、10 个并发会话都通过；WS + early data 回归也通过。

2026-12-08 验证开关模式：`xhttp=1` 只输出 XHTTP，`xhttp=0` 只输出 WS；`h3=1` 输出 `alpn=h3` 且只保留 TLS 节点；`target=singbox` 跟随开关输出 `transport.type=xhttp`，`target=singbox-ws` 始终输出 WS。Karing 实际导入和 h3 回源都没有实测，只验证了订阅结构。

2026-12-08 验证 `SUB_PAGE_PATH=/links`：`/links` 正常显示订阅链接，原 `/<UUID>` 不再显示链接页面，`/<UUID>/sub` 订阅内容仍正常返回。

出口是美国俄勒冈的 OVH，单线程下 50MB 大约 5MB/s。

Karing 还没在真机上导入过；它和 Xray 一样走 packet-up，建议用 1.2.16 以上实机确认。Clash 格式只用 mihomo 1.19.34 做过配置检查，没真跑流量。v2rayN、Shadowrocket 没测。

## 已知限制

- UDP 只转发 53 端口的 DNS，别的 UDP 不转发。
- 官方 sing-box 不支持 XHTTP；`?target=singbox` 是给 Karing 这类 fork 的，官方客户端要用 `?target=singbox-ws`（仅 WS）。
- `h3=1` 依赖客户端支持 h3 和 UDP/443；网络封 UDP 时会连不上，改回 `h3=0` 即可。
- 2026-12-08 实测 Enzonic 分配的 `*.enzonic.dev` 域名 HTTP/3 握手失败（`CRYPTO_ERROR 0x128`），同一域名 h2 正常；在 Enzonic 上请保持 `h3=0`，要试 h3 需换一个支持 HTTP/3 的域名。
- Karing 旧版本导入 XHTTP 后上传可能卡住，升级到 1.2.16 以上。
- 2026 年 12 月部署时，Enzonic 免费档每月 150GB 流量。闲置多久会被停、冷启动要多久，还没测。
- 2026 年 12 月看 Enzonic 的 [服务条款](https://enzonic.com/terms)，里面写着允许跑代理，但免费机器不许装哪吒探针，也不许把程序改个名字藏起来。
- 换别的平台，先去看它的条款允不允许跑代理。

## 许可

优选和订阅部分移植自 [cfnew-panel](https://github.com/byJoey/cfnew-panel)，许可证跟它一样，见 [LICENSE](LICENSE)。

XHTTP 的 packet-up 传输实现参考并改编自 [eooce/serverless-xhttp](https://github.com/eooce/serverless-xhttp)（MIT），完整声明见 [NOTICE.md](NOTICE.md)。
