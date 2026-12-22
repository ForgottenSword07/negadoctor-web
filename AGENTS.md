# AGENTS.md

本文件为在此仓库工作的 AI 编程代理（Coding Agents）与贡献者提供核心架构准则、算法移植规范、移动端交互约束与平台兼容性规范。开始编写或修改业务代码前请先阅读本指南。

---

## 1. 项目定位、工作区边界与开源合规

- **目标**：将 darktable `negadoctor` 胶片负片密度学模块构建为纯前端、零后端依赖的实时摄像头预览与快扫 Web App。
- **平台策略**：**Android Chrome 原生 Web 能力优先（First-Class）**，桌面 Chrome/Edge（UVC 摄像头/采集卡）与 iOS Safari / Firefox 通过**运行时能力探测（Capability-Driven Fallback）**在低复杂度下优雅降级兼容。
- **环境适应性**：必须同时满足**标准背光板严谨翻拍**与**非标准随手预览**（对着电脑/手机屏幕、窗户、普通台灯手持看片）。
- **工作目录严格隔离**：**仅允许在当前工作目录内产生任何变更**（包括但不限于依赖安装、缓存、日志与临时构建文件）。包管理器缓存已通过 `.npmrc` 固定在项目内 `.npm-cache/`，并在 `.gitignore` 中忽略（`node_modules/`、`dist/`、`.npm-cache/` 等），禁止污染用户全局目录。
- **开源合规与 Credits**：仓库受 **GPL-3.0-or-later** 约束（见 `LICENSE`）。新增源码与第三方依赖必须与 GPLv3+ 兼容，禁止引入专有或协议冲突的代码；界面左上角定制 Logo（`public/logo.svg`）点击弹窗中必须保留版权声明、本仓库链接以及对 darktable 上游项目的 Credits 致谢。

---

## 2. 仓库目录结构与参考源码 (`negadoctor.c` / `negadoctor.cl`)

- `negadoctor.c` / `negadoctor.cl`：来自 darktable 上游，作为**数学与物理模型的唯一基准真值（Ground Truth）**保留在根目录。
- `src/core/`：`negadoctor.ts`（物理反相、自动解算器与抗裸背光追踪器）、`syntheticNegative.ts`（程序化物理测试负片）、`paramHelp.ts`（全部参数全屏详解与暗房对应数据）、`negadoctor.test.ts`（Vitest 单元测试）。
- `src/gl/`：`shaders.ts`（GLSL ES 3.0 着色器）、`renderer.ts`（WebGL2 实时管线、平场校正与 `RGBA16F` 多帧堆栈导出）。
- `src/camera/`：`cameraController.ts`（能力自发现相机控制）、`systemHelpers.ts`（常亮锁与方向锁）。
- `src/ui/`：`touchSlider.ts`（移动端滑块邻域+方向锁定防误触控制器）。
- `public/`：`logo.svg`、`icon.svg`、`manifest.webmanifest`、`sw.js`（新增静态资源时须同步更新 `sw.js` 预缓存列表与 `CACHE_NAME`）。
- `.github/workflows/deploy.yml`：推送 `main` 后自动执行 `npm ci && npm test && npm run build` 并部署至 GitHub Pages（`vite.config.ts` 使用 `base: './'`）。

### 上游算法移植与已知修正
1. **不要编译 GTK / darktable 胶水代码**：`negadoctor.c` 中约 70% 为 darktable pixelpipe 与 GTK3/Bauhaus 控件代码，无需编译为 WASM。核心移植基准仅为 `commit_params()`（L238–L266）、`negadoctor.cl`（L22–L53）与 `_process_pixel()`（L268–L324）、选区自动解算器 `apply_auto_*()`（L636–L806）以及预设 `init_presets()`（L394–L425）。
2. **上游公式不一致修正**：`negadoctor.c` L795 `apply_auto_exposure()` 中 `RGB[c] += p->wb_low[c] * p->offset;` 漏乘了 `p->wb_high[c]`（对比 L248 `commit_params()` 与 L769 `apply_auto_black()` 均乘了 `p->wb_high[c]`）。TypeScript 移植版须统一乘上 `wb_high[c]`，保持与 Shader 严格一致。
3. **GLSL 除零与 `NaN` 防护**：移动端 GPU（Adreno / Mali）执行三元表达式 `?:` 时可能同时求值两分支。Shader 中须采用无分支 `mix(..., step(...))`、以 `max(u_softClipComp, 1e-5)` 保护 `soft_clip == 1.0` 除零、对 `exp()` 指数做上界保护，并保留输入透射率下界 `THRESHOLD = 2.3283064365386963e-10`（`-32 EV`）与 `pow(max(x, 0.0), gamma)` 非负底数保护。
4. **非标光源参数范围放宽**：将 `wb_high` / `wb_low` 放宽至 `[0.1, 4.0]`（原版为 `[0.25, 2.0]`），以消除 2700K 暖灯或低显指屏幕背光下的交叉偏色（Crossover）。

