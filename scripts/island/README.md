# 杭州、上海、重庆、广州、成都与苏州浮岛模型库

[苏州 Blender 源场景](suzhou.blend) · [苏州 GLB](../../apps/web/src/island3d/assets/suzhou.glb) · [成都 Blender 源场景](chengdu.blend) · [成都 GLB](../../apps/web/src/island3d/assets/chengdu.glb) · [广州 Blender 源场景](guangzhou.blend) · [广州 GLB](../../apps/web/src/island3d/assets/guangzhou.glb) · [重庆 Blender 源场景](chongqing.blend) · [重庆 GLB](../../apps/web/src/island3d/assets/chongqing.glb) · [上海 Blender 源场景](shanghai.blend) · [上海 GLB](../../apps/web/src/island3d/assets/shanghai.glb) · [杭州 Blender 源场景](hangzhou.blend) · [杭州 GLB](../../apps/web/src/island3d/assets/hangzhou.glb) · [运行时代码](../../apps/web/src/island3d/Scene.tsx)

在 Blender 中打开源场景可编辑组合和材质。视口使用顶点颜色，轻量件和未用的车站、博物馆、小旗默认隐藏。运行时会按行程组装它们。GLB 是零件库，每个部件的原点保留在本地坐标系内，整座岛的摆放由运行时完成。单独把 GLB 全部导入原点会看到零件重叠。

> 以下 PowerShell 命令中的 `$env:BLENDER` 是本机 Blender 可执行文件命令或路径的通用占位符：运行前先设置，例如 `$env:BLENDER = 'blender'`（已加入 `PATH`）或指向你自己的 Blender 安装位置。请勿在文档中写死本机绝对路径。

## 苏州 · 平江河

苏州模型库含 14 种部件的完整与轻量两档。[布局和航线](../../apps/web/src/island3d/suzhou.json)为 Blender 与网页共用的数据。[河床和码头](suzhou/canal.py)、[虎丘塔](suzhou/tower.py)、[园林](suzhou/garden/__init__.py)、[平江路民居](suzhou/houses/__init__.py)、[石拱桥](suzhou/bridge.py)和[乌篷船](suzhou/boat/__init__.py)分别建模。[航线函数](../../apps/web/src/island3d/suzhou.ts)由切线计算船头方向，水面材质使用同一位置和航向绘制尾波。游船标记固定在码头。

```powershell
& $env:BLENDER --background --factory-startup --offline-mode --python-exit-code 1 --python scripts/island/build.py -- suzhou
node apps/web/scripts/pack-island.mjs suzhou
& $env:BLENDER --background --factory-startup --offline-mode scripts/island/suzhou.blend --python-exit-code 1 --python scripts/island/suzhou/verify_scene.py
```

更改船身、桥洞或水巷后，复验两档船体和岸边物体的相交情况，并同步更新[平面预览图](../../apps/web/src/island3d/assets/suzhou.webp)。

## 成都 · 锦江茶园

[布局文件](../../apps/web/src/island3d/chengdu.json)记录五个固定地标、八个普通地块、竹林、眼睛和茶汤的位置。[熊猫](chengdu/panda.py)的眼睛使用独立原点。[茶馆](chengdu/teahouse/__init__.py)、[宽窄巷子](chengdu/lanes/__init__.py)、[盖碗茶席](chengdu/gaiwan/__init__.py)和[竹林](chengdu/bamboo.py)与[江岸及木桥](chengdu/landscape.py)分开建模。模型库共有 15 种部件，各含完整和轻量两档。

[浏览器动画](../../apps/web/src/island3d/chengdu.ts)按茶汤表面的位置生成三股茶汽。竹竿和叶片的偏移量随离地高度增加，根部保持原位。开启减少动态效果后，熊猫睁眼，竹林和茶汽停止持续动画。手工修改模型后应同时更新[平面回退图](../../apps/web/src/island3d/assets/chengdu.webp)。

```powershell
& $env:BLENDER --background --factory-startup --offline-mode --python-exit-code 1 --python scripts/island/build.py -- chengdu
node apps/web/scripts/pack-island.mjs chengdu
& $env:BLENDER --background --factory-startup --offline-mode scripts/island/chengdu.blend --python-exit-code 1 --python scripts/island/chengdu/verify_scene.py
```

## 广州 · 珠江两岸

