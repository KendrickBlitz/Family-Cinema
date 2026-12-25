# 人物外观、队服与同步协议

## AV16 与 AV17　编辑与模型适配（本地验证）

[捏脸历史、局部预设和手绘贴合](avatar-compatibility.md)沿用现有外观字段和笔迹坐标。隐藏他人手绘是查看者的本机偏好，不能据此缩减发送前的可见范围提示。操作见[个人设置](personal-settings.md)。

## AV14 与 AV15　跨端兼容与存档恢复（本地验证）

[协议、共享样例与恢复边界](avatar-compatibility.md)覆盖旧造型默认值、异常存档隔离、跨设备冲突和服务重启。编辑现有字段前先核对[历史样例](../tests/fixtures/avatar-v1.json)，不能改变已有编号的含义。

## AV13　造型存档与账号同步（本地验证）

[存档与导入导出](avatar-studio.md)保存便装和已应用的笔迹，主队与昵称单独管理。选中存档仅预览，应用才改变穿戴。下方房间补丁的省略规则不适用于完整导入文件。后续实现见[兼容样例与模型验收](avatar-compatibility.md)。

## AV11 ＋ AV12　分层彩绘与手绘前发（本地验证）

[整头画板与三维曲面](avatar-studio.md)记录新的五层结构、前发与帽子互斥规则、头型与脸型、编码和回退。经典涂鸦仍可单独编辑。分层画板的本机草稿在设置窗口内保留，关闭前提供放弃或继续的选择。

## AV9 ＋ AV10　面容与五官精调（本地验证）

[造型编辑与分层彩绘](avatar-studio.md)记录教程拆解、27 个可选参数、分组交互、几何与头像适配以及 AV11～12 的实现和 AV13 的造型存档、导入导出与账号同步。沿用 schema 2 和 AV8 笔迹格式。旧端跳过新参数，圆瞳和杏眼以大眼兼容。新版账号服务保留旧端没有提交的精调字段，显式 null 才清除。

## AV7 ＋ AV8　模型细节与脸部涂鸦（本地验证）

### AV7　配件和入座姿势

[模型](../web/src/utils/avatarShapes.ts)按三种镜框、五档尺寸和两档细节生成镜腿，镜腿末端靠近耳朵。脸颊与下巴用顶点色调整明暗，鞋带沿鞋面弧度排布。[动作](../web/src/utils/theaterAvatar.ts)创建角色时就求解肘部和肩部，避免首帧双手从大腿里抬起。保留现有圆手、后靠坐姿、队服和应援动作。

[姿态测试](../web/tests/avatarClearance.test.mjs)检查 30 组镜框配置和 1,800 帧手部姿态，后者在三个俯仰角下连续换侧并打断欢呼、鼓掌、投掷及惊讶。检测范围为手掌顶点与大腿中段近似体，未覆盖所有肢体或衣物三角面。头枕和应援棒复测结果见下文。

### AV8　编辑、显示与可见范围

1. [经典画板](../web/src/components/ClassicPaint.tsx)提供八色、三档笔宽、撤销、重做和清空。拖动只更新右侧画板，松手后左侧模型预览。移出圆形区域结束这一笔，指针取消时放弃当前笔画。离开页签会丢弃未应用的修改。
2. 应用后游客沿用本机外观偏好。账号用户沿用[资料同步和冲突处理](fix6-fix7.md)。已在房间时同步当前可见外观。敲门会把外观交给房主，获准入场后同房观众可见。[好友服务](../server/src/friends.ts)只给已建立好友关系的对方返回涂鸦。陌生人搜索、待处理和已发申请不含笔迹。涂鸦属于人物资料，服务端可读，避免写入私人信息。
3. [解码器](../web/src/utils/facePaint.ts)仅把校验后的数字坐标转成平滑曲线。[头像](../web/src/components/FriendPortrait.tsx)和画板在五官、胡须与眼镜下绘制。[三维模型](../web/src/utils/theaterAvatar.ts)按脸部局部坐标投影到皮肤，共用原有灯光与深度。只有画了涂鸦的角色才建立 256 × 256 纹理，笔迹变化时重绘，清空或卸载时释放。细节切换、转头和换装不重新上传相同笔迹。二维与三维轮廓略有差异，发型和眼镜会遮挡部分画面。
4. 字段 `avatar.doodle` 采用 ASCII，最多 1,024 字节和 24 笔，笔画间用半角句点分隔。每笔先写一位颜色索引 0～7 和一位笔宽索引 0～2，随后是至少一组四位小写十六进制坐标 `xxyy`，左上为原点。拒绝自由文本、图片、网址与外部资源。账号拒绝非法格式，房间忽略非法字段。空字符串无效，清空发送 `null`。此前已使用 schema 2 的客户端可能不带此字段，服务端对省略值保留旧画。
5. [桌面预览](../web/tests/settingsPreview.mjs)覆盖三档窗口、画笔输入、撤销、重做、本机保存与清除。[账号回归](../server/tests/featureRollout.mjs)、[好友回归](../server/tests/friends.mjs)和[智能房回归](../server/tests/coordination.mjs)使用本机临时数据。演示片前段采集隔离 WebView2 实际界面，后段用同一份应用后的笔迹、真实角色和座椅模型按固定时间步录制。未验证异地混版或满座播放的帧时间。

