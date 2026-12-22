<p align="center">
  <img src="./public/logo.svg" alt="negadoctor-web logo" width="280" />
</p>

# negadoctor-web

基于 [darktable](https://github.com/darktable-org/darktable) `negadoctor` 模块（Kodak Cineon 胶片密度学与相纸印相模型）构建的**浏览器端实时胶片负片预览与快扫 Web App**。

> **在线体验 (GitHub Pages)**：https://forgottensword07.github.io/negadoctor-web/
> （支持无摄像头环境下直接体验内置 C-41 彩色 / 恶劣光源模拟 / 黑白测试负片，或导入本地底片图片；在 Android Chrome 打开即可调用后置摄像头实时取景并安装为离线 PWA。）

---

## 核心特性

### 1. 严谨物理内核（源自 darktable `negadoctor`）
- **线性光对数光密度反相**：全程 `highp float` WebGL2 管线，先执行精确 `sRGB -> Linear` 解码，再按物理透射率与 `negadoctor.cl` 公式完成光密度反相与相纸印相模拟。
- **双段色彩校正与虚拟暗房**：完整支持片基 `Dmin`（黑白自动收拢为单通道）、`D_max`、`offset`、阴影偏色 `wb_low`、高光照明 `wb_high`（放宽至 `[0.1, 4.0]` 以适配非标光源）、相纸黑位 `black`、号数反差 `gamma`、高光软滚降 `soft_clip`（含 Adreno/Mali 除零防 `NaN` 保护）与 `exposure (EV)`。
- **全套 darktable 吸管自动解算器**：支持点选片基 `Dmin`、阴影/高光中性灰与框内一键自动校准（并修正了上游 `negadoctor.c` L795 自动曝光漏乘 `wb_high` 的公式不一致）。

### 2. 双场景工作流：从“随手对着屏幕看”到“标准灯箱快扫”
- **随手预览模式（Casual / 非标环境开箱即用）**
  - **免点击实时自适应追踪**：每 110ms 对居中画幅 ROI（`128×96`）执行离群值剔除（过滤齿孔裸背光与手指黑影）+ `1% / 99%` 分位数解算与 EMA 平滑，随时可一键 **[锁定校准]** 转为手动精调。
  - **非标光源补偿**：支持**空拍背光平场匀光（Flat-Field）**、**去表面环境反光（Flare Subtraction）**与**屏幕背光去摩尔纹（YCoCg 色度滤波）**。
  - **手持友好工具**：一键水平镜像翻转、90° 旋转、`3:2` / `6×6` / `4:3` / 全幅画幅遮罩、原片/正片实时对比，以及一键定格（支持双指/滚轮缩放平移检视）。
- **标准灯箱模式（Android Chrome 优先）**
  - 基于 `MediaStreamTrack.getCapabilities()` 自动探测并渲染硬件**锁定白平衡 / 手动色温 K**、**锁定曝光 / 曝光补偿 (ETTR) / ISO**、**手动对焦距离**与**多镜头/变焦**控件；iOS Safari 等平台自动优雅降级。
  - 内置实时**峰值对焦（Focus Peaking）**与**原始信号过曝斑马纹（Raw Zebra）**。
  - 支持 **GPU `RGBA16F` 8 帧浮点堆栈降噪抓拍**、`ImageCapture.takePhoto()` 全像素拍照导出，以及 `WakeLock` 常亮锁、俯拍方向锁与离线 PWA。

---

## 本地开发与手机调试

本项目将 `.npmrc` 缓存与依赖均限定在当前工作目录内（已写入 `.gitignore`）：

```bash
# 安装依赖（缓存与日志均位于当前目录 .npm-cache/）
npm install

# 运行单元测试（核心数学与抗噪算法验证）
npm test

# 启动本地开发服务器
npm run dev

# 类型检查与生产构建
npm run build
```

> **Android 手机联调摄像头提示**：浏览器调用摄像头要求 HTTPS 安全上下文。连接 USB 后执行 `adb reverse tcp:5173 tcp:5173`，即可在手机 Chrome 直接访问 `http://localhost:5173` 获得完整的安全上下文、硬件 Camera2 约束与 PWA 权限，无需配置自签名证书。

---

## 仓库目录说明

- `negadoctor.c` / `negadoctor.cl`：darktable 上游 `negadoctor` 参考源码（数学真值基准）。
- `src/core/`：`negadoctor` 核心物理数学、自动解算器、非标环境分位数追踪器、物理测试负片生成器与单元测试。
- `src/gl/`：WebGL2 着色器与实时渲染/平场校正/`RGBA16F` 多帧堆栈导出管线。
- `src/camera/`：能力自发现相机控制器与系统常亮/方向锁辅助模块。
- `public/`：PWA `manifest.webmanifest`、离线 `sw.js` 与矢量图标。
- `.github/workflows/deploy.yml`：GitHub Actions 自动构建、测试并部署至 GitHub Pages。
- `AGENTS.md`：面向 AI 编程代理与开发者的架构约束与移植规范。

---

## 开发路线图 (Roadmap)

- [x] **Phase 1 — 核心引擎**：Vite + TypeScript + WebGL2 架构，1:1 移植 `negadoctor` 渲染管线、`sRGB <-> Linear` 色彩空间转换、单元测试与预设体系。
- [x] **Phase 2 — 相机与移动端取景器**：Android Chrome 能力自发现相机控制器（硬件锁 WB/AE/Focus、多摄切换、`requestVideoFrameCallback` 帧同步）及暗房抽屉式触屏 UI。
- [x] **Phase 3 — 非标环境鲁棒增强**：画幅取景框遮罩、10Hz 分位数抗噪自动追踪 + 一键锁定、空拍背光平场匀光、环境反光扣除、屏幕去摩尔纹、镜像与定格缩放。
- [x] **Phase 4 — 高画质抓拍与部署**：`RGBA16F` 8 帧浮点堆栈降噪拍照、`ImageCapture` 全像素导出、本地底片导入、内置测试负片、PWA 离线封装与 GitHub Pages 自动部署。

---

## 致谢与开源协议 (License)

本项目核心密度学反相模型源自 [darktable](https://www.darktable.org/) 项目的 `negadoctor` 模块（Copyright © darktable developers）。

本项目基于 **GNU General Public License v3.0 or later (GPL-3.0-or-later)** 协议开源，详见 [LICENSE](./LICENSE)。