---

## 3. 技术栈与渲染管线约束

- **极简前端技术栈**：**Vite + TypeScript + 原生 WebGL2 + 原生 CSS + Vitest + PWA**，保持零重型运行时依赖、秒级冷启动与流畅触控响应。
- **实时视频通路铁律**：
  - 摄像头 `<video>` 帧必须直接通过 `gl.texImage2D(..., videoElement)` 上传至 WebGL 纹理渲染，优先使用 `HTMLVideoElement.requestVideoFrameCallback` 对齐相机真实帧率（回退为 `requestAnimationFrame`），**严禁在实时预览循环中使用 2D Canvas `getImageData` 每帧回读全图到 CPU**。
- **完整 Shader 处理顺序（全程 `highp float`）**：
  1. **UV 几何变换**：先计算显示坐标下的裁剪与水平镜像/90° 旋转，再映射回物理传感器坐标 `rawUv`。
  2. **色彩空间线性化**：对摄像头输入的 sRGB 信号执行精确分段 `sRGB -> Linear`（EOTF）解码（多帧堆栈传入的线性 FBO 跳过二次解码）。
  3. **非标环境前端补偿（可选开关，默认直通无损）**：
     - *去屏幕摩尔纹*：YCoCg 空间 9 点色度低通滤波（保留亮度颗粒锐度，消除显示器/平板像素晶格彩纹）；
     - *去表面环境反光（Flare Subtraction）*：`linear = max(linear - u_flare, THRESHOLD)`，扣除开灯环境下底片表面的加性反光雾翳；
     - *空拍背光平场校正（Flat-Field）*：在原始传感器坐标 `rawUv` 上执行 `linear /= max(texture(u_flatField, rawUv).rgb, 0.05)`，确保平场采样后继续镜像或旋转仍保持物理对齐。
  4. **核心 `negadoctor` 密度反相与虚拟相纸模拟**：严格对应 `negadoctor.cl` 公式。
  5. **输出编码与辅助叠加层**：执行 `Linear -> sRGB`（若设备支持 `display-p3` 画布色域则按对应色域配置），并在取景阶段可选叠加**原始信号过曝斑马纹（监控反相前 `rawSrgb` 是否死白）**与**峰值对焦（Focus Peaking）**（注意：拍照导出时必须自动关闭辅助叠加层、原片对比与画幅暗角遮罩）。

---

## 4. 非严谨环境自适应算法规范

1. **内缩安全测光核与 AWB 无关的裸背光剔除**：
   - 自动追踪（约 110ms 节流）与框内一键自动校准仅采样低分辨率缓冲（`128×96`，保证主线程开销 < 0.5ms），且必须采用**内缩安全测光核（`computeMeteringRoi`）**——在 `3:2` / `6×6` / `4:3` 遮罩内再上下内缩 16%、左右内缩 10%（全幅模式下取中心 `64%×64%`），避开 35mm 上下两排齿孔与胶片边缘漏光。
   - **严禁直接使用绝对 `min` / `max` 或仅靠 `> 0.98` 过曝判断**：手机自动曝光下显示器白屏在齿孔处常落在 `0.6~0.9` 线性区间而未过曝。`computeRobustRoiStats` 必须采用两遍统计：剔除过曝（`luma > 0.92` 或单通道 `> 0.95`）与黑边遮挡（`luma < 0.008`），并在彩色 C-41 模式下执行**相机 AWB 无关的裸背光色比剔除**（剔除三通道同步偏亮且 `R/B` 比值显著低于底片中位 `R/B` 的齿孔裸背光像素）。
   - **手动吸管例外**：用户手动点选的 `5%×5%` 单点采样应设 `rejectBareBacklight: false`，完全信任用户选择的采样点。
2. **物理参数双向互通与阴影中性化**：
   - 自动解算基于抗噪分位数 **`p02 / p97`** 与 **`p50` 阻尼中间调校正**映射到标准 `NegadoctorParams`（`Dmin`、`Dmax`、`wbHigh` 等）并进行 EMA 平滑。
   - 自动追踪解算时须将 **`offset` 固定为 `0`**（由通道均匀的 `black` 保留暗部趾部余量），防止三通道不同的 `wbHigh` 通过 `wbHigh[c] * offset * wbLow[c]` 向阴影注入偏色。
   - 用户点击 **[锁定校准]** 或手动拖动调色滑块时，立即冻结当前解算参数并同步至手动滑块，实现“自动扫片 → 一键锁定 → 手动微调”无缝衔接。

---

## 5. 移动端交互与参数文档规范

