# アル・アジフ (Al Azif) — WebGL2 Live2D Studio & Character Pack

<div align="center">

**零 SDK 浏览器原生 WebGL2 Live2D Studio 与 47 件 2× 超清角色包**  
Zero-SDK browser-native WebGL2 Live2D Studio & 47-part 2× Ultra-HD Character Pack for **Al Azif (アル・アジフ / 艾尔)**

![Desktop Studio Neutral](./docs/studio-desktop-neutral.png)

</div>

---

## 项目来源与署名 / Origin & Credits

- **作者 / Author & Rigging**: **Antigravity**
- **上游项目来源 / Upstream Engine & Skill**: 本项目的零 SDK WebGL2 渲染引擎、4×4 贝塞尔 FFD 形变、Physics3 耦合摆锤物理、本地 MediaPipe ARKit 52 面捕框架、Studio 界面与 `nb3-live2d-studio` 制作流程均衍生自开源项目 **[Misakago/langcore-live2d-studio](https://github.com/Misakago/langcore-live2d-studio)**（遵循上游 **AGPL-3.0** 协议）。
- **上游角色包追踪 / Upstream Tracking Issue**: [Misakago/langcore-live2d-studio#157](https://github.com/Misakago/langcore-live2d-studio/issues/157)
- **角色原型 / Character Inspiration**: 《斩魔大圣 Demonbane》中的魔导书少女 **アル・アジフ（Al Azif / 艾尔）**。本项目美术部件与模型资产仅作非商业同人学习与技术展示用途。

---

## 效果预览 / Showcase

| 开心表情与星芒眼 / Happy & Starry | 极限转体与摆臂 / Extreme Tilt & Physics | 移动端 / Mobile (2× Retina) |
| :---: | :---: | :---: |
| ![Happy](./docs/studio-desktop-happy.png) | ![Tilt](./docs/studio-desktop-tilt.png) | ![Mobile](./docs/studio-mobile-home.png) |

---

## 角色模型与技术亮点 / Technical Highlights

- **47 件原生 2× 超清透明拆件（4× SSAA）**：逻辑画布保持 `864×1152`（与上游 `Misakago/langcore-live2d-studio` 100% 兼容，无需修改上游引擎），全部 47 件贴图以 `1728×2304` 空间输出，并附带 **8px RGB 边缘色扩（Edge Bleeding）** 与 **最高 8× 各向异性过滤 + 最低 2× 离屏缓冲超采样**，浅色与深色背景下边缘均顺滑无锯齿、无暗边。
- **还原原设的双层洋服结构**：一体化 `16×28` 网格 `jacket_torso` 无接缝整合了外层高领锯齿蕾丝、门襟倒 V 分叉（含 4 颗小红蝴蝶结）与多层荷叶边，以及内部连续褶皱白色内衬短裙与完整锯齿花边下摆。
- **精确 3D 前后遮挡关系**：
  - 背后红发带绕过双臂后自然向腰后收束，无多余垂尾外露；
  - 腕部红蝴蝶结与长飘带（`wrist_ribbon_R/L`）位于手部后方、袖套紧身红环带随手臂刚性联动，确保任意物理摆动帧下五指始终位于红丝带前方；
  - 纤细双臂内置隐藏式球形肩窝余量，大幅度摆臂与转体时蕾丝肩口依然严丝合缝。
- **精细面部、发层与口型**：5× 宏观真透明拆分的 7 层翡翠眼（眼白 Stencil 蒙版、翡翠虹膜、双高光、魔导星芒、上下睫毛、独立双眼皮），6× 宏观手绘渐变羽翼闭眼微笑睫毛、1:1 下眼睑联动开合、72px 原设透眉、暖桃粉鼻影与鼻梁微高光、对称居中前发与纯净独立后发幕布、原设断线微笑嘴型、5 层 Stencil A/I/E 张口以及匹配双层渐变（无牙无黑点）的 O/U 圆唇。
- **100% 本地隐私面捕**：内置离线 MediaPipe WASM 与 FaceLandmarker 模型，支持实时 ARKit 52 面部表情驱动、隐私线框画中画、桌面端与移动端触控手势。

---

## 快速下载与运行 / Download & Quick Start

### 方式一：直接下载静态成品包（推荐，免安装编译）
1. 前往本仓库右侧 **[Releases（最新 `v1.1.0`）](https://github.com/lxtm/al-azif-live2d-studio/releases/latest)** 下载 `al-azif-live2d-studio-static.zip` 并解压。
2. 在解压目录启动任意本地 HTTP 静态服务（注意：不可直接双击 `index.html`，否则浏览器会因 `file://` 跨域策略拦截贴图与摄像头权限）：
   ```bash
   npx serve .
   # 或使用 Python
   python -m http.server 4173
   ```
3. 浏览器打开 `http://localhost:4173`（或终端提示的 `localhost` 地址）即可体验完整交互与本地摄像头面捕。

### 方式二：克隆源码本地运行
```bash
git clone https://github.com/lxtm/al-azif-live2d-studio.git
cd al-azif-live2d-studio
npm install

# 开发模式（默认 http://localhost:5173）
npm run dev

# 或生产构建与预览（默认 http://localhost:4173）
npm run build
npm run preview
```

### 方式三：作为 Character Pack 接入上游 `langcore-live2d-studio`
本仓库已同步提供开箱即用的上游兼容角色包（含 `zh-CN / zh-TW / en / ja / ko` 五语种 `pack.json`、`schema 2` 的 `rig.json`、`avatar.png` 与 47 件 2× 部件）：
- `character-pack/src/characters/al-azif/pack.json`
- `character-pack/public/characters/al-azif/`

将上述两个目录对应复制进 [Misakago/langcore-live2d-studio](https://github.com/Misakago/langcore-live2d-studio) 根目录即可直接识别加载，无需改动上游引擎代码。

---

## 开源协议与声明 / License

- **源代码（Source Code）**：遵循上游项目相同的 **GNU Affero General Public License v3.0 (AGPL-3.0)**，详见 [LICENSE](./LICENSE)。
- **角色模型与美术资产（Character Artwork & Model Assets）**：按 **CC BY-NC-ND 4.0** 仅限非商业展示与学习使用；角色原型版权归原权利方所有，严禁用于任何商业用途。
