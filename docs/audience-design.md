# 人物外观、队服与同步协议

**5.1A～5.1C、5.2A～5.2C 和 5.3A 已接入本地预览。** 原座位看前排、转头看邻座、银幕回看全场，各有一个要回答的问题。能认出哪支队、能认出哪位朋友、能看出谁在为哪一球欢呼吗？

## 5.3A　个人设置 → 外观与弹幕

大厅拉绳与外观页顶部复用[主队选择窗口](../web/src/components/FavoriteTeamDialog.tsx)。局内从外观页换队。列表按名称自然排序，保留队徽、名称、搜索和选中标记，不显示历史排名。排序只影响选择窗口，不改变队伍 ID、已有主队偏好和美术测试用的样本顺序。

[编辑器](../web/src/components/LobbySettings.tsx)共用[影院模型](../web/src/components/AvatarPreview.tsx)。可以拖动转身，查看正面、侧面和背面，试举应援棒。静止时停止刷新，禁用动画时应援改为举起和收起。没有 WebGL 时仍可编辑。预览使用展示灯光，影院内颜色受环境和银幕影响。

面容、五官、发型、配饰、服装分组编辑。选中主队时隐藏服装重置，恢复配饰只清眼镜并保留被队帽覆盖的个人头饰。眼距和眼高各有五档，眼镜和头饰分别有四种选择，支持叠戴。发型与配饰保存在本机，旧用户未选发型时保留昵称派生的样式。主队帽可搭配眼镜，主队配色覆盖自选服装和应援棒。取消主队后恢复个人配色。进房后修改通过已有的 theater:update_avatar 事件同步。使用 [偏好测试](../web/tests/avatarPreferences.test.mjs) 检查 27 队覆盖和本地值恢复。远端用户需使用含新模型的版本才能看到新版裁片。

## 当前实现与复测

- [造型](../web/src/utils/avatarShapes.ts)用共享顶点色网格实现四种脸型、八种发型、六档肤色及六种发色。发型 0 至 7 均可明确选择，0 固定为短发。主队帽与眼镜可以同时出现，戴帽时会收起发带。不戴配饰时不再随机添加眼镜。
- 5.2B 的[应援服](../web/src/utils/jerseyCuts.ts)为 27 队组合了不同肩背与侧片裁法、分队滚边、帽色和袖口纹样。每个场景按需生成每队一张 384 × 384 布料纹理和一张 256 × 256 胸印，同队复用。背名和座号单独使用 160 × 160 纹理，远景由 mipmap 降采样。渲染时无需联网。
- 5.2C 将帽徽、胸印与背号贴合曲面，使其与帽檐一起接受银幕光。应援棒增加金属握把和随观察角度变化的亮芯，不增加全屏后处理。
- [动画](../web/src/utils/theaterAvatar.ts)按昵称生成稳定相位。通过已有说话状态驱动嘴型，不采样语音内容。眨眼、视线、呼吸及应援节奏均在本机计算。
- [头部间距测试](../web/tests/avatarClearance.test.mjs)用四档座椅几何的前表面检测头部、发型、帽子与眼镜。覆盖前中后排的代表座位、快速反向转头、俯仰、惊讶和欢呼，39,648 组姿态的最小采样间距为 39.6 mm。仅覆盖采样点。
- [角色展示和影院机位](../web/tests/friends51.jsx)在隔离的 Windows 测试壳中使用实际模型。正侧背使用统一展示灯光，near 和 row 仅在测试包中调整镜头，audience 与 seat 使用原机位。测试成员使用构造数据。动作片按每秒 60 次更新、每秒输出 30 帧离线生成，不能据此衡量实时性能。

在仓库根目录运行。先编译服务端再执行协调服务测试。Rust 命令从 desktop 目录启动，以读取该目录下的 Cargo 配置。

~~~powershell
node --test web/tests/avatarPreferences.test.mjs web/tests/avatarClearance.test.mjs
npm.cmd --prefix server run build
node --test server/tests/coordination.mjs
Push-Location desktop
try { cargo test --locked --bin SyncStage3D server::room_store }
finally { Pop-Location }
~~~

图形检查需要 Windows、WebView2 和本地预览目录。SRE_APP 指向包含 SyncStage3D.exe 和 resources 的解压目录。脚本复制测试外壳，使用当前源码单独生成展示场景。AVATAR_OUTPUT 控制输出位置，默认 data/friends51。录制 motion 还需 FFmpeg。验证最终交付包时须另行直接启动解压的程序。