[布局文件](../../apps/web/src/island3d/guangzhou.json)记录广州塔、骑楼、海心桥、站台、五棵木棉、八处行程地块和弯轨参数。模型库有 16 种部件，各含完整和轻量两档。[广州塔](guangzhou/canton.py)用两层交叉钢架围合双曲面，[西关骑楼](guangzhou/arcade/__init__.py)有四间连续店铺的拱廊。[海心桥和街区](guangzhou/city.py)与[江岸和轨道](guangzhou/waterfront.py)共享同一水面高度。

[电车模型](guangzhou/tram/__init__.py)按三节车厢各自的切线布置。[动画](../../apps/web/src/island3d/guangzhou.ts)按弧线位置切换前进、停站和折返。[木棉树和花朵](guangzhou/kapok/__init__.py)复用几何，每棵树有五朵独立运动的落花，按水面或岸边高度落定。减少动态效果时不再持续绘制。原始零件在 Blender 中可编辑，动作、分时灯光和水面倒影由浏览器计算。

```powershell
& $env:BLENDER --background --factory-startup --offline-mode --python-exit-code 1 --python scripts/island/build.py -- guangzhou
node apps/web/scripts/pack-island.mjs guangzhou
& $env:BLENDER --background --factory-startup --offline-mode scripts/island/guangzhou.blend --python-exit-code 1 --python scripts/island/guangzhou/verify_scene.py
```

重新制作后应同步更新广州封面画布导出的 [WebP 回退图](../../apps/web/src/island3d/assets/guangzhou.webp)。

## 重庆 · 山城与长江索道

重庆包含 17 种部件，每种有完整和轻量两档。浏览器与 Blender 从 [chongqing.json](../../apps/web/src/island3d/chongqing.json) 读取四处固定地标、八个高低不同的地块、索塔、索缆和轨道参数。[山体与江岸](chongqing/hills.py)、[洪崖洞](chongqing/hongya/__init__.py)、[李子坝站与列车](chongqing/rail/__init__.py)、[索塔与车厢](chongqing/cable/__init__.py)、[桥梁和轨道](chongqing/transit.py)及[街区建筑](chongqing/streets.py)共用顶点色和材质编号。

[运动计算](../../apps/web/src/island3d/transit.ts)沿轨道和分段索缆更新车辆位置。两辆缆车使用相反的行进方向。车站和索塔始终保留在支撑位置。行程加入和撤销只更改地标的选中状态、标记和路线。开启减少动态效果时，车厢保持静止并可选中。平面图来自浏览器对重庆封面初始视角的透明画布导出。

## 上海 · 黄浦江两岸

独立模型库含 14 种部件，每种两档细节。只加载当前城市的 GLB。运行时和 Blender 从 [shanghai.json](../../apps/web/src/island3d/shanghai.json) 读取四处固定地标和八个通用地块。城市判断和地名在 [cities.ts](../../apps/web/src/island3d/cities.ts)。地点名匹配东方明珠、外滩、陆家嘴和黄浦江时，第一站复用原地标，再次到访时分配普通地块。轮渡持续往返，相关活动的标记固定在码头。

[河道与街道](shanghai/riverfront.py)按 X 轴切分同一椭圆地块。修改河道时要同步[轮渡轨迹](../../apps/web/src/island3d/river.ts)、[水面着色](../../apps/web/src/island3d/water.ts)和[航线测试](../../apps/web/src/island3d/shanghai.test.ts)。[天际线和街区](shanghai/architecture.py)、[外滩](shanghai/bund/__init__.py)、[东方明珠](shanghai/pearl/__init__.py)与[渡船](shanghai/ferry/__init__.py)复用杭州的材质编号。上海的 lamp 发玫红色光，glass 提供蓝色反光，window 按位置分批点亮。平面回退使用同一上海模型的浏览器透明画布渲染图。

## 复建

已有 GLB 可直接构建网页。仅在重新制作模型时需要 Blender 5.2 和已安装的工作区依赖。从仓库根目录运行以下 PowerShell 命令。本次使用 Blender 5.2.2 LTS。重新生成会覆盖生成的源场景和 GLB。手工编辑前请另存副本，长期形状修改应同步到建模脚本。

```powershell
& $env:BLENDER --background --factory-startup --offline-mode --python-exit-code 1 --python scripts/island/build.py
node apps/web/scripts/pack-island.mjs
pnpm web:build:demo
pnpm web:demo
```

上面的命令默认生成杭州。单独生成上海时把前两行换成以下命令，再构建网页。工作树中的静态预览图 `apps/web/src/island3d/assets/shanghai.webp` 来自上海封面的初始镜头，手动变更场景后应一并更新。