## 观影坐姿与连续环视（本地验证）

- [人物动作](../web/src/utils/theaterAvatar.ts)在正视银幕时降低重心，躯干后靠约 13°，颈部补偿俯仰。大幅转身、低头看扶手或触发动作时先起身，回正后放慢靠回速度。高仰角和大幅回望时为长发、帽檐、头枕侧翼留出空间。
- [镜头与姿态](spatial-stage.md)分开处理。镜头可以连续旋转，人物转头带动肩膀，双腿小幅跟随，手肘外展。正后方有 30° 宽的缓冲区，离开后才经正面换侧。继续使用已有房间视线消息。
- 应援棒在创建时隐藏。仅欢呼和烟花动画按动作进度展开和收回，切到鼓掌、惊讶或投掷立即收起。试穿预览沿用相同规则，保留自选和主队配色。
- [环视测试](../web/tests/seatLook.test.mjs)检查后方来回微动和双向越界。[人物测试](../web/tests/avatarClearance.test.mjs)按 30、60、120 帧分别模拟逐帧输入和每秒 10 次房间消息，检查整圈换侧次数、回正、肘部位置及应援打断。另在本机用两端的个体差异参数复测 134,568 组姿态，最小头枕采样间距 13.0 毫米。连续转圈叠加欢呼的 25,992 组额外采样最小间距 15.1 毫米。均为模型采样，未做真实异地联机。

## AV5 ＋ AV6　肩袖、动作与好友头像（本地验证）

### AV5　模型与动作

- [人物几何](../web/src/utils/avatarShapes.ts)在肩部增加连续截面，袖口向内收边，上臂补足袖口和手肘间的空隙。为了抬手和换装，衣身与袖子仍为独立可动部件。47 套沿用服装编号、左右袖映射、环绕裁片、背名和座号。新肩线同时用于胸背印花的曲面采样。
- [材质与动作](../web/src/utils/theaterAvatar.ts)让胸印和衣身共享领下与腰部的接触阴影，裤腿与袖内用顶点色压暗。阴影是局部近似，沿用影院银幕光，无额外全屏阴影通道。眼线和眉毛在远侧脸颊轮廓处裁切，避免侧脸出现悬空描线。
- 待机时手腕随呼吸轻转。举棒时先让开脸侧和头发，左右手分相挥动。鼓掌时以身体中线和掌宽计算最后一段角度，收棒后再合掌。右侧投掷动作使用独立的掌边定位点。手掌位于握柄前侧，允许接触处有少量重叠。
- [影院道具](../web/src/components/Theater3DStage.tsx)在动作开始后约 110 毫秒显示第一件物品，随掌移动，在 370 毫秒附近固定出手位置。后续粒子从同一点错峰飞出。没有角色时以座位为回退点。第一人称隐藏本人模型时，持物阶段也隐藏。飞行、旋转与撞击仍在本机计算，不传手部轨迹。

### AV6　好友与私聊

[好友头像](../web/src/components/FriendPortrait.tsx)与三维模型共用[外观解析](../web/src/utils/avatarTones.ts)。44 单位的 SVG 用九种发型剪影和四种下颌轮廓表现相同的外观选择，支持瞳色、眼镜、胡须、头饰和五官调整。小图简化背面发束与队服纹理，只显示主队配色。组件按可见参数复用，在线状态与未读数变化时无需重画。无独立 WebGL 上下文，无全局好友图片缓存，图中不写入昵称或账号标识。

### 复测范围

[姿态回归](../web/tests/avatarClearance.test.mjs)覆盖两档模型、五类动作和八组角度与头饰搭配，共 1,280 组采样。掌心和棒轴到可见头部网格顶点的最近采样距离分别为 83.8 和 75.7 毫米。这是中心或轴线距离，不能当作表面净距。另测闭合掌距和投掷物起点、放大及落点。[头像测试](../web/tests/friendPortrait.test.mjs)检查外观差异、旧字段回退、颜色限值及隐私。录制使用本机构造角色、展示灯光及固定时间步，画面不代表满座实时性能。尚未覆盖全部外观、连续打断动作、衣料三角形碰撞和异地联机。

## AV3 ＋ AV4　动画风人物与外观编辑（本地开发）

[设置预览](../web/src/components/AvatarPreview.tsx)、选队试穿和影院使用同一套人物生成器。旧用户打开新版时直接把已有编号映射到新造型，缺失字段使用默认值。没有旧模型开关，也不批量重写用户资料。初次进入时，瞳色为茶棕，胡须为无，新增的尺寸和位置均为中档。