~~~powershell
$env:SRE_APP='data/preview-looks/SyncStage3D'
$env:AVATAR_OUTPUT='data/avatar-review'
node web/tests/friends51.mjs casual side back three cheer front motion near row audience seat
node web/tests/friends51.mjs blackgold kits uniform reverse faces hats night
~~~

## 从本机偏好到房间成员

1. [偏好读取](../web/src/utils/avatarPreferences.ts)从 WebView2 的 localStorage 读取 syncstage_lobby_ 前缀的个人字段，昵称用 syncstage_nick，主队用 syncstage_favorite_team。发型未设置时用昵称计算前四款中的一款。已保存的 0 表示短发。存储不可写时，当前界面仍可编辑，重启后可能丢失。
2. [主队合成](../web/src/utils/favoriteTeams.ts)在便装副本上覆盖队服、应援棒颜色和帽子，保留眼镜。取消主队后从便装重新合成。旧版自动写入的 PARIVISION 值只有在用户明确选择过时才生效。
3. [常规入场](../web/src/components/JoinLobbyModal.tsx)和[智能房入场](../web/src/components/RoomLabEntry.tsx)发送当前外观。访客敲门时带入外观，通过审核时进入会话。[房内编辑](../web/src/App.tsx)在信令连接正常时发出 theater:update_avatar，roomAppearance 生成完整可见外观，保留单独管理的昵称徽章。
4. 房间端合并字段，再通过 room:members 分发成员快照。接收端按本地模型和队服表绘制，座位号从成员座位读取。动画和材质在本地生成，换装无需发送图片或逐帧骨骼数据。

### 编辑器的默认值

未逐项编辑过的旧外观由发型推导部分面部特征。首次换发型时，编辑器固定原来的脸型、肤色、眼眉嘴和发色，避免换发型连带改变五官。恢复「发型」会写入当前昵称对应的发型并清除自选发色。恢复「面容」同时清除眼距与眼高，恢复「五官」仅清除眼型、眉毛和嘴型。

### 字段与重置规则

[类型定义](../web/src/types.ts)区分完整 FanAvatar 和更新用 FanAvatarPatch。以下为更新事件的字段约定。省略字段保留旧值。数值越界或枚举未知时忽略该字段。

| 字段 | 合法值 | 清除或兼容规则 |
|---|---|---|
| hairStyle | 整数 0～7，依次为短发、低束发、齐刘海、卷发、中分、丸子头、寸头、双马尾 | 重置时发送按昵称计算的具体发型 |
| faceShape、eyes、brows、mouth | 各为整数 0～3 | null 清除对应个性设置 |
| skinTone、hairColor | 各为整数 0～5 | null 恢复默认 |
| eyeSpacing、eyeHeight | 各为整数 −2～2 | 0 是中档，null 清除 |
| eyewear | none、round、square、sun | none 明确不戴，null 回到旧配饰推导 |
| headwear | none、band、cap、beanie | 同上。主队生效时覆盖为 cap |
| accessory | none、glasses、headband、cap | 供旧客户端近似显示，叠戴时优先表示眼镜 |
| teamId | 队伍标识，最多 40 个字符 | null 取消。要恢复便装还应同时发送个人配色和头饰 |
| jacketColor、glowstickColor | #RRGGBB | 发送实际颜色值 |
| badgeText | 最多 8 个字符 | 常规换装不改动此字段 |

例如，以下是局部更新测试输入。它清除眼距调整，指定短发，并将眼镜和针织帽独立保存。实际编辑器还会带上其他当前字段。

~~~json
{
  "eyeSpacing": null,
  "hairStyle": 0,
  "eyewear": "square",
  "headwear": "beanie",
  "accessory": "glasses"
}
~~~

### 修改与部署边界

| 使用路径 | 实现位置 | 何时生效 |
|---|---|---|
| 预览版内置家庭房 | [Rust 合并](../desktop/src/server/room_store.rs) · [事件处理](../desktop/src/server/socket_events.rs) | 房主使用本版开房，双方用新版查看 |
| 独立常规服务 | [常规入口](../server/src/index.ts) · [合并逻辑](../server/src/roomStore.ts) | 运行更新后的服务端代码 |
| 智能房 | [协调入口](../server/src/coordinator.ts) · 同一份 TS 合并逻辑 | 更新对应协调服务后生效，发布客户端不会同步服务端 |

