# AGENTS.md

本文件为在此仓库工作的 AI 编程代理（Coding Agents）与贡献者提供核心架构准则、算法移植规范与平台兼容性约束。开始编写或修改业务代码前请先阅读本指南。

---

## 1. 项目定位与开源合规

- **目标**：将 darktable `negadoctor` 胶片负片密度学模块构建为纯前端、零后端依赖的实时摄像头预览与快扫 Web App。
- **平台策略**：**Android Chrome 原生 Web 能力优先（First-Class）**，桌面 Chrome/Edge（UVC 摄像头/采集卡）与 iOS Safari / Firefox 通过**运行时能力探测（Capability-Driven Fallback）**在低复杂度下优雅降级兼容。
- **环境适应性**：必须同时满足**标准背光板严谨翻拍**与**非标准随手预览**（对着电脑/手机屏幕、窗户、普通台灯手持看片）。
- **开源协议**：仓库受 **GPL-3.0-or-later** 约束（见 `LICENSE`）。新增源码与第三方依赖必须与 GPLv3+ 兼容，禁止引入专有或协议冲突的代码。

---

## 2. 上游参考源码说明 (`negadoctor.c` / `negadoctor.cl`)

根目录下的 `negadoctor.c` 与 `negadoctor.cl` 来自 darktable 上游，作为**数学与物理模型的唯一基准真值（Ground Truth）**保留在仓库中：

1. **不要编译 GTK / darktable 胶水代码**：`negadoctor.c` 中约 70% 为 darktable pixelpipe 生命周期与 GTK3/Bauhaus 控件代码，无需编译为 WASM。核心移植对象仅为：
   - 参数预合成：`commit_params()`（`negadoctor.c` L238–L266）
   - GPU 逐像素核函数：`negadoctor.cl`（L22–L53）及 `_process_pixel()`（`negadoctor.c` L268–L324）
   - 选区自动解算器：`apply_auto_Dmin / Dmax / offset / WB_low / WB_high / black / exposure`（`negadoctor.c` L636–L806）
   - 默认参数与彩色/黑白胶片预设：`dt_iop_negadoctor_params_t`（L70–L91）与 `init_presets()`（L394–L425）
2. **已知上游细节修正与移动端 GPU 数值安全**：
   - **上游公式不一致修正**：`negadoctor.c` L795 `apply_auto_exposure()` 中 `RGB[c] += p->wb_low[c] * p->offset;` 漏乘了 `p->wb_high[c]`（对比 L248 `commit_params()` 与 L769 `apply_auto_black()` 均乘了 `p->wb_high[c]`）。在 TypeScript 移植版中应统一乘上 `wb_high[c]`，确保自动曝光解算与实际 Shader 输出严格一致。
   - **GLSL 除零与 `NaN` 防护**：移动端 GPU（Adreno / Mali）执行三元表达式 `?:` 时可能同时求值两个分支。当 `soft_clip` 设为 `1.0` 时，`soft_clip_comp = 1.0 - soft_clip = 0.0`，必须在 Shader 或 uniform 预计算中用 `max(soft_clip_comp, 1e-5)` 保护除法，同时保留输入透射率下界阈值 `THRESHOLD = 2.3283064365386963e-10`（`-32 EV`）及 `pow(max(x, 0.0), gamma)` 非负底数保护。
   - **非标光源参数范围放宽**：原版 UI 将 `wb_high` / `wb_low` 限制在 `[0.25, 2.0]`。在非标背光（如 2700K 暖灯叠加橙色色罩、低显指屏幕背光）下，内部解算与高级滑块应允许更宽的补偿范围（如 `[0.1, 4.0]`），以消除通道斜率失配引起的交叉偏色（Crossover）。

---

## 3. 技术栈与渲染管线约束

- **极简前端技术栈**：推荐使用 **Vite + TypeScript + 原生 WebGL2 + 标准 CSS / 轻量组件**，保持零重型运行时依赖、秒级冷启动与流畅触控响应。
- **实时视频通路铁律**：
  - 摄像头 `<video>` 帧必须直接通过 `gl.texImage2D(..., videoElement)` 上传至 WebGL 纹理渲染，优先使用 `HTMLVideoElement.requestVideoFrameCallback` 对齐相机真实帧率（回退为 `requestAnimationFrame`），**严禁在实时预览循环中使用 2D Canvas `getImageData` 每帧回读全图到 CPU**。
