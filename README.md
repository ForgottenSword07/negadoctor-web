# negadoctor-web

基于 [darktable](https://github.com/darktable-org/darktable) `negadoctor` 模块（Kodak Cineon 胶片密度学与相纸印相模型）构建的**浏览器端实时胶片负片预览与快扫 Web App**。

通过 WebGL2 直接接管摄像头实时画面，在手机或电脑上将彩色负片（C-41 橙色片基）与黑白负片以 60fps 实时反相为正片，兼顾**日常随手看片（非标准环境）**与**标准背光板精调翻拍**两种工作流。

---

## 核心特性与设计定位

### 1. 严谨物理内核（源自 darktable `negadoctor`）
- **对数光密度反相**：在线性光空间（Linear RGB）按物理透射率 $T = I / D_{\min}$ 解算胶片光密度，而非简单的 `255 - RGB` 反相。
- **对数空间双段色彩校正**：分离调节阴影底色偏移（`wb_low`）、曝光偏移（`offset`）、胶片动态范围（`D_max`）与高光照明增益（`wb_high`），精准剥离彩色负片的橙色色罩。
- **虚拟暗房相纸模拟**：还原相纸黑位密度（`black`）、号数反差（`gamma`）、放大机曝光量（`exposure`）与高光软滚降（`soft_clip`），保留胶片自然的高光过渡与肤色质感。

### 2. 双场景工作流：从“随手对着屏幕看”到“标准灯箱快扫”
- **随手预览模式（Casual / 非严谨环境开箱即用）**
  - **免点击实时自适应校准**：针对单手拿底片、单手拿手机且相机自动白平衡（AWB）漂移的场景，后台低频统计取景框内抗噪分位数，自动追踪并平滑解算三通道密度区间，镜头扫到哪一格即刻收敛出正常正片，并支持随时**一键锁定参数**。
  - **画幅遮罩与杂光剔除**：提供 35mm（`3:2`）、半格、120（`6×6` / `6×7`）等居中取景遮罩，自动剔除齿孔纯白漏光与手指边缘黑影对测光的干扰。
  - **非标光源补偿**：支持**一键空拍背光平场匀光（Flat-Field）**（消除台灯照白纸、窗户或屏幕边缘暗角引起的阴阳偏色）、**表面环境反光扣除（Flare Subtraction）**（改善开灯看片时正片高光发灰）与**屏幕背光去摩尔纹滤波**。
  - **手持友好交互**：常驻一键水平镜像翻转（药膜面/片基面拿反时秒翻正文字与人脸）、90° 旋转，以及单击画面定格 + 双指缩放检视细节。
- **标准灯箱模式（Standard / Pro 精调翻拍）**
  - 完整保留 `negadoctor` 经典三栏参数调节与吸管采样自动解算器（采样真实片基 `Dmin`、动态范围与中性灰）。
  - 内置实时**峰值对焦（Focus Peaking）**（辅助看清银盐/染料颗粒合焦）与**原始信号过曝斑马纹（Raw Clipping Zebra）**（防止片基过曝死白）。
  - 支持 **GPU 16位浮点多帧堆栈降噪抓拍**（连续叠加多帧显著压低 8-bit 蓝通道暗部噪点）与高分辨率正片导出，同时支持导入本地已拍好的底片图像进行后期调色。

### 3. 平台支持策略
- **主力目标平台：Android Chrome**
  - 深度调用 Chromium / Android Camera2 扩展约束：支持**硬件锁定白平衡与手动色温**、**手动曝光/曝光补偿（向右曝光 ETTR）**、**手动微距对焦距离**、多摄像头切换与硬件变焦。
  - 支持 `ImageCapture.takePhoto()` 传感器全像素拍照、Display-P3 广色域显示、`WakeLock` 屏幕常亮、**俯拍灯箱时的屏幕方向锁定**以及全离线 PWA 桌面安装。
- **低复杂度跨平台兼容**
  - **桌面端 Chrome / Edge**：外接 UVC 微距摄像头或微单 HDMI 采集卡时，可直接复用硬件白平衡/曝光/对焦控制与全部桌面调色能力。
  - **iOS Safari / Firefox**：基于 `MediaStreamTrack.getCapabilities()` 运行时能力自发现，自动隐藏底层不支持的硬件滑块，完整保留 60fps WebGL2 实时反相、自动追踪校准、触控吸管、多帧堆栈抓拍与画面定格功能。

---

## 仓库目录说明

- `negadoctor.c` / `negadoctor.cl`：来自 darktable 上游的 `negadoctor` 模块 C 源码与 OpenCL 核函数，作为本项目核心数学模型与自动解算器的基准参考。
- `AGENTS.md`：面向 AI 编程代理与开发者的架构约束、数学移植细节及跨平台开发规范。
- `LICENSE`：GNU General Public License v3.0 协议文本。

---

## 开发路线图 (Roadmap)

- [ ] **Phase 1 — 核心引擎**：搭建轻量化前端工程（Vite + TypeScript + WebGL2），1:1 移植 `negadoctor` 渲染管线、`sRGB <-> Linear` 色彩空间转换与预设体系。
- [ ] **Phase 2 — 相机与移动端取景器**：实现 Android Chrome 能力自发现相机控制器（硬件锁 WB/AE/Focus、多摄切换、`requestVideoFrameCallback` 省电同步）及触屏抽屉式调色 UI。
- [ ] **Phase 3 — 非标环境鲁棒增强**：上线画幅取景框遮罩、10Hz 分位数自动追踪 + 一键锁定、空拍背光平场匀光、环境反光扣除、屏幕去摩尔纹、镜像与定格放大。
- [ ] **Phase 4 — 高画质抓拍与 PWA**：实现 `RGBA16F` 多帧浮点堆栈降噪拍照、`ImageCapture` 高像素导出、本地底片图片导入、常亮/方向锁与离线 PWA 支持。

---

## 致谢与开源协议 (License)

本项目核心密度学反相模型源自 [darktable](https://www.darktable.org/) 项目的 `negadoctor` 模块（Copyright © darktable developers）。

本项目基于 **GNU General Public License v3.0 or later (GPL-3.0-or-later)** 协议开源，详见 [LICENSE](./LICENSE)。
