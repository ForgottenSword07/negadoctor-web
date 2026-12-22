/*
 * Comprehensive parameter help documentation for negadoctor-web
 * Grounded in darktable negadoctor (Kodak Cineon densitometry), mobile camera imaging physics,
 * and traditional optical darkroom enlargement / printing craft.
 * Licensed under GNU GPL-3.0-or-later.
 */

import type { NegadoctorParams, NonStandardOptions } from './negadoctor';

export type ParamHelpId =
  | 'filmStock'
  | 'Dmin'
  | 'Dmax'
  | 'offset'
  | 'flatField'
  | 'antiMoire'
  | 'flare'
  | 'wbLow'
  | 'wbHigh'
  | 'black'
  | 'gamma'
  | 'softClip'
  | 'exposure'
  | 'captureMode'
  | 'hwWhiteBalance'
  | 'hwExposure'
  | 'hwFocus'
  | 'hwZoom';

export interface DarkroomCorrespondence {
  /** Equivalent concept, paper property, or optical hardware in a traditional wet darkroom */
  equivalent: string;
  /** Concrete hands-on operation performed by a darkroom printer */
  operation: string;
}

export interface ParamHelpEntry {
  id: ParamHelpId;
  category: string;
  title: string;
  techName: string;
  pipelineStage: string;
  summary: string;
  physics: string;
  darkroom: DarkroomCorrespondence;
  decreaseEffect: string;
  increaseEffect: string;
  tips: string[];
  related: ParamHelpId[];
  formatCurrentValue?: (ctx: HelpValueContext) => string;
}

export interface HelpValueContext {
  params: NegadoctorParams;
  env: NonStandardOptions;
  hasFlatField: boolean;
  captureMode: string;
  hwSummary?: Partial<Record<'hwWhiteBalance' | 'hwExposure' | 'hwFocus' | 'hwZoom', string>>;
}