- **AV3** 调整头部比例、肩点与袖口，用沿膝盖弯曲的连续网格生成裤腿。手掌为无分指圆手，握柄沿手的外缘放置。头部随转身和俯仰前移，长发在颈后收短，侧发保留下垂轮廓。展示灯下用固有色和一档阴影，影院沿用场景光与银幕反射，均在原材质通道绘制。
- **AV4** 头壳与下颌共用轮廓数据。眼白、虹膜、瞳孔和高光沿面部弧度排列，闭眼时换成眼睑线。笑眼不显示虹膜，切回睁眼后沿用所选瞳色。眉眼、口型、胡须、头发和镜框按部件与远近等级复用。说话、转头与眨眼只更新姿态和可见性。无需上传面部图片。
- **保存与同步** 游客在本机保存。已登录用户通过[账号资料](../server/src/accounts.ts)同步便装外观，主队独立存储。[协调房](../server/src/roomStore.ts)与[内置家庭房](../desktop/src/server/room_store.rs)按字段校验。旧服务可能丢弃新字段或第九款发型。部署前用隔离账号复核旧端混房和跨设备保存。
- **验证范围** 本机运行设置组件与 WebView2 模拟观众，检查正侧面、眼镜叠戴、应援和影院座位。340 × 390、150% 缩放与无 WebGL 回退在隔离浏览器中检查。未完成异地混房和满座帧时间对比。涂鸦接入见上方 AV8。

### 之前的外观阶段

**5.1A～5.1C、5.2A～5.2C 和 5.3A 已接入本地预览。** 原座位看前排、转头看邻座、银幕回看全场，各有一个要回答的问题。能认出哪支队、能认出哪位朋友、能看出谁在为哪一球欢呼吗？

## 5.3A　个人设置 → 外观与弹幕

大厅拉绳与外观页顶部复用[主队选择窗口](../web/src/components/FavoriteTeamDialog.tsx)。局内从外观页换队。列表按项目分组，组内按名称自然排序。可搜中英文队名、简称、项目及常用别名。试穿只改变对话框内的人物，确认才同步。排序只影响选择窗口，不改变队伍 ID、已有主队偏好和美术测试用的样本顺序。

[编辑器](../web/src/components/LobbySettings.tsx)共用[影院模型](../web/src/components/AvatarPreview.tsx)。可以拖动转身，查看正面、侧面和背面，试举应援棒。静止时停止刷新，禁用动画时应援改为举起和收起。没有 WebGL 时仍可编辑。预览使用展示灯光，影院内颜色受环境和银幕影响。

面容、五官、发须、配饰、服装、涂鸦分组编辑。主队生效时隐藏服装重置，头饰仍可修改。眼睛大小、眼距、眼高、嘴巴高度和镜框大小各有五档，眼镜和头饰分别有四种选择，支持叠戴。游客的发型与配饰保存在本机，旧用户未选发型时保留昵称派生的样式。主队帽可搭配眼镜，主队配色覆盖自选服装和应援棒。取消主队后恢复个人配色。进房后修改通过已有的 theater:update_avatar 事件同步。使用 [偏好测试](../web/tests/avatarPreferences.test.mjs) 检查 47 套队服覆盖和本地值恢复。远端用户需使用含新模型的版本才能看到新版裁片。

## 当前实现与复测

- [造型](../web/src/utils/avatarShapes.ts)用共享顶点色网格实现四种脸型、九种发型、六档肤色及六种发色。发型 0 至 8 均可明确选择，0 固定为短发。主队帽与眼镜可以同时出现，戴帽时会收起发带。不戴配饰时不再随机添加眼镜。
- 5.2B 的[应援服](../web/src/utils/jerseyCuts.ts)为 27 队组合了不同肩背与侧片裁法、分队滚边、帽色和袖口纹样。每个场景按需生成每队一张 384 × 384 或 768 × 384 布料纹理和一张 256 × 256 胸印，同队复用。背名和座号单独使用 160 × 160 纹理，天禄、LVG、LEV 和 G2 英雄联盟的背名使用 320 × 320，远景由 mipmap 降采样。渲染时无需联网。
- 5.2C 将帽徽、胸印与背号贴合曲面，使其与帽檐一起接受银幕光。应援棒增加金属握把和随观察角度变化的亮芯，不增加全屏后处理。
- [动画](../web/src/utils/theaterAvatar.ts)按昵称生成稳定相位。通过已有说话状态驱动嘴型，不采样语音内容。眨眼、视线、呼吸及应援节奏均在本机计算。
- [头部间距测试](../web/tests/avatarClearance.test.mjs)用四档座椅几何的前表面检测头部、发型、帽子与眼镜。覆盖前中后排的代表座位、快速反向转头、俯仰、惊讶和欢呼，67,284 组姿态的最小采样间距为 18.8 mm。仅覆盖采样点。
- [角色展示和影院机位](../web/tests/friends51.jsx)在隔离的 Windows 测试壳中使用实际模型。正侧背使用统一展示灯光，near 和 row 仅在测试包中调整镜头，audience 与 seat 使用原机位。测试成员使用构造数据。动作片按每秒 60 次更新、每秒输出 30 帧离线生成，不能据此衡量实时性能。

