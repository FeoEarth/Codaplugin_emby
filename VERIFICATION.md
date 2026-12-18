# Emby 验证记录

只修改插件仓库。原版 Coda、Android 与 Windows 的宿主代码均只读。以下分别记录执行过的测试、源码核对和仍需真机确认的范围。

## 1.0.6 放宽视频取流条件

Android 当前代码 `29573e8` 的 `PluginPolicy.kt` 把 `no-stream` 和 `not-found` 都显示为「没有可用的完整音源」。旧版脱敏日志有 HTTP 200 后插件报 `no-stream` 的记录。该提示本身无法判断是媒体信息不全、服务器拒绝、接口缺失还是其他问题。宿主后续的原生探测另由 `PluginAudio.kt` 和 `OfficialAudio.kt` 处理。Windows `73c85ea` 的 `Streams.kt` 允许省略格式和时长，实际时长还需通过媒体探测。

### 插件改动

- 默认听视频时，将容器、编码和音轨列表用于版本排序。缺少音轨信息时保留直出候选。原版 Coda 遇到兼容风险仍优先选兼容版本或明确可用的音频转码。无法转码时，即使只有 MKV 或非常见首轨也交给原生播放器尝试。「只传音频」始终禁止回退原片。
- 按 [Emby 视频流接口](https://dev.emby.media/doc/restapi/Video-Streaming.html) 支持带扩展名和无扩展名的静态请求。支持常见容器别名、含完整反代子路径的原片地址、`Static=True`、版本标记和零起点。单一媒体源缺少源 ID 时，只有明确允许直出且绑定当前条目才会使用服务器默认版本。缺失时长先读播放信息，必要时再查一次当前用户的条目详情。
- 远端存储须明确允许直出。没有提供直出地址时，只有条目标识匹配或有当前播放会话与媒体源标识，才会向已登录服务器请求静态视频。插件不会打开 `Path` 或把令牌发到其他初始主机。拒绝冲突的票据、条目、会话和用户标识。对视频的 GET 播放信息请求，只有 404、405 或缺少媒体源时才尝试一次 POST，不自动打开直播流。

### 同组样本对照

使用 1.0.5 与 1.0.6 两个压缩包，在相同的模拟接口上逐一运行 [video.test.js](test/video.test.js) 开头的 9 组异常元数据。覆盖缺失音轨、容器别名、非常见封装、非标准媒体源 ID 和未知编码。每组均模拟允许直出且没有转码权限。数字表示成功生成当前服务器静态视频地址的组数。这些专门挑选的边界样本不能代表真实媒体库的播放成功率。

| 宿主配置 | 1.0.5 | 1.0.6 |
| --- | --- | --- |
| Android | 2/9 | 9/9 |
| Windows | 2/9 | 9/9 |
| iOS | 0/9 | 9/9 |
| macOS | 0/9 | 9/9 |

### 发布包验证

| 项目 | 结果 |
| --- | --- |
| 自动化 | 93 项通过。含同一播放信息请求合并、404 和 405 回退、账号和条目隔离、拒绝转码、只传音频及错误票据 |
| Android 和 Windows | 在 Linux 分别编译两端的 QuickJS 2026-06-04，加载各自的原版 `coda-host.js`。Android 完成 17 次调用，Windows 完成 9 次。均覆盖 GET 405 后 POST 成功、无扩展名直出和补取时长。Android 的 Chromium 登录测试三种尺寸通过 |
| 原版 Coda | WebKit 26.5 加载原版 `1e8deb6` 的 JavaScriptCore 预加载脚本。iOS、macOS 各通过 4 次登录流程与 25 次模拟 API 调用，含 GET 404 后 POST 返回只有画面轨信息、禁转码的 Matroska 原片 |
| 回环跳转 | 用真实的 100 秒 H.264 + AAC MP4 模拟接口只列画面、无容器、无时长、仅支持 POST。四种配置均取回真实时长，返回无扩展名静态地址。FFmpeg 对每个地址均取得非零偏移的 206 响应，跳到第 87 秒后解出非静音音频。另有 Apple 两种配置下 MP3、FLAC、MP4 的 6 次跳转通过 |
| 持续读取 | Android 分段读取模拟中的 72 次范围请求解出约 100 秒音频。该测试使用本地限速与模拟停顿，不代表公网速度 |

本版验证使用本地样本和模拟账号，未复测用户的临时服务器。未运行四端完整客户端。实际解码、系统网络策略、Android 对整曲时长的核验和网络缓冲仍由宿主及设备决定。

## 1.0.5 原版 Coda（iOS 和 macOS）

### 宿主核对

基线为 [Wow-CaiCai/Coda 的 1e8deb6](https://github.com/Wow-CaiCai/Coda/tree/1e8deb626ff2b2d270bd967a2a9e1c8f674b8c4c)，宿主版本 0.1.7。原版、Android 和 Windows 使用同一个插件包，按 `coda.device.platform` 识别平台。

- [插件管理和运行时](https://github.com/Wow-CaiCai/Coda/tree/1e8deb626ff2b2d270bd967a2a9e1c8f674b8c4c/Sources/Coda/Core/Plugins)　核对插件源的 `plugins` 数组、压缩包 SHA-256、权限、域名、注册能力以及内置的 `PluginHostPreload.swift`。原版向插件传递 `ios` 或 `macos`，登录凭证只保留字符串字段。
- [网页登录](https://github.com/Wow-CaiCai/Coda/blob/1e8deb626ff2b2d270bd967a2a9e1c8f674b8c4c/Sources/Coda/Features/Pages/Plugins/PluginWebPage.swift)　`openPage` 要求真实的 HTTPS 地址。按 GitHub Raw 实际响应的沙箱策略在 WebKit 复现了旧表单无法提交。原版改为通过 jsDelivr 加载本仓库提交 `2280c92` 的纯文本。插件在显示表单前检查顶层窗口、地址、文档类型与标记，表单逻辑来自包内 `login.js`。
- [账号](https://github.com/Wow-CaiCai/Coda/tree/1e8deb626ff2b2d270bd967a2a9e1c8f674b8c4c/Sources/Coda/Core/Storage)　保存、启用和校验账号可以分开进行。插件在 `restoreSession` 时切换。校验其他账号会先核对服务器身份，不替换当前会话。关闭账号清空插件内的会话，显式 `revoke` 才向对应的服务器请求注销。Connect 激活时复用有效令牌，过期后通过 `refreshSession` 把更新结果交还宿主。
- [浏览和取流](https://github.com/Wow-CaiCai/Coda/blob/1e8deb626ff2b2d270bd967a2a9e1c8f674b8c4c/Sources/Coda/Core/Plugins/ScriptPlatform%2BCapabilities.swift)　原版一次索取整张歌单，探索的游标始终增加 50。媒体库入口分组，真实歌单和专辑按 Emby 返回的顺序读取。歌单标为只读，插件未注册写操作。
- [原生音频读取](https://github.com/Wow-CaiCai/Coda/tree/1e8deb626ff2b2d270bd967a2a9e1c8f674b8c4c/Sources/Coda/Core/Player/Streaming)　核对 `AudioPlaybackFormat`、`AudioFileType`、`RemoteAudioSource` 和 `RemoteMp4Restructure`。原版会探测第一条音轨，自行请求字节范围和处理 MP4 索引。插件选择首轨兼容的 MP4 系列版本，未使用 Android 的分段或节点直达功能。没有兼容版本时按权限请求服务器转码。

### 运行结果

| 测试 | 结果 |
| --- | --- |
| 发布包回归 | 77 项通过。新增 11 项覆盖账号隔离和切换、Connect 续期、首轨和码率选择、转码限制、无总数翻页、服务器每页上限、20 万项库首组读取及真实歌单保序 |
| WebKit 26.5 和 JavaScriptCore | [Apple 测试](test/apple.js) 从只读源码提取原版预加载脚本，加载打包后的插件，使用模拟原生接口及 Emby 响应。iOS 和 macOS 每种配置通过 4 次登录流程及 24 次模拟 API 调用。包括错误页面拦截、关闭、普通账号、Connect 选服、搜索、FLAC 和 MP4 取流、退出与撤销 |
| 线上占位页 | 用 WebKit 另行访问固定的 jsDelivr 链接，收到 HTTP 200 与 `text/plain`，注入随包脚本后能用虚构信息提交。全程仅一次占位页请求，没有向外发送表单内容 |
| 进度跳转 | [回环测试](test/sustained.js) 为两种 Apple 配置各生成 MP3、FLAC、H.264 + AAC MP4 三个直出链接。FFmpeg 通过每个链接请求非零字节偏移，6 次均收到 206 并在第 87 秒解出非静音音频 |
| Android 回归 | Android 仓库中的 QuickJS 和 `coda-host.js` 完成 16 次调用。Chromium 配合 `coda-page.js` 的三种尺寸通过。分段读取合成 MP4 的 72 次请求完整解出约 100 秒音频 |

测试环境为 Linux。WebKit 和 JavaScriptCore 测试未运行 Swift 原生桥、实际 WKWebView、系统凭证存储或 Apple 音频解码器。尚需在 iPhone 和 Mac 上确认安装授权、系统网络权限、锁屏续播、实际原生解码与拖动。Connect 使用模拟响应。直出和转码的可用性取决于账号授权、文件音轨、服务器的范围响应和设备解码能力，不能由回环测试推断公网播放是否流畅。

## 1.0.4 原片读取与重复请求

### 播放器差异

- [Emby Roku 的播放实现](https://github.com/MediaBrowser/Emby.Roku/blob/0908e13f68433284c1b411f094a1be62cf781ec4/source/GeneralMetadata.brs#L1090-L1185)会选取媒体版本并用 `/Videos/{id}/stream` 读取静态视频。[Emby 视频流文档](https://dev.emby.media/doc/restapi/Video-Streaming.html)也提供带容器扩展名的路径。插件优先使用服务器签发的有效地址。没有这类地址但允许直接读取服务器本地文件时，原片使用 `/Videos`，音乐和请求音频转码使用 `/Audio`。远端存储仍须通过服务器的播放授权。
- [OpenEmby TV 的 Android 播放器](https://github.com/shareven/openemby_tv/blob/d2c2e642b4bbc23372ebea988ea461120ad52154/app/src/main/java/com/xxxx/emby_tv/ui/PlayerScreen.kt#L559-L581)能设置 ExoPlayer 的起播、重缓冲时间和目标字节数。[Hills 的公开说明](https://play.google.com/store/apps/details?id=com.mountains.hills)列出 mpv、ExoPlayer、预加载、磁盘缓存和多线路，无法由此确认它对同一个视频并发下载分片。
- 核对 Android 仓库 `29573e8` 的 `PlaybackService`、`PluginAudio`、`PluginMedia`、`PluginByteRanges`、`QueuePrefetcher`、`PluginNetwork`、`ScriptRequestPolicy` 和 `coda-host.js`。插件不能控制 ExoPlayer 的缓冲阈值，也不能把脚本并发取回的字节交给原生播放器。队列可以独立解析下一项。资源解析与媒体读取超时可能同时出现，不能从时间接近推断因果。源码为构建 12，反馈来自构建 13，未将二者视为相同 APK。

### 两个普通账号的短片段对照

使用插件开发包与 Node 网络适配器。只对照相同原片的少量范围响应，逐组核对长度、偏移和字节摘要。下面数字受线路、代理、缓存及请求顺序影响。没有在远端拉取整部影片，不能据此推断用户手机的持续播放表现。

| 测试 | 结果 |
| --- | --- |
| 服务一，约 1.63 Mbps 的 MP4 | 同一段 1 MiB，连续请求 1.373 秒，随后四次 256 KiB 共 3.587 秒。另一个样本返回 403，未确认原因 |
| 服务二，约 2.67 Mbps 的 MKV | 向播放票据发 HEAD 得到 200，请求第一个字节得到 302。启用节点定位后实测定位用时 103 毫秒，目标为已允许的同级 HTTPS 节点，主机名以外的播放地址内容相同 |
| 服务二，四次 256 KiB | 第一组先走节点 1.257 秒，经入口 1.414 秒。另一偏移先经入口 1.319 秒，走节点 0.589 秒。每组入口跳转 4 次，直达跳转 0 次。各组时间均未加一次性定位耗时 |
| 服务二，一次 1 MiB | 经入口 0.663 秒，直达 0.462 秒，内容一致 |
| 账号与数据 | 服务一登出 204，服务二标准登出返回 404，后者无法确认远端撤销。测试进程已关闭。没有把用户登录信息、播放地址、影片或原始日志提交到仓库 |

自动模式在 1.0.3 的码率条件上增加播放信息请求耗时判断。以 1.63 Mbps 为例，每个 256 KiB 窗口约含 1.29 秒内容，若取得播放信息超过约 0.64 秒，就倾向于连续读取。播放信息与媒体可能分属不同主机，延迟只是估计值，手动选择始终优先。节点定位独立于读取方式，默认关闭。仅对已验证的 `/play/video/` 地址发送一次不携带登录头和 Cookie 的 `Range: bytes=0-0` 请求。服务器忽略范围时仍受宿主响应上限和超时约束。

### 发布包验证

| 测试 | 结果 |
| --- | --- |
| 自动化 | 66 项通过。含读取选择、原片码率、登录隔离、播放授权、目录合并、节点规则、过期请求与失败重试 |
| Android 脚本与界面 | 只读仓库的 QuickJS 和 `coda-host.js` 模拟调用 16 次通过，覆盖已授权跳转和音质菜单无重复请求。Chromium 配合 `coda-page.js` 的三种屏幕尺寸通过 |
| Emby Server 4.10.3.0 | 隔离回环环境、HTTP、临时普通用户、合成媒体。通过 Android 脚本测试 30 次调用。登录、恢复、搜索、收藏、歌单和登出通过。确认 MP4 走 `/Videos/{id}/stream.mp4`，MP3、FLAC 直出和 MP4 都返回 206，跳至第 87 秒后解出非静音音频。WMA 和 MP4 请求 MP3 转码均返回 200，未验证转码拖动 |
| 持续读取 | `npm run test:stream` 用两个版本的元数据，选中实际生成的 100 秒 H.264 + AAC MP4。模拟 4 Mbps、每次等待 90 毫秒、中途一次 2 秒停顿。72 次范围响应合计约 18.6 MB，47.1 秒内 FFmpeg 解码 100 秒音频，另测第 87 秒跳转通过 |

持续测试用 Node 模拟 Android 分段大小，逐段校验内容。没有运行完整 Media3 和真机播放器。单一高码率原片、没有转码权限、代理卡顿或首轨无法解码时，插件不能保证播放流畅。当前验证没有覆盖真实 Emby Connect 云登录。

## 1.0.3 连续读取、播放地址和剧集

Android 的 `PluginAudio` 把 `boundedRanges` 同时用于探测和播放。读完起播缓存后，`PluginRangeDataSource.openWindow` 先关闭当前窗口，再发起最多 256 KiB 的下一次请求。关闭该选项后，`QishuiStreamDataSource.upstream` 对普通插件地址直接使用 Media3 的 OkHttp 数据源。实际请求长度仍由播放器、缓存和服务器决定。插件无法单独指定探测块大小、播放器缓冲区或并发连接数。

### 远端普通账号抽测

使用开发版插件和 Node 测试适配器，在同一会话内依次读取同一段数据，两个方向的测试均核对完整字节一致。每个请求经过一次 HTTPS 302 跳转并收到 206。只检查少量片段，没有保存视频、登录信息、播放地址或原始日志。

| 原片平均码率 | 1 MiB 约可播放 | 4 次各 256 KiB | 一次 1 MiB | 顺序 |
| --- | --- | --- | --- | --- |
| 2.7 Mbps | 3.14 秒 | 1.41 秒 | 0.34 秒 | 先分段 |
| 10.3 Mbps | 0.81 秒 | 1.46 秒 | 0.56 秒 | 先连续 |

在第二个样本上，分段读取时间超过了数据对应的平均播放时长。以上是两次有限范围请求对照，无法代表所有网络或整场播放。自动模式以每个窗口大致能否提供一秒内容为选择条件，不使用用户线路测速，也不增加播放会话。代价是连续模式回到 4 KiB 起读，起播可能较慢。可在登录时指定模式。

- 旧版回退到 `/Audio` 时收到 404。新版识别服务器提供的 `/play/video/{ticket}`，只接受与当前条目匹配且明确允许直出的源，校验会话令牌，再用已登录 API 根地址构造请求。未使用文件路径或外部主机作为初始地址。实际播放节点由服务器通过 HTTP 重定向指定。
- 电影与剧集的文件头和非零位置请求均获得准确的 206 范围和文件总长度。AAC 剧集样本在 132 KiB 头部可识别音轨和正确时长，读取开头 512 KiB 后用 FFmpeg 解出非静音 PCM。另有 AC-3 或 E-AC-3 音轨样本，真机解码能力未验证。
- 某些服务忽略歌单和音乐类型过滤条件，甚至把剧集目录标记为视频。测试中目录查询只用了两次请求，约 0.23 秒。抽测「探索」进入剧集并获取具体单集的播放授权成功。无关类型的整页结果和重复账号列表页会停止翻页。
- 会话验证成功。测试服务的标准登出接口返回 404，测试进程退出后本地凭证已释放，无法确认远端撤销。插件在明确请求撤销时报告不支持，本地退出仍可用。

### 发布包与 Android 实现

- 53/53 项回归测试通过。Android 原版 QuickJS 和 `coda-host.js` 完成 12 次调用，含两类原片地址和两种读取方式。Chromium 搭配 `coda-page.js` 的三种屏幕尺寸均通过。
- 直接编译只读源码中的 `PluginByteRanges.kt`，在 JVM 上使用内存上游和 Android、Media3、OkHttp 接口替身。读取同一 1 MiB，分段模式打开上游 4 次，常规读取 1 次。文件头、非零偏移、跨窗口与文件尾样本均逐字节一致。
- 未在完整 Android APK 或用户设备上验证连续播放、拖动及跨域跳转授权。测速、解码和宿主读取测试分别执行。1.0.2 的原生提取限制仍适用。

## 1.0.2 视频探测与大库浏览

| 验证 | 结果 |
| --- | --- |
| 发布包 | 44/44 项回归通过。涵盖大库分段、重复调用合并、失败重试、账号隔离、原片授权、版本时长匹配和分段读取的启用条件 |
| Android 脚本与登录页 | 用 Android 仓库的 QuickJS 和 `coda-host.js` 运行安装包，11 次调用通过，含分组导航及原片地址。Chromium 的三种尺寸均通过 |
| 列表 | 模拟 14,017 项的库分为 281 组。并发打开首组只查询一次，最后一组能取到第 14,001 至 14,017 项。另测服务器限制单页条数、不返回总数和实际歌单的重复曲目 |
| 远端普通账号 | 开发期间实测匿名化统计，打开一个大型视频库的首组 50 项约 1.26 秒，下一组约 1.04 秒，两个同时打开首组的调用合并为一次查询。随后调整了请求字段。这是单次观测，耗时取决于服务器和网络 |
| 远端播放 | 登录、列表及 `PlaybackInfo` 成功。该账号禁止音视频转码，原片请求收到 HTTP 429 和 `concurrency_limit`。测试会话已登出。未能在该服务验证新版的连续播放和拖动 |

### Android 16 原生媒体测试

Android API 36 x86_64 模拟器运行 [Probe.kt](test/Probe.kt)，直接编入只读 Android 源码中的 `BoundedAudioRangeReader.kt`。用 FFmpeg 合成文件模拟范围响应，调用系统 `MediaExtractor` 读取第一条音轨。表中次数含首次读取。最后一列以不限制读取的完整本地文件做对照，跳至第 87 秒后用 `MediaCodec` 检查是否解出非静音 PCM。

| 样本 | 4 KiB 起读 | 100 KiB 起读 | 完整文件跳转和解码 |
| --- | --- | --- | --- |
| MKV，AAC + E-AC-3，122 秒及约 42 分钟 | 均 5 次，识别 AAC 及正确时长 | 均 2 次，识别 AAC 及正确时长 | 两者均在 87.018 秒通过 |
| MP4，AAC，122 秒 | 5 次，正确 | 2 次，正确 | 86.997 秒通过 |
| MP4，AAC，约 42 分钟 | 未识别音轨 | 未识别音轨 | 86.997 秒通过 |
| TS，AAC，122 秒 | 读到约 6 秒时长 | 同左 | 未跳到目标位置 |
| M2TS，AAC，122 秒 | 未识别音轨 | 未识别音轨 | 未识别音轨 |
| MP3、FLAC，122 秒 | 均读到正确时长 | 均读到正确时长 | 两者均通过 |

插件只为 Android 上大小已知的 HTTPS 直出视频设置 `boundedRanges`。音频仍用原传输方式。以上试验覆盖系统提取与解码，未运行完整 Coda APK、Media3 网络播放或操作设备进度条。模拟器未计入真实网络延迟。TS 和 M2TS 在服务器不允许转码时可交给设备尝试，仍可能无法通过宿主校验。

### 宿主边界

- 核对的 Android 源码为应用 0.1.7（构建 12），另查阅公开构建 11。两份均支持 `PluginByteRanges`。不同构建可通过 `media.range.confirmed` 事件核对是否通过首次范围响应校验。此事件只能说明响应合规。
- `PluginAudio` 的常规原生探测有 8 秒上限。`OfficialAudio` 的容器补读期限为探测开始后 6 秒。改用 100 KiB 起读可以减少往返，余下约 32 KiB 补读空间，总预算不变。宿主核对每次 206 的范围和总大小，首段可复用于起播。后续按需读取至多 256 KiB 一段。大索引、慢服务器、错误的文件大小和设备缺少解码器均可能阻止播放。
- `PluginPolicy` 将 `no-stream` 和 `not-found` 显示为「没有可用的完整音源」。原生校验失败、网络超时和服务端限流是独立的失败路径。插件无法代替宿主通过音频校验，也无法提高服务器并发上限。
- `ScriptCollectionTracks` 会读完显式分页才返回详情。因此插件在 Android 将媒体库按 50 项拆为独立列表，由 `ScriptDiscovery` 的动态栏目分页展示。真实 Emby 歌单保留原有分页。映射后的列表数据在当前会话中缓存约 30 秒，库目录和计数约 90 秒，最多 24 个缓存项。失败查询可立即重试，播放授权只合并正在进行的查询。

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
| [原版 Coda](https://github.com/Wow-CaiCai/Coda/tree/1e8deb6) 0.1.7 | 插件安装、WebKit 登录、账号、浏览、播放源与原生读取实现，详见 1.0.5 记录 |
| Windows `73c85ea`，插件宿主 0.1.7 | `WebWindow.kt`、`WebPolicy.kt`、`Accounts.kt`、`Streams.kt` 的网页登录、凭证和播放解析 |

- **登录与网络**　Android 需要 `android.interactiveLogin`、网页及网络授权，并要求 WebView 支持独立配置、Cookie 信息和网页消息监听。Android 和 Windows 可在隔离文档运行随包表单。原版登录需能访问 `cdn.jsdelivr.net`。通配域名不解除 IP、局域网或明文限制。
- **会话与缓存**　以规范化 API 根地址、服务器 ID、本地用户 ID 的 SHA-256 前 128 位标记账号与媒体 ID。同一账号换反代地址也会隔离。Android 按插件激活会话保留短期播放解析结果，持久媒体缓存由宿主绑定曲目标识与账号版本。插件没有额外磁盘缓存，无法主动清除宿主的历史记录或缓存文件。
- **播放**　当前原生播放接口没有自定义 HTTP 请求头通道。API 请求走认证头，只有播放 URL 带用户令牌。封面不附令牌，受认证或主机策略限制时可能不显示。直出视频使用原容器，实际可用性取决于设备的提取器和音轨解码器。
- **进度**　v1 没有让插件接管拖动的回调。Android 对导入流会核实实际时长，转码测试返回的流缺少可用长度与字节定位，可能在播放前被拒绝。直出时请让反代保留范围响应。插件不虚构长度、时长或范围支持。
- **未验证**　Connect 登录、列表、服务器身份核对、交换、重连和撤销用协议模拟覆盖。未使用真实云账号。未运行完整的 Android、Windows 或 Apple 客户端。

协议依据包括 Emby 的[用户认证](https://github.com/MediaBrowser/Emby.SDK/blob/45e7301/Documentation/doc/restapi/User-Authentication.html)、[Emby Connect](https://github.com/MediaBrowser/Emby.SDK/blob/45e7301/Documentation/doc/restapi/Emby-Connect.html)、[音频流](https://github.com/MediaBrowser/Emby.SDK/blob/45e7301/Documentation/doc/restapi/Audio-Streaming.html)以及 Emby Web 的 Connect 表单请求格式。

## 复现

使用 Node.js 20 或更新版本。构建脚本从 `plugin.json` 读取插件版本，生成 ZIP、订阅索引、更新描述和 SHA-256 文件。安装包只包含清单、主脚本和登录页脚本。索引和更新描述引用与版本对应的 Git 标签。

```sh
npm ci
npm run build
npm test
# 装有 FFmpeg、libx264 时可运行持续读取和跳转测试
npm run test:stream
sha256sum -c SHA256SUMS
```

Apple 测试需要 Playwright 的 WebKit 运行环境和只读的原版 Coda 源码。测试从本机读取原版预加载脚本，在独立页面拦截并模拟占位页和 API，无需账号。缺少 WebKit 时可以先运行 `npx playwright-core install webkit`。

```sh
CODA_APPLE=../Coda npm run test:apple
```

以下测试在 Linux 运行，需 GCC、系统 Chromium 和相应宿主的只读源码。可用 `CHROMIUM` 指定浏览器路径。

```sh
CODA_ANDROID=../Coda_Android npm run test:android
CODA_WINDOWS=../Coda_Windows npm run test:windows
CODA_ANDROID=../Coda_Android npm run test:ui
```

[真实 Emby 集成测试](test/android.js)另需 FFmpeg 和 ffprobe。测试脚本只接收回环测试服务，会读取短样本的完整流并登出。用临时普通用户搭建独立媒体库，准备标题含 `Coda` 的上述四类文件，专辑、歌手与歌单名称含 `Test`，收藏曲目、专辑和歌手，确保所有测试库和歌单都非空。设置 `EMBY_TEST_URL`、`EMBY_TEST_USER`、`EMBY_TEST_PASSWORD` 后运行 `npm run test:android`。HTTPS 测试通过 `NODE_EXTRA_CA_CERTS` 指定测试 CA。不要提交凭证或使用生产媒体库。

如要复现 Android 媒体提取试验，请使用单独的 API 36 模拟器和至少 90 秒的合成样本。在 `media/` 放入样本，长样本可将 122 秒的短片用 FFmpeg 的 `-stream_loop 20 -c copy` 重封装，MP4 另加 `-movflags +faststart`。测试用 Kotlin 2.2.21、Android SDK Platform 36 及 Build Tools 36。将 `ANDROID_SERIAL` 指向模拟器，将 `d8` 和 `adb` 加入 PATH，设置 `KOTLIN_HOME`、`ANDROID_HOME` 和只读源码目录 `CODA_ANDROID` 后执行以下命令。

```sh
sdkjar="$ANDROID_HOME/platforms/android-36/android.jar"
reader="$CODA_ANDROID/app/src/main/java/org/feoearth/coda/BoundedAudioRangeReader.kt"
work=$(mktemp -d)
"$KOTLIN_HOME/bin/kotlinc" -jvm-target 1.8 -classpath "$sdkjar" "$reader" test/Probe.kt -d "$work/probe.jar"
d8 --release --min-api 26 --lib "$sdkjar" "$work/probe.jar" "$KOTLIN_HOME/lib/kotlin-stdlib.jar" --output "$work/probe.zip"
remote=$(adb shell mktemp -d /data/local/tmp/embyprobe.XXXXXX)
adb push "$work/probe.zip" media "$remote/"
adb shell "cd '$remote' && CLASSPATH=./probe.zip app_process / org.feoearth.coda.ProbeKt media/*"
```

设备验收时可用两个同名账号连接不同服务，分别播放相同条目 ID 的媒体，切换账号并恢复队列。用直出 MP3、FLAC 和 MP4 分别前后拖动，检查暂停、锁屏续播和进度。再验证 Connect 选服、重启恢复及撤销后失效。