- **吸管精准选点（释放后生效）**：所有吸取操作（`D min`、`WB Low`、`WB High`）必须采用 **`pointerdown` 启动瞄准 → `pointermove` 自由拖动 → `pointerup` 释放生效**（严禁按下即生效）。拖动期间须在落点显示十字准星，并在手指上方（顶边自动下翻）弹出实时局部放大镜、采样色环与 `R/G/B` 读数；拖出画布范围松手须安全取消而不改参数。
- **防误触滑条（`src/ui/touchSlider.ts`）**：抽屉内所有静态与动态 `<input type="range">` 在触屏端（`@media (hover: none), (pointer: coarse)`）禁用原生点击即跳，统一由委托监听器执行双重判定：① **滑块圆点邻域命中**（水平 `±34px`、垂直 `±28px`）；② **方向意图锁定**（垂直 `≥ 8px` 优先滚屏，水平需越过 `14px` 死区且 `|dx| ≥ 1.5 × |dy|` 后以相对位移平滑微调）。桌面端鼠标保持原生点拖体验。
- **全屏参数详解与传统暗房对应边界（`src/core/paramHelp.ts`）**：
  - 所有参数调节项均须配备 `?` 帮助控件，点击打开全屏详解卡片（展示实时值、物理原理、方向变化、实操建议、联动跳转与上下项切换）。
  - **传统暗房对应严格边界**：`darkroom` 板块仅用于填写在传统光学暗房放大中具备**明确、直接物理对应**的参数（当前为 9 项：`filmStock`、`Dmin`、`Dmax`、`offset`、`wbHigh`、`black`、`gamma`、`softClip`、`exposure`）；对于纯数字补偿、抓拍或手机硬件采集参数（如 `wbLow`、`flatField`、`antiMoire`、`flare`、`captureMode` 及相机硬件控制），**严禁牵强附会**，必须省略 `darkroom` 字段并在卡片中自动隐藏对应区块。

---

## 6. Android Chrome 优先与跨平台降级规范

所有平台相关 API 必须采用**特性探测（Feature Detection）**而非 UA 硬编码：

- **相机约束（`MediaStreamTrack.getCapabilities()`）**：
  - 申请流时默认使用 `{ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false }`（或用户指定的 `deviceId` / 4K 档位），`<video>` 标签必须始终带有 `playsinline` 和 `muted` 属性以兼容 iOS Safari。
  - 动态读取 `track.getCapabilities?.()`：仅当返回对象包含 `whiteBalanceMode`、`colorTemperature`、`exposureMode`、`exposureCompensation`、`exposureTime`、`iso`、`focusMode`、`focusDistance`、`zoom` 时，才在相机控制面板渲染对应的硬件锁定开关、滑块及其 `?` 帮助控件。
- **高画质拍照双通路**：
  - **多帧浮点堆栈（首选默认）**：探测 `EXT_color_buffer_float` 扩展，通过 Ping-Pong FBO（不依赖 `EXT_float_blend`）在 `RGBA16F` 帧缓冲中连续累加平均 `N` 帧线性图像后再执行反相导出；若不支持浮点 FBO，则自动回退至 `RGBA8` Ping-Pong 混合。
  - **传感器全像素拍照**：仅当 `typeof ImageCapture !== 'undefined'` 且 `takePhoto` 可用时暴露“全像素拍照”选项，解码后检查 `gl.getParameter(gl.MAX_TEXTURE_SIZE)`（超限时自动等比缩放至最大纹理尺寸内）离屏渲染导出。
- **系统级体验增强**：
  - `navigator.wakeLock?.request('screen')`：页面可见且相机开启时自动保持常亮，捕获异常静默降级。
  - `screen.orientation?.lock?.(...)`：支持俯拍灯箱锁定横竖屏；在非全屏或不支持的浏览器（如 iOS Safari）中捕获 Promise 拒绝并静默忽略（界面本身需提供画面内容旋转按钮作为兜底）。

---

## 7. 本地开发与验证注意事项

- **标准校验命令**：修改代码后须运行 `npm test && npm run build`，确保核心算法、回归测试、参数帮助完整性、滑条手势测试以及 TypeScript / Vite 生产构建全部通过。
- **HTTPS 安全上下文**：手机通过局域网 IP（`192.168.x.x`）访问开发服务器测试摄像头时，浏览器强制要求 HTTPS 安全上下文（推荐通过 `adb reverse tcp:5173 tcp:5173` 映射至手机 `http://localhost:5173`，无需自签名证书即可在 Android Chrome 获得完整安全上下文与 PWA 权限）。
- **无摄像头环境自测**：保持内置程序化物理测试负片（C-41 标准 / 恶劣非标光源模拟 / 黑白）与本地图像导入入口可用，确保无物理摄像头时仍能完整验证渲染、吸管解算与导出管线。