在仓库根目录运行。先编译服务端再执行协调服务测试。Rust 命令从 desktop 目录启动，以读取该目录下的 Cargo 配置。

~~~powershell
node --test web/tests/avatarPreferences.test.mjs web/tests/avatarClearance.test.mjs web/tests/friendPortrait.test.mjs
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
2. [主队合成](../web/src/utils/favoriteTeams.ts)在便装副本上覆盖队服与应援棒颜色，保留眼镜与头饰。选队不自动戴帽，主动选棒球帽时使用队色和帽徽。取消主队后从便装重新合成。旧版自动写入的 PARIVISION 值只有在用户明确选择过时才生效。
3. [常规入场](../web/src/components/JoinLobbyModal.tsx)和[智能房入场](../web/src/components/RoomLabEntry.tsx)发送当前外观。访客敲门时带入外观，通过审核时进入会话。[房内编辑](../web/src/App.tsx)在信令连接正常时发出 theater:update_avatar，roomAppearance 生成完整可见外观，保留单独管理的昵称徽章。
4. 房间端合并字段，再通过 room:members 分发成员快照。接收端按本地模型和队服表绘制，座位号从成员座位读取。动画和材质在本地生成，换装无需发送图片或逐帧骨骼数据。

### 编辑器的默认值

未逐项编辑过的旧外观由发型推导部分面部特征。首次换发型时，编辑器固定原来的脸型、肤色、眼眉嘴和发色，避免换发型连带改变五官。恢复「发须」会写入当前昵称对应的发型并清除自选发色和胡须。恢复「面容」清除头型、脸型、肤色、脸宽、脸长、下巴和脸颊。恢复「五官」清除眼睛、眉毛、鼻子、嘴巴和妆容，包括眼距、眼高、眼睛大小与嘴巴高度。五个部位也可分别恢复。恢复「配饰」清除眼镜、镜框大小及头饰。

### 字段与重置规则

[类型定义](../web/src/types.ts)区分完整 FanAvatar 和更新用 FanAvatarPatch。以下为更新事件的字段约定。省略字段保留旧值。数值越界或枚举未知时忽略该字段。

| 字段 | 合法值 | 清除或兼容规则 |
|---|---|---|
| [AV9～10 精调](avatar-studio.md) | 27 个可选整数，分为 −2～2、0～2、0～3 三种范围 | 省略保留，null 清除，0 有效 |
| headForm、faceCut | 0～3 | 省略保留，null 清除。扩展脸型同时发送近似 faceShape |
| art | [分层彩绘 v1](avatar-studio.md)，最多 6,144 字节和 64 笔 | 省略保留，null 清除，与 doodle 独立 |
| doodle | 受限笔迹，格式见 AV8 | 省略保留，null 清除 |
| hairStyle | 整数 0～8，依次为短发、低束发、齐刘海、卷发、中分、丸子头、寸头、双马尾、侧分长发 | 重置时发送按昵称计算的具体发型 |
| faceShape、eyes、brows、mouth | 各为整数 0～3 | null 清除对应个性设置 |
| skinTone、hairColor | 各为整数 0～5 | null 恢复默认 |
| irisColor | 整数 0～5，茶棕、墨灰、天蓝、青绿、紫晶、琥珀 | null 恢复茶棕 |
| beard | 整数 0～3，无、唇须、山羊胡、短络腮 | null 恢复无胡须，颜色跟随发色 |
| eyeSpacing、eyeHeight、eyeSize、mouthHeight、glassesSize | 各为整数 −2～2 | 0 是中档，null 清除 |
| eyewear | none、round、square、sun | none 明确不戴，null 回到旧配饰推导 |
| headwear | none、band、cap、beanie | 同上。选队不改变头饰 |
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

已提交基线 `fd8e921` 的常规房发型编号为 0～7，未纳入瞳色、胡须、眼睛大小、嘴巴高度和眼镜大小。当前工作区为 0～8。更早的服务可能只接受 0～3。[FIX7](fix6-fix7.md)在新版账号服务端兼容旧客户端缺失的新增字段，客户端检测到旧服务过滤时暂停自动保存。旧客户端只能显示自己支持的模型。修改协议要同步更新两套服务端校验、客户端类型、本机读取与房内序列化，并保留旧字段映射。队服剪裁和字标在客户端绘制，纯美术修改无需重启媒体服务。

## 设计背景与验收目标 · 三位朋友和同一套队服

初版通过调整同一块头发的高度表示四款发型。戴帽会隐藏头发，[选择主队](../web/src/utils/favoriteTeams.ts)还会用帽子替换眼镜。全员呼吸相位一致，进一步削弱了角色之间的区别。

