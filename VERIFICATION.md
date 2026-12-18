# Emby 验证记录

本次只修改插件仓库。Android 以实际插件加载器、JS 运行时、网络策略和播放器实现为准。下表区分已运行的测试与静态核对。

## 1.0.1 视频兼容性修复

本次针对普通账号允许原片直出、没有转码权限的服务器验证。测试只在内存中处理远端媒体信息，仓库中的样例均为合成数据。

| 项目 | 结果 |
| --- | --- |
| 发布包回归 | 34/34 通过，新增同站播放授权、不同账号和媒体源防混用、多音轨、转码限制、歌手接口兼容与首页部分失败用例 |
| Android 脚本与登录页 | 原样的 QuickJS 和 `coda-host.js` 通过 8 次基本调用。Chromium 配合 `coda-page.js` 在三种尺寸下通过两种流量选择测试 |
| 原片授权 | 4 个视频样本均返回与当前媒体源和播放会话匹配的地址。先校验服务器提供的原片路径、媒体 ID 及查询参数，再使用已登录服务器的 API 根地址。外部主机、其他账号的令牌和任意文件路径均不采纳 |
| 视频数据 | 使用发布包和 Android 脚本运行时取得 MP4、MKV 播放地址。依次请求开头 4 KiB 与中段 64 KiB，均返回 HTTP 206，范围和字节数一致。FFmpeg 从 MKV 样本识别 AAC 和 E-AC-3 并成功解码 AAC |
| 大型媒体库 | 限定视频库查询，省略首页总数统计。一个栏目失败时保留其他结果。歌手接口 404 后使用当前用户的 `MusicArtist` 查询，成功返回 |

单独从文件中段开始请求时也观察到慢响应和超时，连续多次请求曾遇到 HTTP 429。原片将完整容器交给 Coda，插件无法强制选择某一条音轨或替设备添加解码器。HTTP 验证使用 Node 网络适配器，未操作 Android 真机进度条。未获得音频转码权限时，插件会尊重「只传音频」选择，不会自动切换为高流量模式。

## 1.0.0 基线测试

| 验证 | 结果 | 覆盖范围 |
| --- | --- | --- |
| 安装包和接口回归 | 25/25 通过 | 从 ZIP 加载脚本。含地址规范化、认证错误、会话恢复、跨账号隔离、切换后的旧响应、Connect 模拟、音视频选源、只读列表与 1,203 首曲目的分页 |
| Android 安装解析 | 通过 | 在 JVM 上编译当前 Android 的 `PluginIndexStore`、`PluginArchive`、`PluginManifest`、`PluginExtensions` 等代码，检查索引、更新描述、兼容性、SHA-256、解包、权限和交互登录声明。非安装路径的网络与诊断依赖用替身，未安装 APK |
| Android 脚本 | 7 次基本调用通过 | 用当前 Android 仓库的 QuickJS 2026-06-04 和原样的 `coda-host.js` 运行发布包。Node 代替 JNI、Binder、编解码、网页和 HTTP 服务 |
| 登录页 | 3 种尺寸通过 | Chromium 配合 Android 的 `coda-page.js`。320×640、390×844、850×550，浅色和深色。验证切换入口、清空密码、HTTP 确认、服务器选择、重试和关闭。表单自身未发出网络请求 |
| Emby Server 4.10.3.0，HTTP | 30 次调用通过 | 临时非管理员账号，直连带端口的服务器 |
| 同一服务器，HTTPS 反代 | 30 次调用通过 | 本地信任测试证书，带端口和两层子路径 `/proxy/music/`，保留范围请求 |

两组 Emby 测试均使用发布包和上述 QuickJS 环境，覆盖登录、恢复、用户验证、音乐和视频检索、曲目回查、专辑与歌手详情、歌单、收藏、首页、取流及登出。登出后再次使用旧会话返回无效。测试服务仅在隔离环境中使用回环地址，网络由测试适配器转发。Android 的地址审批、DNS、TLS 信任与 WebView 隔离仍需设备验证。

## 播放和跳转

用 FFmpeg 生成 122 秒的测试媒体。插件先读 `/Items/{id}/PlaybackInfo`，按实际 `MediaSourceId` 构造 Emby 官方 `/Audio/{id}/stream.{container}` 地址，再通过 `playback.audio@1` 返回 Coda 的 `AudioSource`。

| 输入 | 实际输出 | 网络跳转 |
| --- | --- | --- |
| MP3 | 原始 MP3 | HTTP 206，跳至第 87 秒后解码通过 |
| FLAC | 原始 FLAC | HTTP 206，跳至第 87 秒后解码通过 |
| MP4 视频 | 原始 H.264 + AAC，取 AAC 音轨 | HTTP 206，跳至第 87 秒后解码通过 |
| WMA | 转码为单音轨 MP3 | HTTP 200，解码通过，未验证可拖动 |
| MP4，勾选只传音频 | 转码为单音轨 MP3 | HTTP 200，解码通过，未验证可拖动 |