- **完整 Shader 处理顺序（全程 `highp float`）**：
  1. **UV 几何变换**：支持水平镜像翻转（药膜面/片基面快速翻正）、90° 倍数旋转与画幅裁剪显示。
  2. **色彩空间线性化**：对摄像头输入的 sRGB 信号执行精确分段 `sRGB -> Linear`（EOTF）解码（`negadoctor` 物理密度模型建立在线性透射率之上）。
  3. **非标环境前端补偿（可选开关，默认直通无损）**：
     - *去屏幕摩尔纹*：轻量级色度低通滤波（保留亮度颗粒锐度，消除显示器/平板像素晶格彩纹）；
     - *去表面环境反光（Flare Subtraction）*：`linear = max(linear - u_flare, THRESHOLD)`，扣除开灯环境下底片表面的加性反光雾翳；
     - *空拍背光平场校正（Flat-Field）*：`linear /= max(texture(u_flatField, uv).rgb, 0.05)`，抵消台灯/白纸/窗户等不均匀背光分布。
  4. **核心 `negadoctor` 密度反相与虚拟相纸模拟**：严格对应 `negadoctor.cl` 公式。
  5. **输出编码与辅助叠加层**：执行 `Linear -> sRGB`（若设备支持 `display-p3` 画布色域则按对应色域配置），并在取景阶段可选叠加**原始信号过曝斑马纹（监控反相前 `texColor` 是否死白）**与**峰值对焦（Focus Peaking）**（注意：拍照导出时必须自动关闭辅助叠加层与画幅暗角遮罩）。

---

## 4. 非严谨环境自适应算法规范

1. **取景框 ROI 隔离与离群值过滤**：
   - 自动校准与实时自动追踪仅采样居中画幅遮罩（如 `3:2` / `6×6` / `4:3`）内的低分辨率下采样缓冲（如 `128×96`，每 100ms 采样一次即可，保证主线程开销 < 0.5ms）。
   - **严禁直接使用绝对 `min` / `max`**：必须先剔除疑似裸背光/齿孔漏光像素（如亮度 `> 0.98`）及疑似手指/黑框遮挡像素（如亮度 `< 0.005`），再基于直方图分位数（如 `1%` 与 `99%` 分位）估算三通道有效透射率上下界。
2. **物理参数双向互通**：
   - “随手自动追踪模式”利用三通道分位数解算出的结果，必须映射回标准 `negadoctor` 参数结构（`Dmin`、`D_max`、`wb_high`、`offset` 等）并进行指数滑动平均（EMA）防闪烁。
   - 用户点击 **[锁定校准]** 时，直接冻结当前解算参数并同步至手动滑块，实现“自动扫片 → 一键锁定 → 手动微调”无缝衔接。

---

## 5. Android Chrome 优先与跨平台降级规范

所有平台相关 API 必须采用**特性探测（Feature Detection）**而非 UA 硬编码：

- **相机约束（`MediaStreamTrack.getCapabilities()`）**：
  - 申请流时默认使用 `{ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false }`（或用户指定的 `deviceId` / 4K 档位），`<video>` 标签必须始终带有 `playsinline` 和 `muted` 属性以兼容 iOS Safari。
  - 动态读取 `track.getCapabilities?.()`：仅当返回对象包含 `whiteBalanceMode`、`colorTemperature`、`exposureMode`、`exposureCompensation`、`exposureTime`、`iso`、`focusMode`、`focusDistance`、`zoom` 时，才在相机控制面板渲染对应的硬件锁定开关与滑块。
- **高画质拍照双通路**：
  - **多帧浮点堆栈（首选默认）**：探测 `EXT_color_buffer_float` 扩展，在 `RGBA16F` 帧缓冲中连续累加平均 `N` 帧（如 8~16 帧）线性图像后再执行反相导出；若设备不支持浮点 FBO，则优雅回退至 `RGBA8` Ping-Pong 混合或单帧最高分辨率渲染。
  - **传感器全像素拍照**：仅当 `typeof ImageCapture !== 'undefined'` 且 `takePhoto` 可用时暴露“全像素拍照”选项，解码后检查 `gl.getParameter(gl.MAX_TEXTURE_SIZE)`（超限时自动等比缩放至最大纹理尺寸内）离屏渲染导出。
- **系统级体验增强**：
  - `navigator.wakeLock?.request('screen')`：页面可见且相机开启时自动保持常亮，捕获异常静默降级。
  - `screen.orientation?.lock?.(...)`：支持俯拍灯箱锁定横竖屏；在非全屏或不支持的浏览器（如 iOS Safari）中捕获 Promise 拒绝并静默忽略（界面本身需提供画面内容旋转按钮作为兜底）。

---

## 6. 本地开发与验证注意事项

- **HTTPS 安全上下文**：手机通过局域网 IP（`192.168.x.x`）访问开发服务器测试摄像头时，浏览器强制要求 HTTPS 安全上下文（开发配置需支持本地 SSL 或提示通过 `adb reverse tcp:<port> tcp:<port>` 映射至手机 `http://localhost:<port>`，后者在 Android Chrome 上无需自签名证书即可获得完整安全上下文与 PWA 权限）。
- **无摄像头环境自测**：开发与自动化测试时必须支持**导入静态测试负片图像（或内置程序化合成色罩测试图）**驱动同一套 WebGL2 渲染管线，确保在无物理摄像头的环境下也能完整验证所有参数、吸管自动解算器与导出功能。