```powershell
& $env:BLENDER --background --factory-startup --offline-mode --python-exit-code 1 --python scripts/island/build.py -- shanghai
node apps/web/scripts/pack-island.mjs shanghai
```

单独生成重庆并重开场景做碰撞采样时，使用下面的命令。静态预览位于 `apps/web/src/island3d/assets/chongqing.webp`。

```powershell
& $env:BLENDER --background --factory-startup --offline-mode --python-exit-code 1 --python scripts/island/build.py -- chongqing
node apps/web/scripts/pack-island.mjs chongqing
& $env:BLENDER --background --factory-startup --offline-mode scripts/island/chongqing.blend --python-exit-code 1 --python scripts/island/chongqing/verify_scene.py
```

1. [基础几何](kit.py)使用 Y 轴向上、正 Z 朝前的局部坐标。几何合并为每类一个网格，色板和局部遮蔽写进顶点颜色。
2. [山地、茶垄与植被](terrain.py)、[断桥、画舫和亭子](waterfront/scenery.py)、[江南建筑](village/buildings.py)和[雷峰塔](landmarks/leifeng.py)共用相同单位、光照和材质规格。每个模块同时生成高细节和低细节两版，低细节名以 `Lite_` 开头。
3. [导出脚本](build.py)只允许后台运行，先在 `.cache/island-raw/` 生成未压缩 GLB，再在独立场景中组装并保存 Blender 文件。未使用用户正在编辑的 Blender 文档。
4. [打包器](../../apps/web/scripts/pack-island.mjs)按 1/8192 场景单位量化浮点值，压缩后逐块解码，校验属性及有向三角形。Meshopt 解码器随网页打包。
5. [行程投影](../../apps/web/src/island3d/projection/index.ts)只提取活动标识、标题、类别、顺序、时间和保护状态。变更后投影来自独立规则对提案的内存复算。模型选择是名称分类，未识别名称在杭州使用亭子，在上海、重庆、广州、成都和苏州使用小公园。它不生成地理坐标。
6. [空间排布](../../apps/web/src/island3d/layout.ts)使用八个建设位，雷峰塔、断桥有固定位置，超出八站按组浏览。金线不跨组绘制。相机参数单独存在 IndexedDB 的 `morrow-island-v1/cameras`，不改变行程版本或 JSON 备份。
7. 动画采用 GSAP 和 React Three Fiber 的按需绘制。画面可见时游船、波光和荷叶按约 30 Hz 刷新，交互时按显示帧请求重绘。减少动态效果模式停止持续水面动画，视角和选站操作仍可用。湖声默认关闭，开启后仍受总静音和页面可见性控制。

## 材质与光照

在建模脚本中，颜色可写成 `#RRGGBB:材质名`，例如 `#FFC76B:window`。每个网格的 COLOR_0 保存颜色和局部环境遮蔽。UV0 的 U 存粗糙度，V 在导出后标记材质族。Blender 和 glTF 的 V 轴方向相反，映射见 [kit.py](kit.py)。当前 UV0 不能直接拿去重做贴图展开。若增加新材质，请同步修改 [Three.js 材质](../../apps/web/src/island3d/finishes.ts)和[压缩包解码测试](../../apps/web/src/island3d/finish.test.ts)。

| 类型 | 用途 |
|---|---|
| porcelain、stone、leaf | 光滑瓷面、石材颗粒和树冠 |
| wood、tile、lacquer | 木纹、深浅瓦沟和漆木檐柱 |
| gold、glass | 反光的金饰和展馆玻璃 |
| lamp、window | 灯笼、窗纸和沿湖路灯 |

[日光参数](../../apps/web/src/island3d/light.ts)按行程当地时间插值，日落后逐步点亮窗格和路灯。切换提案时保留手动试光状态。完整档用镜像相机更新[湖面反射](../../apps/web/src/island3d/water.ts)，波纹、船尾扰动和浅水颜色在水面着色器内计算。轻量档保留灯窗和水纹，不再执行镜像相机与光晕绘制。浏览器的动态效果在 Three.js 运行，Blender 文件保留模型、顶点色与基础材质接线。

## 性能复验

先构建静态演示，再用 `node scripts/bench-island.mjs`。运行器会临时监听 127.0.0.1:4195，使用隔离 Chrome 会话，在 `.cache/lake-metrics/frames.json` 写入测量结果。它统计实际 WebGL 调用所在的动画帧，并记录缓冲尺寸、绘制调用、三角面、相机转角及帧间隔。这个指标不能证明实体手机的渲染、功耗和触摸延迟。