参考[任天堂开发者访谈中的五官调整与发型层次](https://www.nintendo.com/en-us/whatsnew/ask-the-developer-vol-21-tomodachi-life-living-the-dream-part-2/)和[人物习惯设计](https://www.nintendo.com/us/whatsnew/its-time-to-get-creative-in-the-latest-trailer-for-tomodachi-life-living-the-dream/)，为 SyncStage 设计原创的圆润小人。保持当前坐高、视线和肩宽，先做三组差异清晰的组合。

| 试样 | 从背后看 | 转过头来 | 同一次欢呼 |
|---|---|---|---|
| 甲 | 帽后露出短碎发，坐姿微前倾 | 短平眉、窄圆眼、圆框眼镜 | 先轻点头，再举双棒 |
| 乙 | 侧分卷发从两边露出，肩放松 | 弧眉、笑眼，嘴角略翘 | 身体先抬，手腕跟上 |
| 丙 | 低束发从调节带上方穿出 | 偏长脸，细眉，表情平静 | 稍慢半拍，双棒举高后短暂停留 |

头型和刘海做真实轮廓，眉眼嘴用共享几何。帽下换短发片，眼镜独立保留。眨眼、呼吸按成员的稳定种子错开。邻座转头时眼睛先看过去，头跟上，肩膀最后小幅转动。保留现有视线同步和双手应援棒动作。待机时应援棒完全收起，避免连续晃动抢走银幕注意力。

**验收** 关闭头顶昵称，三位角色穿相同队服和帽子。切换座位、左右回头、俯仰、欢呼，确认能分别从侧面和背影辨认，帽檐无遮挡、后脑不穿靠背、本人靠背依然可见。测试使用本地构造的角色。

## 多项目主队和应援服

当前 47 个可选分部。保留原有 27 个 CS2 标识和顺序，另有 10 个无畏契约和 10 个英雄联盟分部。新分部使用 `val-` 和 `lol-` 前缀区分同一俱乐部，例如 `g2`、`val-g2`、`lol-g2`。全局仍只佩戴一套队服。原有账号、好友和房间协议继续使用 `teamId`。尚未更新队伍表的旧客户端只能依靠同步的基础配色与配饰显示新分部。

- [队伍表](../web/src/utils/favoriteTeams.ts)按项目和别名筛选，支持「VCT EDG」「LPL 滔搏」等多个关键词。点击队伍后使用[影院人物模型](../web/src/components/AvatarPreview.tsx)试穿，可以转身、看背号和试应援。按 Esc 先清空搜索，再关闭。关闭放弃草稿。「恢复自定义配色」也先试穿，再确认取消主队。
- [新增队徽来源](../web/public/team-logos/riot-sources.json)逐项记录 Riot 赛事官网队伍页及配套的 256 像素静态资源，参见 [PRX](https://valorantesports.com/en-US/teams/paper-rex) 和 [T1](https://lolesports.com/en-US/teams/t1)。客户端仅加载随包 PNG。游戏和俱乐部标志归相应权利人所有。对外分发前需核对使用条件。
- [款式与印花](../web/src/utils/jerseyCuts.ts)配合[领口、衣身和袖片](../web/src/utils/jerseyFabric.ts)绘制。穿着者左胸放队徽、右胸放所属项目标志。Liquid 两个分部和 The MongolZ 保留中置队徽，游戏标志放在下方。LEV 的队徽也在正中，游戏标志放在穿着者右肩下。47 套均去掉影院标志和赞助商广告。所有图案合成到现有贴图，无新增人物网格或逐帧绘制。
- CS2 使用 [Steam 客户端 App 730 图标](https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/730/324b323045b09bace182f928f4104dfcd93cb7f3.ico)内的 [256 像素 PNG](../web/public/team-logos/cs2-steam.png)，可对照 [SteamDB](https://steamdb.info/app/730/info/)。加载时从黄蓝两侧分别计算白色枪手的透明度，保留枪管与双腿之间的空隙。每张原图只提取一次，印花按衣料选择单色，Nemiga 深色胸片单独用米白。更换源图时要同步复查底色、透明度和缩放。
- [分部回归](../web/tests/teamDivisions.test.mjs)检查命名、队徽、搜索、记忆与清除。[造型回归](../web/tests/avatarClearance.test.mjs)检查剪裁与部件。实机验收可搜索 T1 轮换两个分部，核对试穿不写入偏好、关闭不提交，确认后大厅主题和个人资料显示对应分部，再恢复便装。

### BLG 英雄联盟白金款

[白金款绘制](../web/src/utils/blgJersey.ts)以用户提供的正背面实物图为准。仅 `lol-blg` 采用，无畏契约分部单独绘制。参考原图不进入仓库或安装包。

- 白色圆领和袖口、肩部金线、侧身蓝紫渐变和紫粉斜袖。左右袖采用单独缓存的纹理坐标，避开普通袖子前侧的镜像折返。两个细节等级都复用原模型、材质和绘制批次。
- 穿着者左胸是 BLG 队徽、右胸是英雄联盟标志，正中保留两排渐变描边的 BILIBILI GAMING 字样。去掉所有赞助和影院标志。
- 背面是蓝色 LPL 标记与背名，无座号。昵称开启时使用本机可见的房内昵称，沿用十字符上限。关闭或没有昵称时显示 BLG。对照样图中的 BIN 仅作为测试数据。
- 运行 [人物预览测试](../web/tests/friends51.mjs) 的 `blg` 场景可检查正面、斜侧与背面。回归覆盖[左右袖映射](../web/tests/avatarClearance.test.mjs)与[背名](../web/tests/blgJersey.test.mjs)。

### G2 英雄联盟深绿款

`lol-g2` 按用户提供的 [Prestige](https://g2esports.com/collections/g2-esports-all/products/g2-esports-prestige-2026-jersey) 正反面图绘制。保留素面墨绿、黑色圆领、黑肩缝和环绕袖口，粉色细线顺着前后裁片从领口延伸至腰侧，黑粉渐变只在侧片下部。肩部按人物模型作左右对称简化。左胸是米白武士面甲，右胸用同色英雄联盟标志替换原广告。背领下是简化的赛事小徽记和窄体背名。人物测试场景 `prestige` 中的 GAMERTAG 是示例，隐藏昵称时显示 G2。无畏契约和 CS2 两款继续使用红黑设计。

### LVG、天禄双分部和 LEV

以用户提供的商品正背面图为准，按影院模型比例绘制。照片、商店水印、分享码和赞助广告不进入客户端。三套新样式见[队服绘制](../web/src/utils/clubJerseys.ts)。

| 项目与标识 | 试穿时核对 |
|---|---|
| CS2 · `lynn-vision` | 搜索 LVG。黑色竹叶暗纹、腰侧金色饰边、银色双行 LYNN VISION 与左袖 LVG 字样。黑色背面只印背名 |
| CS2 · `tyloo` | 保留[酒红龙纹款](../web/src/utils/tylooJersey.ts)的黑红 V 领、白色枪手和 TYLOO 字标。白色座号下缘带微型龙标 |
| 无畏契约 · `val-tyloo` | 白底浅灰交叉纹、黑色拼片、圆领红色短边。左胸为 [TYLOO GAMING](https://valorantesports.com/en-US/teams/tyloo-gaming) 队徽，右胸为无畏契约标志。背面保留 VCT CN、黑色背名和座号 |
| 无畏契约 · `val-lev` | 搜索 LEV、Leviatán、Leviatan 或利维坦。藏蓝至亮蓝渐变、青色龙鳞和云纹，胸口居中使用 [Leviatán Esports](https://valorantesports.com/en-US/teams/leviatan-esports) 队徽。背面保留领下小徽和背名，无座号 |

四套都保留可见昵称的大小写，隐藏昵称时回退为队名缩写。[人物模型](../web/src/utils/avatarShapes.ts)在两档细节等级分别缓存展开的衣身及袖片纹理坐标，避免胸、背、袖中心镜像。各分部按 ID 独立缓存 768 × 384 布料贴图，沿用已有材质批次和同步协议。运行[人物预览](../web/tests/friends51.mjs)的 `clubs`、`clubbacks` 场景对照三套正背面，`tyloo` 核对两个分部。[几何回归](../web/tests/avatarClearance.test.mjs)检查接缝、背名和号码。

### 新分部参考

优先采用可核对的近期官方队服。下表区分品牌套装、赛季款和影院自行搭配的配色。公开零售图和队伍页只作美术参考，不能据此确认所有分部在最新比赛穿着相同款式。图案随影院人物比例重新设计，未复制球衣照片。

| 分部 | 款式依据与影院处理 |
|---|---|
| 无畏契约 T1、英雄联盟 T1 | [2026 常规款](https://en.goalstudio.com/product/2026-t1-uniform-jersey/7497/category/762/display/1/)黑白拼接、红色滚边用于前者。[英雄联盟世界赛款](https://en.goalstudio.com/product/2026-t1-worlds-uniform-jersey/9436/category/762/display/1/)采用奶白菱纹、酒红收口和金色胸徽 |
| 无畏契约 PRX、SEN、TL | [PRX 2026/27](https://shop.pprx.team/products/prx-official-match-jersey-2026-27) 的 DinoMarine 蓝色骨架纹、粉领和袖部恐龙轮廓，[Sentinels 2026](https://shop.sentinels.gg/products/2026-sentinels-pro-jersey?variant=46316609863869) 红色配暗纹，[Liquid 2026](https://store.teamliquid.com/collections/team-liquid-2026-pro-kit) 海军蓝配白滚边 |
| 两个项目的 Fnatic、G2 | [Fnatic 2026](https://shop.fnatic.com/products/2026-fnatic-pro-jersey) 黑橙拼袖和背部环纹。G2 分别参考 [Pro Kit](https://g2esports.com/collections/g2-esports-all/products/g2-esports-jersey-2026) 和 [Prestige](https://g2esports.com/collections/g2-esports-all/products/g2-esports-prestige-2026-jersey)，以红黑、深绿粉边区分 |
| 英雄联盟 Gen.G、HLE | [Gen.G 2026 世界赛](https://en.gengshop.com/product/2026-worlds-official-player-jersey/350)采用奶白底金色虎纹。[HLE](https://lolesports.com/en-US/teams/hanwha-life-esports) 采用黑橙肩线和侧焰 |
| 无畏契约 EDG、BLG | [EDG 上海款](https://www.sina.cn/news/detail/5335861593900308.html)用粉白玉兰和金线。[BLG](https://valorantesports.com/en-US/teams/bilibili-gaming) 没有确认相应赛季实物，使用深蓝底和青粉拼片 |
| 英雄联盟 EDG、TES、JDG、WBG | 参考 [EDG](https://www.shopnings.com/li-ning-lpl-2024-spring-edg-lol-jersey/)、[TES](https://www.shopnings.com/li-ning-lpl-tes-top-esports-lol-jersey/)、[JDG](https://jdgaming.shop/products/2026-jdg-ewc-jersey)、[WBG](https://www.shopnings.com/custom-lol-wbg-lpl-jersey/) 各季零售及定制款，分别以黑底冰蓝、红白金云纹、黑肩红白拼色、白底黑红区分 |

## CS2 赛季应援服参考

以 [PGL 新加坡 Major 参赛阵容](https://www.hltv.org/major/invites)为索引，核对公开搜索中的 HLTV 选手照片。前 24 支为 Major 战队页，最后三支参考 HLTV 战队主页。名册可能留有旧照，不能据此判定每支队的最新版本或未拍到的背面。FURIA 以 [决赛](https://www.hltv.org/news/46243/furia-crowned-pgl-major-singapore-champions-with-3-1-victory-over-navi) 和 [MVP 照](https://www.hltv.org/news/46244/molodoy-claims-pgl-major-singapore-mvp-medal) 为准。Legacy 参考[比赛现场](https://www.hltv.org/news/46156/legacy-beat-bb-to-move-into-1-1-pool)。

使用既有队标和原创程序纹理。保留各队字标与袖边，胸前标志采用上面的多项目布局。FURIA 字标单独绘制。FURIA、BETBOOM 和 TYLOO 在主菜单以 6 号为试穿示例，房内采用座号。B8 固定印 88，其余不印大号数字。打开昵称时背名取昵称前十个字符，关闭时显示队名缩写。主队主题色和应援棒配色独立于衣服颜色。没有随客户端分发赛事照片。

| 参考页 | 影院采用的特征 |
|---|---|
| [Ninjas in Pyjamas](https://www.hltv.org/major/team/4411/Ninjas%20in%20Pyjamas) | [25 周年](https://nip.gl/products/25th-anniversary-jersey)炭黑底、米白窄边和纪念字样 |
| [PARIVISION](https://www.hltv.org/major/team/12467/PARIVISION) | [俱乐部资料](https://parivision.gg/upload/PARIVISION%20Press%20Kit.pdf)的青绿几何底和黑色肩袖 |
| [FaZe](https://www.hltv.org/major/team/6667/FaZe) | [2026 款](https://esportsinsider.com/2025/11/faze-clan-2026-esports-jersey-reveal)黑红数码迷彩 |
| [Eternal Fire](https://www.hltv.org/major/team/11251/Eternal%20Fire) | 黑色暗纹加暗金领边 |
| [100 Thieves](https://www.hltv.org/major/team/8474/100%20Thieves) | [2026 主场款](https://100thieves.com/blogs/all/2026-primary-jersey)黑底配红色横带 |
| [FUT](https://www.hltv.org/major/team/13286/FUT) | [十周年款](https://futesports.store/products/2026-fut-x-adidas-originals-jersey-black)黑底白领、三道肩带 |
| [Nemiga](https://www.hltv.org/major/team/7969/Nemiga) | 白底和橙黑斜片，简化为左右呼应 |
| [Natus Vincere](https://www.hltv.org/major/team/4608/Natus%20Vincere) | [2026 款](https://shop.navi.gg/product/navi-2026-pro-kit-jersey)石墨黑配黄色侧纹 |
| [G2](https://www.hltv.org/major/team/5995/G2) | 暗红主体和黑肩，白色细线 |
| [1win](https://www.hltv.org/major/team/10621/1win) | 浅灰底，黑肩红线 |
| [Astralis](https://www.hltv.org/major/team/6665/Astralis) | [2026 款](https://www.astralis.gg/products/astralis-2026-official-custom-player-jersey)的地图色块 |
| [MOUZ](https://www.hltv.org/major/team/4494/MOUZ) | [2026 红款](https://shop.esl.com/products/mouz-pro-jersey-2026-red)红色竖纹、翻领和浅金队徽 |
| [Aurora](https://www.hltv.org/major/team/11861/Aurora) | [俱乐部商店](https://shop.auroragg.com/jerseys/)的深底青色网纹 |
| [Spirit](https://www.hltv.org/major/team/7020/Spirit) | 银灰色鳞纹和冷灰领边 |
| [BETBOOM](https://www.hltv.org/major/team/12394/BETBOOM) | [新加坡 Major 款](https://www.cybersport.ru/tags/cs2/betboom-team-predstavila-dzhersi-komandy-na-pgl-major-singapore-2026)黑底和红白条纹袖 |
| [Falcons](https://www.hltv.org/major/team/11283/Falcons) | [2026/27](https://shop.esl.com/collections/is-team-test/products/team-falcons-pro-jersey-2026-27-green) 深绿、古金线和双星 |
| [Liquid](https://www.hltv.org/major/team/5973/Liquid) | [海军蓝 2026](https://shop.esl.com/collections/jerseys/products/team-liquid-pro-jersey-2026-navy-blue) 细竖纹、白色 V 领和中置徽章 |
| [9z](https://www.hltv.org/major/team/9996/9z) | 黑紫主体和深紫领边 |
| [MIBR](https://www.hltv.org/major/team/9215/MIBR) | 藏蓝色配白色领袖 |
| [FURIA](https://www.hltv.org/major/team/8297/FURIA) | 采用[黑金款](https://shop.furia.gg/products/camiseta-oficial-furia-adidas-26-27-preta)肩带、暗斑和星标，另核对用户提供的正背实拍 |
| [Legacy](https://www.hltv.org/major/team/12468/Legacy) | 采用对阵 BETBOOM 时的黄黑款 |
| [Lynn Vision](https://www.hltv.org/major/team/8840/Lynn%20Vision) | 黑底竹叶、金色腰饰和银色双行字标 |
| [The MongolZ](https://www.hltv.org/major/team/6248/The%20MongolZ) | [火马款](https://tactica.gg/news/the-mongolz-unveil-fire-horse-jersey-for-the-major)金色火焰和中置徽章 |
| [Vitality](https://www.hltv.org/major/team/9565/Vitality) | 黑底、黄色 V 纹和三星。[2027 公告](https://vitality.gg/en-asia/blogs/presse/team-vitality-et-son-equipementier-fulllife-revelent-le-nouveau-maillot-pro-2027)只参考图形，未确认 CS2 参赛款 |
| [BIG](https://www.hltv.org/team/7532/big) | 海蓝底，浅色弧线 |
| [B8](https://www.hltv.org/team/11241/b8) | [商店款](https://shop.b8esports.gg/)黑底细白线与 88 |
| [TYLOO](https://www.hltv.org/team/4863/tyloo) | 以用户提供的酒红龙纹款正反面为准，见上方天禄双分部说明 |

**验收** 在 [WebView2 人物预览](../web/tests/friends51.mjs) 中，`marks` 对比相同姿势的旧方形图标和单色印花。`cs2-shirts`、`val-shirts`、`lol-shirts` 展示正面，后缀改为 `-backs` 检查背面。逐件检查 CS2 剪影色值与透明区域，覆盖侧胸和中置两种位置。kits 检查原有 27 支 CS2 队伍的正面和徽标加载。divisions 展示其余 20 套分部队服。两组均由[人物预览测试](../web/tests/friends51.mjs)生成，还需在选择页逐一试穿。uniform 与 reverse 展示同一造型换穿三队服装的正反面。后续需用暗蓝夜景和红色赛场画面检查背部和侧面辨识度，慢移观察边缘闪烁，关灯时检查亮度是否抢过银幕。

## 回归与故障定位

| 场景 | 操作与预期 |
|---|---|
| 编辑与恢复 | 选中分、方框眼镜和针织帽，换 FURIA，换队前后头饰和眼镜保持不变。仅重置五官，重启后发型和配饰仍保留 |
| 双端同步 | A 用预览版开房，B 用同版敲门，通过后互看。B 改眼高再重置，A 应看到两次变化。交换座位核对背号，再用第三端迟到加入核对当前快照 |
| 昵称可见性 | 仅 A 关闭昵称，A 看到队名缩写，B 的显示偏好不变。该选项不隐藏成员列表里的昵称 |
| 旧版混用 | 分别接旧协调服务和新内置房间，对照成员快照中的字段。若字段已丢失，先检查房主或协调服务版本。若字段齐全，检查查看方的资源版本 |
| 断线与恢复 | 检查编辑时信令是否已连接。断线期间不保证补发。恢复后重新应用一次外观或重新进房，检查新的成员快照 |
| 展示正常但房内不符 | 先对照当前主队、座位与昵称选项，再对比房间开灯、关灯和银幕光。若特写空白，检查 WebGL 初始化和客户端资源是否配套 |

**仍需实机验收** 在空场、三人、满座下固定播放同一段 1080p60 视频。记录绘制调用、GPU 帧时、实际银幕帧率和转头最慢帧，验证远处简化、后台节能以及进退房资源释放。分别在 SDR 和 HDR 下复看灯光。离线出图和协议测试不能证明满座时的性能。