旧服务可能过滤新增字段或把发型限制为 0～3。旧客户端只能显示自己支持的模型。修改协议要同步更新两套服务端校验、客户端类型、本机读取与房内序列化，并保留旧字段映射。队服剪裁和字标在客户端绘制，纯美术修改无需重启媒体服务。

## 设计背景与验收目标 · 三位朋友和同一套队服

初版通过调整同一块头发的高度表示四款发型。戴帽会隐藏头发，[选择主队](../web/src/utils/favoriteTeams.ts)还会用帽子替换眼镜。全员呼吸相位一致，进一步削弱了角色之间的区别。

参考[任天堂开发者访谈中的五官调整与发型层次](https://www.nintendo.com/en-us/whatsnew/ask-the-developer-vol-21-tomodachi-life-living-the-dream-part-2/)和[人物习惯设计](https://www.nintendo.com/us/whatsnew/its-time-to-get-creative-in-the-latest-trailer-for-tomodachi-life-living-the-dream/)，为 SyncStage 设计原创的圆润小人。保持当前坐高、视线和肩宽，先做三组差异清晰的组合。

| 试样 | 从背后看 | 转过头来 | 同一次欢呼 |
|---|---|---|---|
| 甲 | 帽后露出短碎发，坐姿微前倾 | 短平眉、窄圆眼、圆框眼镜 | 先轻点头，再举双棒 |
| 乙 | 侧分卷发从两边露出，肩放松 | 弧眉、笑眼，嘴角略翘 | 身体先抬，手腕跟上 |
| 丙 | 低束发从调节带上方穿出 | 偏长脸，细眉，表情平静 | 稍慢半拍，双棒举高后短暂停留 |

头型和刘海做真实轮廓，眉眼嘴用共享几何。帽下换短发片，眼镜独立保留。眨眼、呼吸按成员的稳定种子错开。邻座转头时眼睛先看过去，头跟上，肩膀最后小幅转动。保留现有视线同步和双手应援棒动作。待机时应援棒放低，避免连续晃动抢走银幕注意力。

**验收** 关闭头顶昵称，三位角色穿相同队服和帽子。切换座位、左右回头、俯仰、欢呼，确认能分别从侧面和背影辨认，帽檐无遮挡、后脑不穿靠背、本人靠背依然可见。测试使用本地构造的角色。

## 赛季应援服参考

以 [PGL 新加坡 Major 参赛阵容](https://www.hltv.org/major/invites)为索引，核对公开搜索中的 HLTV 选手照片。前 24 支为 Major 战队页，最后三支参考 HLTV 战队主页。名册可能留有旧照，不能据此判定每支队的最新版本或未拍到的背面。FURIA 以 [决赛](https://www.hltv.org/news/46243/furia-crowned-pgl-major-singapore-champions-with-3-1-victory-over-navi) 和 [MVP 照](https://www.hltv.org/news/46244/molodoy-claims-pgl-major-singapore-mvp-medal) 为准。Legacy 参考[比赛现场](https://www.hltv.org/news/46156/legacy-beat-bb-to-move-into-1-1-pool)。

使用既有队标和原创程序纹理。赞助区域统一改为队名字标、小票徽与袖边，保留两支居中队徽的留白。FURIA 字标单独绘制。主菜单以 6 号为试穿示例，房内采用座号。打开昵称时背名取昵称前十个字符，关闭时显示队名缩写。主队主题色和应援棒配色独立于衣服颜色。没有随客户端分发赛事照片。

| 参考页 | 影院采用的特征 |
|---|---|
| [Ninjas in Pyjamas](https://www.hltv.org/major/team/4411/Ninjas%20in%20Pyjamas) | 炭黑底，米白窄边 |
| [PARIVISION](https://www.hltv.org/major/team/12467/PARIVISION) | 青绿几何底，黑色肩袖 |
| [FaZe](https://www.hltv.org/major/team/6667/FaZe) | 黑底，红侧条和红袖口 |
| [Eternal Fire](https://www.hltv.org/major/team/11251/Eternal%20Fire) | 黑色暗纹加暗金领边 |
| [100 Thieves](https://www.hltv.org/major/team/8474/100%20Thieves) | 黑底配红色横带 |
| [FUT](https://www.hltv.org/major/team/13286/FUT) | 黑底白领，细白肩带 |
| [Nemiga](https://www.hltv.org/major/team/7969/Nemiga) | 白底和橙黑斜片，简化为左右呼应 |
| [Natus Vincere](https://www.hltv.org/major/team/4608/Natus%20Vincere) | 石墨黑配黄色侧片 |
| [G2](https://www.hltv.org/major/team/5995/G2) | 暗红主体和黑肩，白色细线 |
| [1win](https://www.hltv.org/major/team/10621/1win) | 浅灰底，黑肩红线 |
| [Astralis](https://www.hltv.org/major/team/6665/Astralis) | 墨色拼暗红色块 |
| [MOUZ](https://www.hltv.org/major/team/4494/MOUZ) | 红色主体和浅色领边 |
| [Aurora](https://www.hltv.org/major/team/11861/Aurora) | 深青主体与浅青弧线 |
| [Spirit](https://www.hltv.org/major/team/7020/Spirit) | 银灰色鳞纹和冷灰领边 |
| [BETBOOM](https://www.hltv.org/major/team/12394/BETBOOM) | 浅色主体和红色标识 |
| [Falcons](https://www.hltv.org/major/team/11283/Falcons) | 黑色主体和古金线 |
| [Liquid](https://www.hltv.org/major/team/5973/Liquid) | 深蓝底，浅色侧线，中置徽章 |
| [9z](https://www.hltv.org/major/team/9996/9z) | 黑紫主体和深紫领边 |
| [MIBR](https://www.hltv.org/major/team/9215/MIBR) | 藏蓝色配白色领袖 |
| [FURIA](https://www.hltv.org/major/team/8297/FURIA) | 采用夺冠现场黑金款，另核对用户提供的正背实拍 |
| [Legacy](https://www.hltv.org/major/team/12468/Legacy) | 采用对阵 BETBOOM 时的黄黑款 |
| [Lynn Vision](https://www.hltv.org/major/team/8840/Lynn%20Vision) | 黑底低对比度暗纹 |
| [The MongolZ](https://www.hltv.org/major/team/6248/The%20MongolZ) | 深灰主体，暗金边和中置徽章 |
| [Vitality](https://www.hltv.org/major/team/9565/Vitality) | 黑底黄边 |
| [BIG](https://www.hltv.org/team/7532/big) | 海蓝底，浅色弧线 |
| [B8](https://www.hltv.org/team/11241/b8) | 黑底细白线 |
| [TYLOO](https://www.hltv.org/team/4863/tyloo) | 酒红底，亮红领边和曲线暗纹 |

**验收** kits 检查 27 支队伍的正面和徽标加载。uniform 与 reverse 展示同一造型换穿三队服装的正反面。后续需用暗蓝夜景和红色赛场画面检查背部和侧面辨识度，慢移观察边缘闪烁，关灯时检查亮度是否抢过银幕。

## 回归与故障定位

| 场景 | 操作与预期 |
|---|---|
| 编辑与恢复 | 选中分、方框眼镜和针织帽，换 FURIA，取消主队后恢复个人头饰。仅重置五官，重启后发型和配饰仍保留 |
| 双端同步 | A 用预览版开房，B 用同版敲门，通过后互看。B 改眼高再重置，A 应看到两次变化。交换座位核对背号，再用第三端迟到加入核对当前快照 |
| 昵称可见性 | 仅 A 关闭昵称，A 看到队名缩写，B 的显示偏好不变。该选项不隐藏成员列表里的昵称 |
| 旧版混用 | 分别接旧协调服务和新内置房间，对照成员快照中的字段。若字段已丢失，先检查房主或协调服务版本。若字段齐全，检查查看方的资源版本 |
| 断线与恢复 | 检查编辑时信令是否已连接。断线期间不保证补发。恢复后重新应用一次外观或重新进房，检查新的成员快照 |
| 展示正常但房内不符 | 先对照当前主队、座位与昵称选项，再对比房间开灯、关灯和银幕光。若特写空白，检查 WebGL 初始化和客户端资源是否配套 |

**仍需实机验收** 在空场、三人、满座下固定播放同一段 1080p60 视频。记录绘制调用、GPU 帧时、实际银幕帧率和转头最慢帧，验证远处简化、后台节能以及进退房资源释放。分别在 SDR 和 HDR 下复看灯光。离线出图和协议测试不能证明满座时的性能。