对三种直出逐一请求 `Range: bytes=200000-204095`，验证 `Content-Range`、总大小及 4,096 字节均与完整响应相符。另用只转发原始范围请求的测试代理隐藏令牌，检查 FFmpeg 跳到第 87 秒时有非零偏移的范围请求且能解出非静音 PCM。五种输出都使用 ffprobe 核对音轨，并在完整文件第 62 秒解码。未在 Android 设备上操作进度条。

## 宿主实现与缺口

| 只读基线 | 核对内容 |
| --- | --- |
| Android 当前实现 `29573e8`，插件宿主 0.1.8 | `ScriptAccounts`、`PluginLoginPage`、`ScriptDomain`、`ScriptDiscovery`、`ScriptCollectionTracks`、`PluginNetworkPolicy`、`PluginAudio`、`PluginMedia`、`OfficialAudio` 和播放缓存。另核对[公开 Android 版](https://github.com/FeoEarth/CodaAndroid/tree/ab8bfc0)的运行时和关键适配器 |
| [原版 Coda](https://github.com/Wow-CaiCai/Coda/tree/1e8deb6) 0.1.7 | SDK、`PluginWebPage.swift`、`ScriptPlatform.swift`、`ScriptAudioSource.swift` 的登录、对象和播放约定 |
| Windows `73c85ea`，插件宿主 0.1.7 | `WebWindow.kt`、`WebPolicy.kt`、`Accounts.kt`、`Streams.kt` 的网页登录、凭证和播放解析 |

- **登录与网络**　Android 需要 `android.interactiveLogin`、网页及网络授权，并要求 WebView 支持独立配置、Cookie 信息和网页消息监听。Android 和 Windows 可在隔离文档运行随包表单。原版可能实际加载固定版本的 `plugin.json`，需能访问 GitHub Raw。通配域名不解除 IP、局域网或明文限制。
- **会话与缓存**　以规范化 API 根地址、服务器 ID、本地用户 ID 的 SHA-256 前 128 位标记账号与媒体 ID。同一账号换反代地址也会隔离。Android 按插件激活会话保留短期播放解析结果，持久媒体缓存由宿主绑定曲目标识与账号版本。插件没有额外磁盘缓存，无法主动清除宿主的历史记录或缓存文件。
- **播放**　当前原生播放接口没有自定义 HTTP 请求头通道。API 请求走认证头，只有播放 URL 带用户令牌。封面不附令牌，受认证或主机策略限制时可能不显示。直出视频使用原容器，实际可用性取决于设备的提取器和音轨解码器。
- **进度**　v1 没有让插件接管拖动的回调。Android 对导入流会核实实际时长，转码测试返回的流缺少可用长度与字节定位，可能在播放前被拒绝。直出时请让反代保留范围响应。插件不虚构长度、时长或范围支持。
- **未验证**　Connect 登录、列表、服务器身份核对、交换、重连和撤销用协议模拟覆盖。未使用真实云账号。未运行完整的 Android、Windows 或 Apple 客户端。原版和 Windows 只做了代码核对。

协议依据包括 Emby 的[用户认证](https://github.com/MediaBrowser/Emby.SDK/blob/45e7301/Documentation/doc/restapi/User-Authentication.html)、[Emby Connect](https://github.com/MediaBrowser/Emby.SDK/blob/45e7301/Documentation/doc/restapi/Emby-Connect.html)、[音频流](https://github.com/MediaBrowser/Emby.SDK/blob/45e7301/Documentation/doc/restapi/Audio-Streaming.html)以及 Emby Web 的 Connect 表单请求格式。

## 复现

使用 Node.js 20 或更新版本。构建脚本从 `plugin.json` 读取插件版本，生成 ZIP、订阅索引、更新描述和 SHA-256 文件。安装包只包含清单、主脚本和登录页脚本。索引和更新描述引用与版本对应的 Git 标签。

```sh
npm ci
npm run build
npm test
sha256sum -c SHA256SUMS
```

以下两项在 Linux 运行，需 GCC、系统 Chromium 和只读 Android 源码。可用 `CHROMIUM` 指定浏览器路径。

```sh
CODA_ANDROID=../Coda_Android npm run test:android
CODA_ANDROID=../Coda_Android npm run test:ui
```

[真实 Emby 集成测试](test/android.js)另需 FFmpeg 和 ffprobe。测试脚本只接收回环测试服务，会读取短样本的完整流并登出。用临时普通用户搭建独立媒体库，准备标题含 `Coda` 的上述四类文件，专辑、歌手与歌单名称含 `Test`，收藏曲目、专辑和歌手，确保所有测试库和歌单都非空。设置 `EMBY_TEST_URL`、`EMBY_TEST_USER`、`EMBY_TEST_PASSWORD` 后运行 `npm run test:android`。HTTPS 测试通过 `NODE_EXTRA_CA_CERTS` 指定测试 CA。不要提交凭证或使用生产媒体库。

设备验收时可用两个同名账号连接不同服务，分别播放相同条目 ID 的媒体，切换账号并恢复队列。用直出 MP3、FLAC 和 MP4 分别前后拖动，检查暂停、锁屏续播和进度。再验证 Connect 选服、重启恢复及撤销后失效。