export const PARAM_HELP_LIST: ParamHelpEntry[] = [
  {
    id: 'filmStock',
    category: '胶片属性 · Film Properties',
    title: '胶片类型与预设',
    techName: 'film_stock (Color C-41 / B&W)',
    pipelineStage: '参数预合成阶段（决定片基模型与默认反差曲线）',
    summary: '切换彩色负片（三通道独立橙色片基模型）与黑白负片（单通道中性片基模型），一键加载 darktable 经典初始预设。',
    physics:
      '彩色负片（如 C-41 工艺）具有厚重的橙色色罩，R/G/B 三个通道的片基透射率差异极大（默认约 1.13 / 0.49 / 0.27），需要三通道独立标定 D min；而黑白银盐负片的片基基本无色，启用黑白模式后系统会自动将 D min 收拢为单一亮度参数，避免无谓的色偏，同时仍保留 WB High 以便后期创意调出暖调或冷调相纸风格。',
    darkroom: {
      equivalent: '选择彩色 RA-4 放大工艺（彩色相纸 + 二向色滤镜放大头）vs 黑白银盐放大工艺（黑白相纸 + 常规/多号数放大头）',
      operation:
        '暗房开工前根据底片类型选用彩色 RA-4 相纸或黑白银盐相纸，并切换对应安全灯（黑白可用红/琥珀安全灯，彩色 RA-4 需全黑环境）；彩色工艺需先用放大头 C/M/Y 滤色片中和橙色片基，黑白工艺则只需配合反差号数滤镜控制阶调。',
    },
    decreaseEffect: '彩色负片预设：默认 D max = 1.6、Gamma = 4.0，适配 C-41 橙色色罩与低反差彩色乳剂。',
    increaseEffect: '黑白负片预设：默认 D max = 2.2、Gamma = 5.0，适配高密度跨度银盐底片与传统黑白相纸反差。',
    tips: [
      '拍黑白胶片时务必切至“黑白负片”，避免随手自动追踪误将底片暖调环境光当成彩色色罩去强行拉色。',
      '如果正在预览黑白底片但想要暗房温调/硒调质感，可在切为黑白后微调“校正”页的 WB High。',
    ],
    related: ['Dmin', 'Dmax', 'gamma'],
    formatCurrentValue: ({ params }) => (params.filmStock === 'bw' ? '黑白负片 (B&W)' : '彩色负片 (C-41)'),
  },
  {
    id: 'Dmin',
    category: '胶片属性 · Film Properties',
    title: '片基色 D min（红 / 绿 / 蓝）',
    techName: 'Dmin[R, G, B]',
    pipelineStage: '第 1 步：线性透射率转对数光密度  D = -log10(Dmin / I)',
    summary: '代表“未曝光透明片基（片边或帧间隙）”的透光颜色与亮度，是整个负片反相公式的零密度基准支点。',
    physics:
      '在 Kodak Cineon 密度学模型中，光密度定义为底片相对透明片基吸收光线的对数比值。准确设定 D min 会在线性除法中同时消除两件事：① 彩色负片的橙色色罩与冲洗化学灰雾；② 背光源的整体色温偏色（如暖黄台灯或偏蓝屏幕）。当输入像素等于 D min 时，其对数密度恰好为 0，反相后对应最深的阴影黑位。',
    darkroom: {
      equivalent: '彩色放大的“基础滤色包（Filter Pack）”、黑白放大的“最短至黑曝光基准（MTMB）”',
      operation:
        '在黑白暗房中，将未曝光的透明片边盖在相纸上做阶梯试条，找出刚好让片基在相纸上晒出纯黑（相纸最大黑度）的最短曝光时间（Minimum Time to Maximum Black）；在彩色放大中，则通过拨动放大头的 Y（黄）/ M（品红）滤色轮建立该胶卷的基础滤色包，中和片基橙色色罩与化学灰雾。',
    },
    decreaseEffect: '调小某通道 D min：该通道片基被认为更暗，反相后整体画面向该通道的“互补色”偏移（例如减小蓝色会偏黄），同时整体暗部变浅。',
    increaseEffect: '调大某通道 D min：该通道片基被认为更亮，反相后画面向该通道本身颜色偏移（例如增大红色会偏红），同时整体画面变暗、黑位更沉。',
    tips: [
      '标准灯箱下，点击“💧 吸取片基”并轻点底片上下未曝光的空白片边（避开纯白齿孔），即可一次精准标定。',
      '非标随手模式下，即使画面里没拍到片边，开启“⚡ 随手自动”也能通过画面 99% 分位估算等效虚拟 D min。',
      '如果开启“斑马纹”发现片基区域已大面积过曝死白（255），说明背光太强，必须先降低相机曝光再采样 D min。',
    ],
    related: ['offset', 'Dmax', 'hwWhiteBalance'],
    formatCurrentValue: ({ params }) =>
      params.filmStock === 'bw'
        ? `单通道 ${(params.Dmin[0] * 100).toFixed(1)}%`
        : `R ${(params.Dmin[0] * 100).toFixed(1)}% · G ${(params.Dmin[1] * 100).toFixed(1)}% · B ${(params.Dmin[2] * 100).toFixed(1)}%`,
  },
  {
    id: 'Dmax',
    category: '胶片属性 · Film Properties',
    title: '最大密度 D max',
    techName: 'D_max (dB)',
    pipelineStage: '第 2 步：对数光密度归一化  D_norm = (wb_high / D_max) × D',
    summary: '定义胶片从最透亮片基到最浓黑高光之间的最大光密度跨度，决定反相后纯白高光的落点与画面动态范围。',
    physics:
      '负片上越黑的地方（透光率 I 越小）对应正片里越亮的高光。D max 用来将负片的对数密度跨度映射到虚拟相纸可打印的 [0, 1] 区间。它由胶片宽容度、显影反差、拍摄场景光比以及翻拍曝光共同决定。',
    darkroom: {
      equivalent: '底片高光区的物理最大密度（厚薄程度）与匹配该密度范围的相纸曝光宽容度 / 高光加光（Burn-in）余量',
      operation:
        '暗房师拿底片迎光检视时，会判断高光银盐沉积有多浓黑（厚底片 vs 薄底片）：遇到高密度厚底片，需降低反差号数或对高光区用挖孔黑卡做“局部加光（Burn-in）”多晒几秒，让光线穿透浓黑乳剂印出云层细节；薄底片则需压缩宽容度、换高号数相纸拉回通透高光。',
    },
    decreaseEffect: '调小 D max：缩小容许的密度跨度，拉高整体画面反差并快速提亮高光；过小会导致天空、云层等亮部死白裁切。',
    increaseEffect: '调大 D max：扩大动态范围上限，救回过曝死白的高光细节，整体反差趋于柔和、亮度略降；过大则画面显得灰暗平淡。',
    tips: [
      '过曝厚重的底片（高光处非常浓黑）需要调大 D max；欠曝清淡的底片（整体偏透亮）需要调小 D max。',
      '点击“自动 D max”会根据取景框内剔除手指黑边后的 1% 最暗负片像素，自动算出不让高光死白的安全上限。',
    ],
    related: ['Dmin', 'offset', 'gamma'],
    formatCurrentValue: ({ params }) => `${params.Dmax.toFixed(2)} dB`,
  },
  {
    id: 'offset',
    category: '胶片属性 · Film Properties',
    title: '扫描曝光偏移 Offset',
    techName: 'offset (dB)',
    pipelineStage: '第 2 步：对数空间平移  D_corr = (wb_high / D_max) × D + wb_high × offset × wb_low',
    summary: '在反相打印前的对数密度空间对三通道整体平移，用于补偿翻拍背光曝光偏差，控制暗部是否被死黑裁切。',
    physics:
      '由于翻拍相机的测光曝光量不可能与每张底片的真实最暗影调严丝合缝，Offset 负责在进入相纸模拟前把负片的暗部底脚重新对齐到零点附近。同时，阴影白平衡 WB Low 直接作为 Offset 的三通道乘数工作。',
    darkroom: {
      equivalent: '放大机的“基础曝光时间（Base Exposure）”与放大镜头光圈档位定标',
      operation:
        '相当于暗房放大最先进行的“阶梯试条（Test Strip）”：用黑卡纸每隔几秒移开一段，选出暗部刚好沉实、既没有曝光过度变成一片死黑，也没有曝光不足导致黑场发灰的基础曝光秒数（或调节放大镜头 f/8 → f/11 光圈档位），先把底片整体密度对齐到相纸的有效感光区间。',
    },
    decreaseEffect: '调小（更偏负值，如 -0.10）：将密度曲线整体下移，解放被压死的暗部阴影细节、提升暗部亮度；过负会让黑色发灰失去纯黑。',
    increaseEffect: '调大（趋近 0 或正值）：收紧并压深阴影黑位，消除暗部灰雾；过大容易导致阴影细节死黑丢失。',
    tips: [
      '和“印相”页的 Black 区别：Offset 作用于对数密度阶段并直接联动 WB Low 影响暗部色偏；Black 则在反相后的线性相纸阶段做纯亮度黑场微调。',
      '当“自动 Offset”算出的数值导致黑位偏灰时，可适当往正方向回推一点点。',
    ],
    related: ['Dmin', 'wbLow', 'black'],
    formatCurrentValue: ({ params }) => `${params.offset.toFixed(3)} dB`,
  },
  {
    id: 'flatField',
    category: '非标环境补偿 · Casual Boost',
    title: '空拍背光平场匀光',
    techName: 'Flat-Field Illumination Calibration',
    pipelineStage: '前置预处理（线性化之后、负片密度反相之前）',
    summary: '先移开底片空拍一张当前背光的亮度与色彩分布图，实时逐像素除法抵消不均匀光源引起的“阴阳脸”发灰与边缘偏色。',
    physics:
      '原版 negadoctor 假设整个底片背后的灯箱亮度 100% 均匀（D min 是全画面单一常数）。但在随手用台灯照白纸、窗户自然光或带暗角的手机/平板屏幕看片时，左右亮度可能差一倍，经对数反相后暗的一侧会严重发白发灰。空拍平场记录 64×48 平滑线性光照图 FlatField(x, y)，在 Shader 中执行 linear / FlatField(x, y) 即可把简陋背光拉平为专业匀光灯箱。',
    darkroom: {
      equivalent: '放大机灯箱居中校准（聚光镜/混光室均匀度调校）与四周边缘加光（Edge Burning）',
      operation:
        '传统放大机如果灯泡偏心、聚光镜不匹配或放大镜头边角失光，投影到相纸边缘的光线会偏暗，导致洗出的正片四周发白发灰。暗房师会先不放底片、对着白纸调整灯泡居中或加装中心渐变中性灰滤镜（Center ND Filter），若仍有边缘亮度落差则在曝光时对四周做均匀“周边加光”。',
    },
    decreaseEffect: '关闭平场：直通原始摄像头画面，适合已经非常均匀的专业 CRI99 灯箱。',
    increaseEffect: '开启平场：实时消除中心亮四周暗、斜射台灯梯度和局部色温不均；即便之后执行镜像或旋转，平场图仍按物理传感器坐标自动对齐。',
    tips: [
      '操作顺序：固定好手机与光源位置 → 移开底片 → 点“☀ 空拍背光匀光” → 放回底片即可生效。',
      '如果移动了手机与台灯的相对角度，重新空拍一次（耗时不到 0.2 秒）即可刷新。',
    ],
    related: ['flare', 'antiMoire', 'Dmin'],
    formatCurrentValue: ({ env, hasFlatField }) =>
      !hasFlatField ? '未采样' : env.useFlatField ? '已启用平场匀光' : '已采样（当前关闭）',
  },
  {
    id: 'antiMoire',
    category: '非标环境补偿 · Casual Boost',
    title: '屏幕背光去摩尔纹',
    techName: 'YCoCg Chroma Anti-Moiré',
    pipelineStage: '前置预处理（线性化之后，9 采样点色度低通滤波）',
    summary: '把底片贴在电脑显示器、iPad 或另一台手机白屏上看片时，消除屏幕 RGB 像素晶格引起的彩色条纹伪影，同时保持胶片颗粒清晰。',
    physics:
      '电子屏幕由离散的红绿蓝子像素排列而成，手机微距镜头拍摄时会与传感器拜耳阵列产生高频彩色干涉（摩尔纹）。本开关在 YCoCg 色彩空间中仅对色度通道（Co、Cg）做柔和低通滤波，而完整保留原始分辨率的亮度通道（Y），因此既能抹平彩色波纹，又不会把银盐/染料颗粒糊掉。',
    darkroom: {
      equivalent: '漫射式放大头内的乳白磨砂匀光板（Opal Glass / Diffuser Mixing Box）',
      operation:
        '在传统放大机中，灯泡与底片夹之间必须放置乳白磨砂玻璃或高漫射混光室并保持一定离焦间距，彻底打散钨丝灯丝或 LED 灯珠排列结构，防止光源本身的物理纹路叠加投影在底片与相纸上。',
    },
    decreaseEffect: '关闭：零空间滤波，保留 100% 原始像素色度锐度（标准匀光灯箱建议关闭）。',
    increaseEffect: '开启：显著抑制 LCD / OLED 屏幕背光造成的红绿/紫黄网格彩纹，代价仅是极细微的超高频色度柔化。',
    tips: [
      '物理配合效果最佳：用平板/电脑屏幕当背光时，用两支笔或纸板把底片垫高 1~2 厘米，让屏幕像素自然离焦，再配合本开关可彻底无纹。',
    ],
    related: ['flatField', 'flare'],
    formatCurrentValue: ({ env }) => (env.antiMoire ? '已开启' : '关闭'),
  },
  {
    id: 'flare',
    category: '非标环境补偿 · Casual Boost',
    title: '去表面环境反光 (Flare)',
    techName: 'u_flare (Additive Glare Subtraction)',
    pipelineStage: '前置预处理  I_clean = max(I_linear - flare, 2^-32)',
    summary: '扣除室内开灯环境下底片光滑表面反射的杂散环境光，立刻消除反相后正片高光灰蒙蒙、不通透的雾翳感。',
    physics:
      '非暗房环境下，房间吊灯或窗户反射在胶片表面，给传感器叠加了一层加性底雾 I_measured = I_transmitted + I_flare。这层杂光在负片最黑的地方（对应正片最亮的高光）占比最大，导致光密度 D 永远达不到真实峰值，正片高光发灰发闷。在对数转换前线性减去这层加性杂光，可还原通透清澈的亮部。',
    darkroom: {
      equivalent: '暗房全暗遮光、片夹四向遮光片（Negative Masking Blades）与镜头防眩光消光',
      operation:
        '在传统暗房放大时，必须关严门窗防漏光、检查安全灯不过亮不过近，并用带遮光挡片的片夹紧贴底片四边遮住空白亮边；同时保证放大镜头干净无油膜、墙面涂黑。因为任何一点杂散光漏到相纸上都会造成“起灰雾（Fogging）”，让原本雪白的高光蒙上一层灰。',
    },
    decreaseEffect: '调小（0%）：不扣除表面反光，暗房遮光良好或专业翻拍罩环境下应保持为 0%。',
    increaseEffect: '调大（1% ~ 10%）：迅速压清开灯看片时的灰雾、恢复高光通透度与色彩饱和度；调得过高会把原本正常的极亮高光误扣成过曝纯白。',
    tips: [
      '建议配合“测试负片 → 恶劣非标光源模拟”体验：将 Flare 推至约 3%~4%，立刻可见原本灰蒙蒙的天空与太阳恢复通透。',
      '实拍时若发现正片高光带着一层暖黄/惨白薄雾，从 0% 缓慢向右推到刚好通透即可停手。',
    ],
    related: ['flatField', 'Dmax', 'black'],
    formatCurrentValue: ({ env }) => `${(env.flare * 100).toFixed(1)}%`,
  },
  {
    id: 'wbLow',
    category: '色彩校正 · Corrections',
    title: '阴影偏色校正 (WB Low)',
    techName: 'wb_low[R, G, B]',
    pipelineStage: '第 2 步：对数空间阴影偏移乘数  wb_high × offset × wb_low',
    summary: '专门消除正片暗部与阴影区域的偏色（如欠曝胶片暗部常见的青绿雾），让纯黑和暗部回归纯净中性灰。',
    physics:
      '彩色负片在暗部（对应胶片乳剂趾部 Toe 区域）三层感光乳剂的曲线往往不完全重合，加上显影灰雾差异，极易导致正片暗部发绿或偏青。WB Low 通过微调三通道各自的 Offset 偏移量，在不破坏高光的前提下精准中和阴影色偏。',
    darkroom: {
      equivalent: '彩色暗房中的“阴影局部补色加光 / 带色极微弱预闪曝（Tinted Flashing）”与胶片趾部交叉偏色修正',
      operation:
        '在传统光学彩色放大中，单一滤色包往往顾此失彼（调准高光后阴影仍偏绿或偏青）。老练的彩色暗房师会在暗部区域单独更换互补色滤镜做短暂“局部色片加光”，或用极微弱的带色光轻闪相纸，在不破坏白墙高光的前提下把发绿/发青的暗部拉回中性黑。',
    },
    decreaseEffect: '调小某通道（当 offset < 0）：减弱该通道的负向偏移，使正片阴影减少该通道倾向（或转向其互补色）。',
    increaseEffect: '调大某通道（当 offset < 0）：增强该通道的负向偏移，微调阴影色相；当 offset = 0 时 WB Low 不产生作用。',
    tips: [
      '最佳实践：先确认 Offset 不为 0，再点“💧 吸取阴影”轻点画面中本应是黑/深灰色的暗部区域（如柏油路、黑衣服阴影）。',
      '遵循 darktable 官方建议顺序：先调好 WB Low（阴影中性），再调 WB High（高光白平衡），最容易解开复杂偏色。',
    ],
    related: ['offset', 'wbHigh', 'Dmin'],
    formatCurrentValue: ({ params }) =>
      `R ${params.wbLow[0].toFixed(2)} · G ${params.wbLow[1].toFixed(2)} · B ${params.wbLow[2].toFixed(2)}`,
  },
  {
    id: 'wbHigh',
    category: '色彩校正 · Corrections',
    title: '高光白平衡 (WB High)',
    techName: 'wb_high[R, G, B]',
    pipelineStage: '第 2 步：对数空间三通道独立斜率增益  (wb_high / D_max) × D',
    summary: '校正拍摄时的现场照明光源色温及非标背光引起的通道反差失配（交叉偏色），让正片高光与白色物体回归中性白。',
    physics:
      '日光卷在室内钨丝灯下拍摄、或使用低显色指数（Low-CRI）台灯/OLED 屏幕做背光时，红绿蓝三通道的有效密度斜率会不一致，表现为“高光偏黄但阴影偏蓝”的交叉偏色（Crossover）。WB High 直接调节各通道在对数空间的独立斜率，本应用已将其范围从原版 [0.25, 2.0] 放宽至 [0.1, 4.0]，能应对极端非标光源。',
    darkroom: {
      equivalent: '彩色放大头的 Y（黄）/ M（品红）/ C（青）二向色校色拨盘（Dichroic Color Head）',
      operation:
        '这是传统彩色暗房最核心的日常操作——通过色环观察卡（Color Viewing Filters）检视试样，遵循经典口诀“加同减反”调整放大头滤色轮：例如样片高光偏黄，就增加放大头的 Y（黄色）滤镜值（负片反相特性下，加黄滤光会减少到达相纸的蓝光、使相纸高光变蓝从而中和偏黄）；若偏绿则减少 M（品红）滤镜值，直到白色与肤色纯正。',
    },
    decreaseEffect: '调小某通道增益：降低该通道高光亮度，使高光与中间调向其互补色偏移（如减小蓝色 → 高光变暖黄）。',
    increaseEffect: '调大某通道增益：拉高该通道高光增益，使高光与中间调偏向该色（如增大蓝色 → 高光变冷蓝，纠正暖光拍摄的发黄）。',
    tips: [
      '点击“💧 吸取高光”后，轻点画面中本应是纯白或浅灰的亮部（如白云、白墙、衬衫），即可一键校正全局白平衡。',
      '在黑白负片模式下，微调 WB High 可创意模拟暖调/冷调暗房相纸着色效果。',
    ],
    related: ['wbLow', 'Dmax', 'Dmin'],
    formatCurrentValue: ({ params }) =>
      `R ${params.wbHigh[0].toFixed(2)} · G ${params.wbHigh[1].toFixed(2)} · B ${params.wbHigh[2].toFixed(2)}`,
  },
  {
    id: 'black',
    category: '印相属性 · Print Properties',
    title: '相纸黑位密度 Black',
    techName: 'black (%)',
    pipelineStage: '第 3 步：虚拟相纸线性印相  P_lin = exposure × (1 - 10^D_corr + black)',
    summary: '在反相后的虚拟相纸空间微调画面最深黑位的落点，用于控制画面沉实度并防止 Gamma 放大前暗部死黑。',
    physics:
      '经过对数反相与指数还原后，原始线性值 `1 - 10^D_corr` 的暗部可能略低于 0（导致直接裁切死黑）或高于 0（导致没有纯黑发灰）。Black 在乘以曝光与施加 Gamma 之前做线性电平微调，配合“自动黑位”可将最暗像素安全映射到 -3.32 EV 附近，保留极暗层次。',
    darkroom: {
      equivalent: '相纸最大黑度（Paper D-max）、显影液配方/充分显影时长、硒调（Selenium Toning）与暗部遮挡（Dodging）',
      operation:
        '在暗房里想让黑位更深沉厚重（相当于调小 Black），需要确保相纸在显影槽内足时显影（如满 2 分钟）、选用深黑型相纸或后期浸入硒调液提升 D-max；反之想救回过暗死黑的阴影细节（相当于调大 Black），则会在曝光时用手/遮挡棒对暗部短暂遮光（Dodge），或使用稀释柔调显影液（如水浴显影）。',
    },
    decreaseEffect: '调小（向负方向推）：下压暗部电平、加深黑位、增强画面厚重感与局部反差；过低会吃掉阴影细节变成死黑。',
    increaseEffect: '调大（向正方向推）：抬升暗部电平、救回压死的暗部层次，呈现更柔和通透的复古低黑位观感；过高则黑色发灰。',
    tips: [
      '先调 Offset（对数阶段）再微调 Black（相纸阶段）：如果整体曝光基本对了只是觉得暗部稍微有点闷或发灰，动 Black 最直接无副作用。',
    ],
    related: ['offset', 'gamma', 'exposure'],
    formatCurrentValue: ({ params }) => `${(params.black * 100).toFixed(1)}%`,
  },
  {
    id: 'gamma',
    category: '印相属性 · Print Properties',
    title: '相纸号数反差 Gamma',
    techName: 'gamma (Paper Grade)',
    pipelineStage: '第 3 步：相纸反差曲线  P_gamma = max(P_lin, 0)^gamma',
    summary: '模拟传统暗房相纸的“反差号数”（如 2 号柔调、4 号标准、5 号硬调），补偿负片天然较低的乳剂反差，决定成片的立体感与对比度。',
    physics:
      '负片为了记录极高宽容度，胶片本身的反差系数（Gamma）往往只有 0.5~0.6，直接线性反相会显得灰蒙蒙毫无生气。暗房印相靠高反差相纸把阶调重新拉开。在 negadoctor 中，高 D max 底片通常需要搭配更高的 Gamma（默认彩色 4.0、黑白 5.0）来恢复真实视觉对比度。',
    darkroom: {
      equivalent: '黑白相纸反差号数（Paper Grade 00 ~ 5 号）与可变反差多号数滤镜（Ilford Multigrade Filters）',
      operation:
        '放大镜头下插入不同号数的多号数滤色片（或转动彩色头品红 M / 黄 Y 反差拨盘）：插入 00~1.5 号偏黄滤镜相当于调低 Gamma，用来压制烈日大光比底片的过硬反差；插入 3.5~5 号偏品红滤镜相当于调高 Gamma，用来拯救阴天平淡灰蒙蒙的底片，让黑白分明有层次。',
    },
    decreaseEffect: '调小 Gamma（如 2.0 ~ 3.5）：降低对比度、提亮中间调与暗部，画面变得柔和、宽容度观感更强（类似低号数柔调相纸）。',
    increaseEffect: '调大 Gamma（如 4.5 ~ 6.5）：大幅增强明暗反差与色彩饱和度，暗部更沉、视觉更硬朗通透（类似高号数硬调相纸）。',
    tips: [
      '切换“随手自动追踪”时，系统会刻意保留你手动设定的 Gamma，不会覆盖你的个人反差审美偏好。',
      '如果你调高 Gamma 后发现整体变暗，可同步把下方的“印相曝光 Exposure”稍微往正 EV 推回一点。',
    ],
    related: ['Dmax', 'exposure', 'softClip'],
    formatCurrentValue: ({ params }) => params.gamma.toFixed(2),
  },
  {
    id: 'softClip',
    category: '印相属性 · Print Properties',
    title: '高光柔焦压缩 Soft Clip',
    techName: 'soft_clip (%)',
    pipelineStage: '第 4 步：OpenEXR 高光肩部滚降压缩（输出编码前最后一步）',
    summary: '设定高光肩部开始平滑压缩的阈值，模拟传统相纸的柔和“高光卷落”，防止推高曝光时亮部生硬死白。',
    physics:
      '当像素经 Gamma 运算超过 soft_clip 阈值后，不再被生硬截断在 1.0，而是按指数渐近曲线 soft_clip + (1 - exp(-(x - soft_clip)/(1 - soft_clip))) × (1 - soft_clip) 平滑逼近 1.0。这让你能够放心推高印相曝光把人物面部与中间调提亮，同时把太阳、逆光边缘与白衬衫纹理温柔地锁在画面内。',
    darkroom: {
      equivalent: '相纸预闪曝（Paper Pre-Flashing）、分号数放大 00 号柔光打底（Split-Grade Soft Base）与哑光相纸特性',
      operation:
        '暗房印相遇到云层或婚纱死白无细节时，暗房师会不放底片、用磨砂板配合极微弱光线对相纸整面“预闪曝”零点几秒（刚好低于起灰雾阈值），帮高光乳剂跨过曝光惯性门槛，使最亮部温柔过渡出细腻层次；此外，选用绒面/哑光纸基（Matte Paper）也会天然比亮面纸呈现更柔和的高光卷落。',
    },
    decreaseEffect: '调小（如 40% ~ 70%）：更早进入柔和高光压缩区，呈现温润的哑光相纸质感，高光极难过曝，但极亮处反差会变柔和。',
    increaseEffect: '调大（如 80% ~ 100%）：推迟高光压缩起点，亮部更明快通透；设为 100% 时几乎关闭软裁剪，高光呈硬截断风格。',
    tips: [
      '拍摄大光比逆光人像或晴天云彩时，先将 Soft Clip 设在 65%~75%，再推高 Exposure 提亮人脸，能获得非常经典的胶片柔美高光过渡。',
    ],
    related: ['exposure', 'gamma', 'Dmax'],
    formatCurrentValue: ({ params }) => `${(params.softClip * 100).toFixed(1)}%`,
  },
  {
    id: 'exposure',
    category: '印相属性 · Print Properties',
    title: '印相曝光量 Exposure',
    techName: 'exposure (EV, 2^EV)',
    pipelineStage: '第 3 步：放大机线性曝光乘数（施加于 Gamma 与 Soft Clip 之前）',
    summary: '模拟暗房放大机的最终曝光时长，以摄影熟悉的 EV 档位（-1.0 ~ +1.0 EV）整体调亮或压暗成片。',
    physics:
      '在所有片基去除、光密度拉伸与色彩校正完成后，Exposure 在进入相纸 Gamma 之前对整体线性画面做乘法缩放（+1 EV = 亮度翻倍，-1 EV = 亮度减半）。点击“自动曝光”会按本应用修正后的精确公式，自动把最亮高光安全映射到约 96% 处避免溢出。',
    darkroom: {
      equivalent: '放大机定时器的最终曝光秒数（F-Stop Printing 档位曝光法）',
      operation:
        '按暗房经典的 F-Stop 档位法以 1/6 或 1/3 档微调放大机定时器秒数。⚠️ 注意光学方向恰好相反：因为传统负片晒相纸受光越多银盐越黑，所以暗房里“缩短曝光时间 / 缩小光圈”（如 16s → 11s，少受半档光）才会让照片变亮（对应这里的 +EV）；“延长曝光时间”（如 16s → 22s，多受半档光）则会让照片变暗（对应这里的 -EV）！',
    },
    decreaseEffect: '调小（负 EV）：压暗整体画面、收回偏亮的高光与天空云层细节（对应传统暗房延长曝光时间）。',
    increaseEffect: '调大（正 EV）：提亮整体画面与中间调主体（如人物肤色），配合 Soft Clip 可避免高光死白（对应传统暗房缩短曝光时间）。',
    tips: [
      '这是调色的最后一步：先定好胶片 D min / D max / 白平衡，再微调 Gamma 与 Exposure 定最终观感。',
    ],
    related: ['softClip', 'gamma', 'black'],
    formatCurrentValue: ({ params }) => {
      const ev = Math.log2(Math.max(params.exposure, 0.01));
      return `${ev >= 0 ? '+' : ''}${ev.toFixed(2)} EV`;
    },
  },
  {
    id: 'captureMode',
    category: '快门抓拍与导出 · Export',
    title: '抓拍模式与裁剪导出',
    techName: 'RGBA16F Multi-Frame Stack / ImageCapture.takePhoto()',
    pipelineStage: '离屏 GPU 高精度导出管线（自动关闭斑马纹与峰值对焦）',
    summary: '选择快门按下时的画质增强方式：多帧浮点堆栈降噪（所见即所得高纯净度）、单帧快拍或传感器全像素静态拍照。',
    physics:
      '手机视频流通常为 8-bit，经 C-41 橙色色罩衰减与 Gamma=4 放大后，蓝通道暗部易出现噪点与色阶断层。“8 帧浮点堆栈”会在 GPU RGBA16F 浮点缓冲中连续采样 8 帧线性画面求平均，将随机噪点降低约 2.8 倍并等效提升近 1.5 bit 动态范围；“全像素拍照”则在支持的 Android Chrome 上调用 Camera2 输出 12MP+ 静态原图再经同一套 WebGL2 反相导出。',
    darkroom: {
      equivalent: '接触印相小样（Contact Sheet）选片 vs 四刀片相纸压尺框（4-Blade Easel）+ 最佳光圈稳态精放',
      operation:
        '暗房精放时会把相纸装入四刀片压尺框精确裁切画幅、挡掉齿孔毛边，收小放大镜头至最佳分辨力光圈（如 f/8~f/11），等机柱完全静止无抖动后按下定时器完成高质量定稿曝光（“单帧快拍”类似快速打接触小样，“8 帧堆栈 + 画幅裁剪”类似稳态精放定稿）。',
    },
    decreaseEffect: '单帧快拍：瞬间完成、适合手持移动时抓拍；画质受单帧 8-bit 视频噪点限制。',
    increaseEffect: '8 帧浮点堆栈：色彩与实时预览 100% 一致、暗部极其干净（拍摄时保持稳持约 0.3 秒）；全像素拍照：像素最高，但部分手机静态拍照 ISP 色调可能与预览略有差异。',
    tips: [
      '日常使用强烈推荐默认“8 帧浮点堆栈降噪”+ 开启“按画幅框裁剪导出”，导出的正片自动切掉齿孔黑边与辅助叠加层。',
    ],
    related: ['hwExposure', 'Dmin'],
    formatCurrentValue: ({ captureMode }) =>
      captureMode === 'stack8'
        ? '8 帧浮点堆栈降噪'
        : captureMode === 'takePhoto'
          ? '传感器全像素拍照'
          : '单帧快拍',
  },
  {
    id: 'hwWhiteBalance',
    category: '硬件相机控制 · Android Chrome / UVC',
    title: '硬件白平衡锁定与手动色温',
    techName: 'whiteBalanceMode & colorTemperature (K)',
    pipelineStage: '摄像头传感器 ISP 前端（早于视频流进入 WebGL）',
    summary: '关闭手机/外接摄像头的自动白平衡（AWB）并将色温锁定在背光灯箱数值，彻底根治移动底片时的色彩“呼吸漂移”。',
    physics:
      '彩色负片大面积橙色片基会让手机的自动白平衡误判为“场景太暖”，于是疯狂把画面往青蓝色拉；一旦移到底片边缘露出白色背光，AWB 又会瞬间跳回，导致刚刚吸取好的 D min 完全失效。通过 Android Camera2 锁定硬件色温（例如 5000K~5600K 匹配标准 LED 灯板），可让整个胶卷的色彩基准纹丝不动。',
    darkroom: {
      equivalent: '彩色放大机的恒压稳压电源（Voltage Stabilizer）与恒色温石英卤素灯泡',
      operation:
        '彩色光学放大对光源色温极度敏感——市电电压只要波动几伏，钨丝灯泡色温就会漂移数百 K，导致同一套滤色包打出的前后两张照片严重偏色。专业彩色暗房必须给放大机配稳压器并充分预热灯泡，与这里锁定相机硬件色温的作用完全一致。',
    },
    decreaseEffect: '调低色温 K（如 3000K ~ 4000K）：摄像头端输出偏冷偏蓝，适合匹配偏暖的钨丝灯/暖黄台灯背光。',
    increaseEffect: '调高色温 K（如 5500K ~ 6500K）：摄像头端输出偏暖，适合匹配偏冷的白光 LED 灯箱或电脑白屏。',
    tips: [
      '标准翻拍黄金步骤：先对准裸背光灯箱 → 点击“锁定硬件白平衡” → 再放上底片采样 D min，之后整卷 36 张无需反复重新校色。',
      'iOS Safari 暂不暴露该硬件能力，会自动隐藏本控件并由“随手自动追踪”与“触控吸管”软件兜底。',
    ],
    related: ['Dmin', 'wbHigh', 'hwExposure'],
    formatCurrentValue: ({ hwSummary }) => hwSummary?.hwWhiteBalance ?? '请先开启相机探测',
  },
  {
    id: 'hwExposure',
    category: '硬件相机控制 · Android Chrome / UVC',
    title: '硬件曝光锁定、曝光补偿 (EV) 与 ISO',
    techName: 'exposureMode / exposureCompensation / iso',
    pipelineStage: '摄像头传感器感光阶段（直接决定物理进光量与信噪比）',
    summary: '直接控制相机的物理曝光与感光度，实现胶片翻拍最关键的“向右曝光 (ETTR)”，从源头压低彩色负片蓝通道暗部噪点。',
    physics:
      '彩色负片的橙色色罩会吸收约 75% 的蓝光。如果听任自动曝光压暗画面，蓝色通道的有效信号可能只剩下 8-bit 中的几十级色阶，反相放大后暗部满屏彩噪。通过调高硬件曝光补偿让未曝光的透明片基尽量贴近高光上限但不溢出，能让传感器多接住数倍光子；随后锁定硬件曝光还能防止底片明暗变化引起画面忽明忽暗。',
    darkroom: {
      equivalent: '放大机光源亮度定档（稳态大功率光源）与镜头光圈锁死（防止每次换片亮度基准跑偏）',
      operation:
        '传统暗房批量放大同一卷底片时，一旦把放大镜头光圈与灯箱亮度（如高/低功率档或内置 ND 档）锁定，就不会在换下一格底片时随意变动光源基准，保证整卷每一格曝光差异都能真实反映当时拍摄的明暗关系，同时充沛的光通量避免相纸陷入互易律失效。',
    },
    decreaseEffect: '降低曝光补偿 / ISO：防止背光过强把透明片基或暗部烧成 255 死白；降低 ISO 可直接减少传感器热噪点。',
    increaseEffect: '提高曝光补偿：榨干传感器动态范围、显著提升正片亮部与蓝通道纯净度；注意观察顶部“斑马纹”，切勿让片基触发过曝条纹。',
    tips: [
      '实操口诀：打开顶部“斑马”开关 → 缓慢往右推“硬件曝光补偿” → 看到底片片基刚出现一丁点斑马纹时往回退 0.2~0.3 EV → 点击“锁定硬件曝光”。',
    ],
    related: ['Dmin', 'captureMode', 'hwWhiteBalance'],
    formatCurrentValue: ({ hwSummary }) => hwSummary?.hwExposure ?? '请先开启相机探测',
  },
  {
    id: 'hwFocus',
    category: '硬件相机控制 · Android Chrome / UVC',
    title: '硬件手动对焦距离',
    techName: 'focusMode: manual & focusDistance',
    pipelineStage: '摄像头物理对焦马达（镜头光学合焦）',
    summary: '关闭自动对焦（AF）并手动锁定微距物距，彻底解决对着发光灯箱看胶片时自动对焦反复拉风箱、失焦糊片的问题。',
    physics:
      '放在背光板上的胶片极其平滑透明，手机默认的反差/相位自动对焦常常在胶片颗粒、背光灯珠和划痕之间来回游移。切换到手动对焦后，配合顶部“峰值”开关（实时用青绿色高亮标记锐利边缘），可轻松将焦点死死钉在胶片乳剂颗粒平面上。',
    darkroom: {
      equivalent: '放大机调焦旋钮 + 暗房颗粒对焦镜（Peak Grain Focuser）',
      operation:
        '传统暗房对焦绝不凭肉眼看轮廓，而是将放大镜头开到最大光圈，在相纸压尺框平面放上“Peak 颗粒对焦镜”，眼睛贴近目镜直接观察底片银盐颗粒，缓慢微调皮腔对焦旋钮直到颗粒锐利如针尖并锁紧，再收小两档光圈曝光——这与本应用“手动对焦滑块 + 顶部峰值对焦”的逻辑如出一辙。',
    },
    decreaseEffect: '向近端滑动：焦点向镜头微距方向拉近（适合近距离充满画幅翻拍 35mm 单格底片）。',
    increaseEffect: '向远端滑动：焦点向远处移动（适合稍远距离拍摄 120 中画幅或整条胶片小样）。',
    tips: [
      '强烈建议打开顶部“峰值”开关配合拖动：当文字、画面轮廓及胶片颗粒泛起最密集的青绿色描边时即为最佳合焦面。',
    ],
    related: ['hwZoom', 'captureMode'],
    formatCurrentValue: ({ hwSummary }) => hwSummary?.hwFocus ?? '请先开启相机探测',
  },
  {
    id: 'hwZoom',
    category: '硬件相机控制 · Android Chrome / UVC',
    title: '镜头变焦 Zoom',
    techName: 'zoom (Optical / Digital)',
    pipelineStage: '摄像头光学多摄切换与视角裁切',
    summary: '拉近取景视野让单格底片（如 35mm）完整填满取景框，同时避开广角主摄贴太近时的畸变、暗角与手机机身遮光阴影。',
    physics:
      '现代 Android 手机的 Camera2 底层会在合适倍率（如 2× / 3×）自动切换长焦或微距物理镜头，或者以更高光学利用率居中裁切。相比把手机贴到离底片 3 厘米（会挡住室内光、产生严重枕形/桶形畸变且无法对焦），稍微拉远距离并推到 2×~3× 变焦，画面边缘解析力和几何平直度都会大幅提升。',
    darkroom: {
      equivalent: '升降放大机机头高度（改变放大倍率）与更换匹配画幅焦距的放大镜头（50mm / 80mm / 105mm）',
      operation:
        '在暗房里调整放大机立柱高度控制投影尺寸，使底片单格刚好填满相纸压尺框构图；同时根据画幅更换合适焦距的放大镜头（如 135 用 50mm、120 用 80mm），充分利用镜头中心最佳像场，避免像场不足造成四角发虚失光。',
    },
    decreaseEffect: '缩小倍率（如 1.0×）：视野更广，适合一眼浏览多张 35mm 连续底片或拍摄 120 中画幅。',
    increaseEffect: '增大倍率（如 2.0× ~ 3.0×）：单格底片充满 3:2 画幅框，减少周围齿孔裸背光漏入、显著提升自动测光与翻拍精度。',
    tips: [
      '翻拍 35mm 底片时，把倍率调到刚好让单格图像贴合白色 3:2 画幅遮罩框内，可获得最佳的自动追踪与导出分辨率。',
    ],
    related: ['hwFocus', 'flatField'],
    formatCurrentValue: ({ hwSummary }) => hwSummary?.hwZoom ?? '请先开启相机探测',
  },
];

export const PARAM_HELP_MAP: Record<ParamHelpId, ParamHelpEntry> = Object.fromEntries(
  PARAM_HELP_LIST.map((entry) => [entry.id, entry])
) as Record<ParamHelpId, ParamHelpEntry>;
