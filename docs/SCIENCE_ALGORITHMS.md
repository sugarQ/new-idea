# ForgeStride（铁步）— 运动科学算法数学规范（V1.0）

> **对应代码包**：`packages/science-engine`（纯 TypeScript，零端侧/DOM/IO 依赖，前后端共享，100% Vitest 单元测试覆盖）  
> **设计原则**：**结论一眼懂 + 科学可溯源**——所有函数均为确定性纯函数，支持返回 `{ value, breakdown, formulaId, confidence }` 结构，直接支撑客户端「算法依据」抽屉展示。

---

## 1. 标准解剖学肌群定义表（18 块）

客户端矢量 SVG 热力图、动作库权重、恢复衰减模型、周有效组数（MEV/MAV/MRV）统一引用以下 **18 个唯一 `muscleId` 枚举**：

| # | `muscleId` | 中文名 | 英文名 | 人体视图 | 肌群分类 | 基准恢复时长 $T_{\text{rec}}$ (h) | 衰减常数 $\tau = T_{\text{rec}} / \ln(10)$ (h) | 饱和系数 $k_m$ | 周容量参考 (MEV / MAV / MRV) |
| :--- | :--- | :--- | :--- | :--- | :--- | :---: | :---: | :---: | :---: |
| 1 | `chest` | 胸大肌 | Pectorals | `front` | 大肌群 | 72 | 31.2692 | 0.20 | 8 / 12–20 / 22+ |
| 2 | `lats` | 背阔肌 | Latissimus Dorsi | `back` | 大肌群 | 72 | 31.2692 | 0.20 | 8 / 12–20 / 22+ |
| 3 | `mid_back` | 中上背/菱形肌 | Mid & Upper Back | `back` | 大肌群 | 72 | 31.2692 | 0.20 | 8 / 12–18 / 22+ |
| 4 | `quads` | 股四头肌 | Quadriceps | `front` | 大肌群 | 72 | 31.2692 | 0.20 | 8 / 12–18 / 20+ |
| 5 | `hamstrings` | 腘绳肌 | Hamstrings | `back` | 大肌群 | 72 | 31.2692 | 0.20 | 6 / 10–16 / 20+ |
| 6 | `glutes` | 臀大肌/臀中肌 | Glutes | `back` | 大肌群 | 72 | 31.2692 | 0.20 | 6 / 12–16 / 20+ |
| 7 | `front_delts` | 三角肌前束 | Anterior Delts | `front` | 中肌群 | 48 | 20.8461 | 0.22 | 4 / 6–12 / 16+ |
| 8 | `side_delts` | 三角肌中束 | Lateral Delts | `both` | 中肌群 | 48 | 20.8461 | 0.22 | 8 / 14–22 / 26+ |
| 9 | `rear_delts` | 三角肌后束 | Posterior Delts | `back` | 中肌群 | 48 | 20.8461 | 0.22 | 6 / 12–18 / 22+ |
| 10 | `traps` | 斜方肌 | Trapezius | `back` | 中肌群 | 48 | 20.8461 | 0.22 | 4 / 8–14 / 18+ |
| 11 | `abs` | 腹直肌 | Rectus Abdominis | `front` | 中肌群 | 48 | 20.8461 | 0.22 | 6 / 10–16 / 20+ |
| 12 | `obliques` | 腹斜肌 | Obliques | `front` | 中肌群 | 48 | 20.8461 | 0.22 | 4 / 8–14 / 18+ |
| 13 | `adductors` | 大腿内收肌 | Adductors | `front` | 中肌群 | 48 | 20.8461 | 0.22 | 4 / 6–12 / 16+ |
| 14 | `biceps` | 肱二头肌 | Biceps | `front` | 小肌群 | 36 | 15.6346 | 0.25 | 6 / 12–18 / 22+ |
| 15 | `triceps` | 肱三头肌 | Triceps | `back` | 小肌群 | 36 | 15.6346 | 0.25 | 6 / 10–16 / 20+ |
| 16 | `forearms` | 前臂肌群 | Forearms | `both` | 小肌群 | 36 | 15.6346 | 0.25 | 4 / 8–14 / 18+ |
| 17 | `calves` | 小腿三头肌 | Calves | `back` | 小肌群 | 36 | 15.6346 | 0.25 | 6 / 12–16 / 20+ |
| 18 | `tibialis` | 胫骨前肌 | Tibialis Anterior | `front` | 小肌群 | 36 | 15.6346 | 0.25 | 2 / 4–8 / 12+ |

> [!NOTE]
> 取 $\tau_m = T_{\text{rec}, m} / \ln(10)$（其中 $\ln(10) \approx 2.302585$）的物理含义是：经过恰好 $T_{\text{rec}, m}$ 小时后，单次训练带来的残余疲劳恰好衰减至初始值的 $e^{-\ln(10)} = 10\%$，即肌群恢复度达到 **90%**。

---

## 2. 动作库 Schema 与权重规范

### 2.1 TypeScript Schema

```ts
export type MuscleId =
  | 'chest' | 'lats' | 'mid_back' | 'quads' | 'hamstrings' | 'glutes'
  | 'front_delts' | 'side_delts' | 'rear_delts' | 'traps' | 'abs' | 'obliques' | 'adductors'
  | 'biceps' | 'triceps' | 'forearms' | 'calves' | 'tibialis';

export type WeightMode =
  | 'total'             // 双侧器械/杠铃输入的总重量（含杆）
  | 'per_hand'          // 哑铃/壶铃单手重量（计算总有效负荷时 ×2）
  | 'bodyweight'        // 纯自重（有效重量 = 体重 × bodyweightFactor）
  | 'bodyweight_added'  // 自重 + 负重（如负重引体/负重臂屈伸）
  | 'assisted';         // 辅助器械减重（如辅助引体：体重 × factor - 辅助配重）

export type RadarAxis =
  | 'upper_push'
  | 'upper_pull'
  | 'lower_strength'
  | 'core_functional'
  | 'aerobic_speed'
  | 'aerobic_endurance';

export interface ExerciseDefinition {
  id: string;                      // 如 'barbell_back_squat'
  nameZh: string;
  nameEn: string;
  aliases: string[];               // 常用别称及拼音缩写，用于搜索
  category: 'push' | 'pull' | 'lower' | 'core' | 'functional';
  equipment: 'barbell' | 'dumbbell' | 'cable' | 'machine' | 'kettlebell' | 'bodyweight' | 'smith' | 'erg';
  mechanics: 'compound' | 'isolation';
  isUnilateral: boolean;           // 是否单侧交替执行
  weightMode: WeightMode;
  bodyweightFactor: number;        // 仅 bodyweight / bodyweight_added / assisted 生效（0–1.0）
  primaryMuscles: Array<{ muscleId: MuscleId; weight: 1.0 }>;
  secondaryMuscles: Array<{ muscleId: MuscleId; weight: number }>; // 约束：0.30 <= weight <= 0.50
  defaultRestSec: number;
  radarAxis: RadarAxis | null;     // 若作为六边形维度标准锚点则绑定，否则为 null
  radarBenchmarkRatio?: number;    // 若非基准动作，可配置折算到标准动作的等效系数
}
```

### 2.2 25 个代表性标准动作权重参考表（150 动作库标注基线）

| # | `id` | 中文 / 英文 | 类别 / 器械 | `weightMode` (`bwFactor`) | 主肌群 (`1.0`) | 协同肌群 (`0.3–0.5`) | 雷达轴 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `barbell_bench_press` | 杠铃平板卧推 / Barbell Bench Press | push / barbell | `total` (0) | `chest` | `front_delts:0.5, triceps:0.4` | `upper_push` |
| 2 | `incline_db_press` | 上斜哑铃卧推 / Incline DB Press | push / dumbbell | `per_hand` (0) | `chest` | `front_delts:0.5, triceps:0.4` | `upper_push` |
| 3 | `overhead_press` | 杠铃站姿推举 / Overhead Press | push / barbell | `total` (0) | `front_delts` | `triceps:0.5, side_delts:0.4, abs:0.3` | `upper_push` |
| 4 | `weighted_dip` | 双杠臂屈伸 / Chest Dip | push / bodyweight | `bodyweight_added` (0.95) | `chest, triceps` | `front_delts:0.5` | `upper_push` |
| 5 | `push_up` | 俯卧撑 / Push-up | push / bodyweight | `bodyweight` (0.65) | `chest` | `front_delts:0.4, triceps:0.4, abs:0.3` | `null` |
| 6 | `cable_lateral_raise` | 绳索侧平举 / Cable Lateral Raise | push / cable | `per_hand` (0) | `side_delts` | `traps:0.3` | `null` |
| 7 | `triceps_pushdown` | 绳索下压 / Triceps Pushdown | push / cable | `total` (0) | `triceps` | `forearms:0.3` | `null` |
| 8 | `pull_up` | 引体向上 / Pull-up | pull / bodyweight | `bodyweight_added` (1.0) | `lats` | `mid_back:0.5, biceps:0.5, forearms:0.3` | `upper_pull` |
| 9 | `assisted_pull_up` | 辅助引体向上 / Assisted Pull-up | pull / machine | `assisted` (1.0) | `lats` | `mid_back:0.5, biceps:0.5, forearms:0.3` | `upper_pull` |
| 10 | `barbell_row` | 俯身杠铃划船 / Barbell Bent-Over Row | pull / barbell | `total` (0) | `mid_back` | `lats:0.5, rear_delts:0.4, biceps:0.4, forearms:0.3` | `upper_pull` |
| 11 | `lat_pulldown` | 高位下拉 / Lat Pulldown | pull / cable | `total` (0) | `lats` | `mid_back:0.5, biceps:0.4, forearms:0.3` | `null` |
| 12 | `face_pull` | 绳索面拉 / Face Pull | pull / cable | `total` (0) | `rear_delts` | `mid_back:0.5, traps:0.4` | `null` |
| 13 | `db_curl` | 哑铃弯举 / Dumbbell Biceps Curl | pull / dumbbell | `per_hand` (0) | `biceps` | `forearms:0.3` | `null` |
| 14 | `barbell_back_squat` | 杠铃深蹲 / Barbell Back Squat | lower / barbell | `total` (0) | `quads` | `glutes:0.5, adductors:0.4, hamstrings:0.3, abs:0.3` | `lower_strength` |
| 15 | `barbell_deadlift` | 传统杠铃硬拉 / Conventional Deadlift | lower / barbell | `total` (0) | `hamstrings, glutes` | `mid_back:0.5, quads:0.4, traps:0.4, forearms:0.4` | `lower_strength` |
| 16 | `barbell_rdl` | 罗马尼亚硬拉 / Romanian Deadlift | lower / barbell | `total` (0) | `hamstrings, glutes` | `mid_back:0.3, forearms:0.4, traps:0.3` | `lower_strength` |
| 17 | `leg_press` | 倒蹬机腿举 / Leg Press | lower / machine | `total` (0) | `quads` | `glutes:0.5, adductors:0.3` | `null` |
| 18 | `bulgarian_split_squat` | 保加利亚分腿蹲 / Bulgarian Split Squat | lower / dumbbell | `per_hand` (0) | `quads` | `glutes:0.5, hamstrings:0.4, adductors:0.3` | `null` |
| 19 | `standing_calf_raise` | 站姿提踵 / Standing Calf Raise | lower / machine | `total` (0) | `calves` | `tibialis:0.3` | `null` |
| 20 | `tibialis_raise` | 胫骨前肌抬举 / Tibialis Raise | lower / bodyweight | `bodyweight_added` (0.20) | `tibialis` | `calves:0.3` | `null` |
| 21 | `hanging_leg_raise` | 悬垂举腿 / Hanging Leg Raise | core / bodyweight | `bodyweight` (0.35) | `abs` | `obliques:0.4, forearms:0.3` | `core_functional` |
| 22 | `farmers_carry` | 农夫行走 / Farmer's Carry | functional / dumbbell | `per_hand` (0) | `forearms, traps` | `abs:0.5, obliques:0.5, glutes:0.4, calves:0.3` | `core_functional` |
| 23 | `sled_push` | 雪橇推（HYROX）/ Sled Push | functional / machine | `total` (0) | `quads` | `glutes:0.5, calves:0.5, abs:0.4, front_delts:0.3` | `core_functional` |
| 24 | `sled_pull` | 雪橇拉（HYROX）/ Sled Pull | functional / machine | `total` (0) | `mid_back, hamstrings` | `lats:0.5, glutes:0.5, biceps:0.4, forearms:0.5` | `core_functional` |
| 25 | `wall_ball` | 药球砸墙（HYROX）/ Wall Ball | functional / kettlebell | `total` (0) | `quads` | `glutes:0.5, front_delts:0.5, abs:0.4, triceps:0.3` | `core_functional` |

> **扩充至 ~150 动作的校验规则**：① 每个动作至少 1 个主肌群（权重固定 `1.0`），协同肌群权重严格限制在 `[0.30, 0.50]`；② `per_hand` 仅用于双手各自持械的哑铃/壶铃动作，绝不得重复乘 2；③ 同一肌群不得同时出现在 `primaryMuscles` 与 `secondaryMuscles`。

---

## 3. 力量基础指标、e1RM 与 PR 判定规范

### 3.1 有效重量 $W_{\text{eff}}$（单位：kg）

设用户当前体重为 $BW$（kg），记录面板输入重量为 $w_{\text{input}}$（kg）：

$$
W_{\text{eff}} = \begin{cases}
w_{\text{input}} & \text{if } \text{weightMode} = \text{total} \\
2 \times w_{\text{input}} & \text{if } \text{weightMode} = \text{per\_hand} \\
BW \times f_{\text{bw}} & \text{if } \text{weightMode} = \text{bodyweight} \\
BW \times f_{\text{bw}} + w_{\text{input}} & \text{if } \text{weightMode} = \text{bodyweight\_added} \\
\max(0,\; BW \times f_{\text{bw}} - w_{\text{input}}) & \text{if } \text{weightMode} = \text{assisted}
\end{cases}
$$

- **单组训练容量（Volume）**：
  - 双侧动作：$V_{\text{set}} = W_{\text{eff}} \times \text{reps}$
  - 单侧交替动作（`isUnilateral = true`）：若用户输入单侧次数，则系统界面显式标注「单侧次数」，容量计算为 $V_{\text{set}} = W_{\text{eff}} \times \text{reps}$（因为 `per_hand` 已 `×2` 计入左右两侧合计负荷）。若 `total` 器械单侧轮流做，按实际双侧完成总次数计算。

### 3.2 估算 1RM（Epley 双轨定义）

为避免用户随意填低 RPE 刷出虚假 PR，**官方 PR 与雷达图力量维度严格采用无 RPE 的纯客观 Epley 公式**；而带 RPE 修正的 `e1RM_rpe` 仅用于内部相对强度与负荷评估。

- **适用条件**：仅针对 `setType === 'working'` 且 $1 \le \text{reps} \le 15$（超过 15 次属于耐力区间，误差剧增，不参与 1RM 估算与 PR 更新）。
- **官方 `e1RM`**：
  $$
  \text{e1RM} = \begin{cases}
  W_{\text{eff}} & \text{if } \text{reps} = 1 \\
  W_{\text{eff}} \times \left(1 + \frac{\text{reps}}{30}\right) & \text{if } 2 \le \text{reps} \le 15
  \end{cases}
  $$
- **负荷辅助 `e1RM_rpe`**（当用户填写 RPE 且 $6 \le \text{RPE} \le 10$）：
  $$
  \text{e1RM}_{\text{rpe}} = W_{\text{eff}} \times \left(1 + \frac{\min\left(15,\; \text{reps} + (10 - \text{RPE})\right)}{30}\right)
  $$

### 3.3 有效组刺激倍率 $M_{\text{rpe}}$

未填写 RPE 时，默认取 $\text{RPE} = 8.0$（对应 $M_{\text{rpe}} = 1.00$）。组间采用分段线性插值：

| `setType` / RPE | ≤ 5.0 | 6.0 | 7.0 | 8.0（默认） | 9.0 | 10.0 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `warmup` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` | `0.00` |
| `working` / `dropset` / `failure` | `0.45` | `0.65` | `0.85` | `1.00` | `1.12` | `1.20` |

> 示例：$\text{RPE} = 7.5 \Rightarrow M_{\text{rpe}} = 0.925$；$\text{RPE} = 8.5 \Rightarrow M_{\text{rpe}} = 1.060$。  
> `dropset` 与 `failure` 若未填 RPE，默认按 `9.5`（$M_{\text{rpe}} = 1.16$）与 `10.0`（$M_{\text{rpe}} = 1.20$）处理。

### 3.4 四类 PR 自动判定规则
1. **`e1rm` PR**：`working` 组（$1 \le \text{reps} \le 15$）算得的 `e1RM` 大于该动作历史最大值（精确到 `0.1 kg` 容差防浮点抖动）。
2. **`max_weight` PR**：`working` 组单次举起的 $W_{\text{eff}}$ 大于历史最大值。
3. **`session_volume` PR**：单次训练中同一动作所有非热身组容量之和 $\sum V_{\text{set}}$ 大于历史最大值。
4. **`cardio_ef` / `cardio_milestone` PR**：
   - 有氧里程碑（5km / 10km / 21.0975km）：在 GPS/分段数据覆盖距离达标时，取最短连续用时（允许 `±0.5%` 距离误差如 `4.98km` 计入 `5km`）。
   - 有氧效率 **EF（Efficiency Factor）**：$\text{EF} = \frac{\text{速度 (m/min)}}{\text{平均心率 (bpm)}}$，仅对时长 `≥ 20 min` 且处于稳态 Z2/Z3（平均 HRR 在 `0.55–0.78`）的有氧记录判定阶段新高。

---

## 4. 肌群负荷与恢复热力图模型（力量 + 有氧融合）

### 4.1 力量训练初始肌群疲劳 $F_{\text{str}}(m)$

对于单次力量训练课，肌群 $m$ 累积的加权有效组数 $S_{\text{eff}}(m)$ 为：

$$
S_{\text{eff}}(m) = \sum_{s \in \text{sets}} M_{\text{rpe}}(s) \cdot w_{\text{ex}(s), m}
$$

采用带生理饱和特性的指数逼近曲线（防止单次刷 25 组时数值线性炸裂），结合肌群饱和系数 $k_m$（大肌群 `0.20`、中肌群 `0.22`、小肌群 `0.25`）：

$$
F_{\text{str}}(m) = \min\Big(100,\; 100 \cdot \left(1 - e^{-k_m \cdot S_{\text{eff}}(m)}\right)\Big)
$$

### 4.2 有氧运动初始肌群冲击疲劳 $F_{\text{cardio}}(m)$

首先定义强度系数 $\gamma_{\text{int}}$（依据平均心率储备百分比 $\text{HRR} = \frac{HR_{\text{avg}} - HR_{\text{rest}}}{HR_{\text{max}} - HR_{\text{rest}}}$ 或 RPE）：

| 强度区间 | Z1–Z2 轻松/恢复 | Z3 有氧稳态 | Z4 节奏/阈值 | Z5 间歇/冲刺 | 无心率默认（按 RPE） |
| :--- | :---: | :---: | :---: | :---: | :---: |
| $\text{HRR}$ 范围 | `< 0.70` | `0.70 – 0.76` | `0.77 – 0.88` | `≥ 0.89` | `clamp(0.6 + 0.08×RPE, 0.75, 1.45)` |
| $\gamma_{\text{int}}$ | `0.85` | `1.05` | `1.25` | `1.45` | 同上 |

按运动类型计算总基础冲击分 $B_{\text{cardio}}$ 并分配到对应肌群：

1. **跑步 / 越野跑 / 爬坡跑（`run` / `trail_run`）**：
   $$
   B_{\text{run}} = D_{\text{km}} \times 14.0 \times \gamma_{\text{int}} \times \left(1 + \frac{\text{elev}_{\text{m}}}{1000} \times 0.6\right)
   $$
   分配权重：`calves: 0.30`、`quads: 0.25`、`hamstrings: 0.20`、`glutes: 0.15`、`tibialis: 0.10`。
   单肌群冲击：$F_{\text{cardio}}(m) = \min(100,\; B_{\text{run}} \times \text{share}_m)$。

2. **骑行（`cycle`）**：低离心冲击倍率 `0.45`，以时长与强度估算：
   $$
   B_{\text{cycle}} = \left(\frac{t_{\text{min}}}{60}\right) \times 100 \times 0.45 \times \gamma_{\text{int}} \times \left(1 + \frac{\text{elev}_{\text{m}}}{1000} \times 0.4\right)
   $$
   分配权重：`quads: 0.50`、`glutes: 0.25`、`hamstrings: 0.15`、`calves: 0.10`。

3. **划船机（`row`）**：全身后链 + 下肢驱动：
   $$
   B_{\text{row}} = \left(\frac{t_{\text{min}}}{60}\right) \times 120 \times \gamma_{\text{int}}
   $$
   分配权重：`quads: 0.25`、`hamstrings: 0.20`、`glutes: 0.15`、`lats: 0.20`、`mid_back: 0.10`、`forearms: 0.10`。

4. **徒步/爬坡机（`hike` / `incline_walk`）**：同跑步公式但冲击系数由 `14.0` 降为 `7.5`（低腾空冲击），爬升权重提至 `1.0`。

### 4.3 时间指数衰减与恢复百分比

在当前时刻 $t$，汇总过去 14 天内所有影响肌群 $m$ 的训练事件 $i$（经过小时数 $\Delta t_i = t - t_{\text{end}, i} \ge 0$）：

$$
R_m(t) = \sum_i F_{m, i} \cdot e^{-\Delta t_i / \tau_m}
$$

$$
\text{recoveryPct}_m(t) = \text{clamp}\Big(100 - \min\big(100,\; R_m(t)\big),\; 0,\; 100\Big)
$$

预计恢复至 `90%`（即残余疲劳降至 `10`）所需剩余小时数：若 $R_m(t) > 10$，则 $t_{\text{rem}, m} = \tau_m \cdot \ln\left(\frac{R_m(t)}{10}\right)$；否则为 `0`。

### 4.4 热力图色阶与建议文案映射

| 恢复百分比 $\text{recoveryPct}_m$ | 状态档位 | 色值（暗黑风） | 建议文案 |
| :---: | :--- | :---: | :--- |
| `90% – 100%` | 已完全恢复（Ready） | `#38BDF8`（冰蓝） | 肌群充沛，可安排高强度主项或冲击训练 |
| `70% – 89%` | 良好（Good） | `#A3E635`（青酸橙） | 适合正常容量训练，注意热身激活 |
| `40% – 69%` | 轻中度疲劳（Fatigued） | `#F59E0B`（琥珀橙） | 建议减量或仅作为协同肌群带过 |
| `0% – 39%` | 高度疲劳（Depleted） | `#FF4D4F`（熔岩红） | 建议避开大重量/高冲击，改练未疲劳肌群或 Z1–Z2 恢复 |

---

## 5. 双轨综合负荷（Hybrid Load）、ACWR 与干扰预警引擎

所有单次训练统一映射到无量纲综合负荷单位 **AU（Arbitrary Unit）**，校准目标：**一次 60 分钟常规高质量力量课 ≈ `75–100 AU`；一次 60 分钟阈值有氧跑 ≈ `90–105 AU`**。

### 5.1 力量综合负荷 $L_{\text{str}}$

$$
L_{\text{str}} = \min\Big(200,\; \big(t_{\text{min}} \times \text{sessionRPE} \times 0.10\big) + \big(S_{\text{total}} \times 3.2\big)\Big)
$$

其中 $S_{\text{total}} = \sum_{s \in \text{working/dropset/failure}} M_{\text{rpe}}(s)$ 为全课加权有效总组数；若用户未填课后整体 RPE，则取各正式组 RPE 的均值（默认 `8.0`）。

### 5.2 有氧综合负荷 $L_{\text{cardio}}$（三级降级链）

按数据完整度自动降级，并返回 `confidence`（`high` / `medium` / `low`）供 UI 透明标注：

1. **Tier 1A — 有心率序列或平均心率（`confidence: 'high'`，Banister TRIMP 归一化）**：
   $$
   \text{HRR} = \text{clamp}\left(\frac{HR_{\text{avg}} - HR_{\text{rest}}}{HR_{\text{max}} - HR_{\text{rest}}},\; 0,\; 1\right)
   $$
   $$
   \text{TRIMP} = t_{\text{min}} \times \text{HRR} \times 0.64 \times e^{b_{\text{sex}} \cdot \text{HRR}}
   $$
   $$
   L_{\text{cardio}} = \min\big(250,\; \text{TRIMP} \times c_{\text{sex}}\big)
   $$
   其中性别参数（来源：Banister 1991 + 双修 AU 归一化锚定 60 分钟 $\text{HRR}=0.82$ 阈值跑 ≈ `97–99 AU`）：
   - 男性：$b_{\text{sex}} = 1.92,\; c_{\text{sex}} = 0.65$
   - 女性：$b_{\text{sex}} = 1.67,\; c_{\text{sex}} = 0.78$
   - 未指定/其他：取折中 $b_{\text{sex}} = 1.80,\; c_{\text{sex}} = 0.71$
   *(注：若存在逐秒/逐采样点心率序列，则对每一分段时长 $\Delta t_j$ 累加分段 TRIMP，精度更高于平均心率法。)*

2. **Tier 1B — 仅有心率 5 区间停留时长（`confidence: 'high'`，Edwards 法）**：
   $$
   \text{TRIMP}_{\text{edwards}} = 1 \cdot t_{Z1} + 2 \cdot t_{Z2} + 3 \cdot t_{Z3} + 4 \cdot t_{Z4} + 5 \cdot t_{Z5},\quad L_{\text{cardio}} = \min(250,\; \text{TRIMP}_{\text{edwards}} \times 0.42)
   $$

3. **Tier 2 — 有距离与配速但无心率（`confidence: 'medium'`，rTSS-lite）**：
   设用户参考阈值配速对应速度为 $v_{\text{th}}$（默认男 `4:45/km`、女 `5:35/km`，可由近期 10km/半马自动更新），相对强度系数 $IF = \text{clamp}(v / v_{\text{th}}, 0.5, 1.3)$：
   $$
   L_{\text{cardio}} = \min\Big(250,\; \frac{t_{\text{min}}}{60} \times IF^2 \times 100\Big)
   $$

4. **Tier 3 — 手动补录仅时长 + RPE（`confidence: 'low'`，sRPE）**：
   $$
   L_{\text{cardio}} = \min\big(250,\; t_{\text{min}} \times \text{RPE} \times 0.16\big)
   $$

### 5.3 EWMA 急慢性负荷与 ACWR

每日总负荷 $L_t = L_{\text{str}, t} + L_{\text{cardio}, t}$（无训练日记为 `0`）。采用指数加权移动平均（Williams et al. 2017）：
- 急性疲劳衰减因子（7 天）：$\lambda_a = \frac{2}{7 + 1} = 0.25$
- 慢性体能衰减因子（28 天）：$\lambda_c = \frac{2}{28 + 1} = \frac{2}{29} \approx 0.06897$

$$
ATL_t = ATL_{t-1} \cdot (1 - \lambda_a) + L_t \cdot \lambda_a
$$
$$
CTL_t = CTL_{t-1} \cdot (1 - \lambda_c) + L_t \cdot \lambda_c
$$
$$
ACWR_t = \frac{ATL_t}{\max(CTL_t,\; 25)}
$$

- **冷启动保护**：距用户首条历史训练记录 `< 14` 天（第 1–13 天）时，`acwrStatus = 'calibrating'`，UI 显示「基线校准中（X/14 天）」，不触发红/黄过度训练警报。
- **正常区间阈值**（与 `PRD.md` 完全一致）：
  - `ACWR < 0.80`：`undertraining`（灰蓝：负荷偏低 / 减量恢复期）
  - `0.80 <= ACWR <= 1.30`：`optimal`（酸橙绿：黄金推进甜区）
  - `1.30 < ACWR <= 1.50`：`caution`（琥珀橙：负荷跃升警戒）
  - `ACWR > 1.50`：`danger`（熔岩红：高风险过载）

### 5.4 力量-有氧干扰效应检测规则集（显式 If-Then）

系统每次完成训练或打开 `今日` 页时按优先级评估以下规则：

| 规则 ID | 严重级别 | 触发条件 | 建议输出文案 |
| :--- | :--- | :--- | :--- |
| `INT_01_LEG_HI_RUN` | `danger`（红） | 过去 24h 内有高强度下肢力量课（`quads`/`hamstrings` 初始疲劳 `≥ 60`）且发生/计划 Z4–Z5 高强度跑（`HRR ≥ 0.77` 或 `dist >= 8km 且 γ >= 1.2`） | 下肢离心疲劳叠加高强度跑步，干扰肌肥大并升高膝踝风险。建议改为 30 分钟 Z2 轻松跑或延后至 48h 后。 |
| `INT_02_OVERREACH` | `danger`（红） | 非冷启动期 `ACWR > 1.50`，且最近 3 天累计 `L_total >= 220 AU` | 急慢性负荷比突破 1.50，未来 48h 建议安排彻底休息或低心率主动恢复。 |
| `INT_03_HI_RUN_BEFORE_LEG` | `caution`（橙） | 过去 18h 内完成了高强度/长距离跑（`B_run >= 140`）且即将开始主项深蹲/硬拉 | 糖原与神经系统尚未恢复，主项力量建议降重 10–15% 或改为上肢分化课。 |
| `INT_04_CARDIO_CROWDING` | `caution`（橙） | 近 14 天有氧负荷占比 `L_cardio / L_total > 0.75`，且至少 1 个主项力量动作近 4 周 `e1RM` 下滑 `≥ 3%` | 耐力训练占比过高正在挤压力量表现，建议增加蛋白质摄入并保证每周 2 次高质量低次数力量刺激。 |
| `INT_05_SAME_DAY_DOUBLE` | `info`（蓝） | 同一自然日内既有力量又有有氧 | 同日双练建议间隔 ≥ 6 小时，优先练当前核心目标项目，两练之间及时补充碳水 + 20–30g 蛋白质。 |

---

## 6. 六边形混合体能能力雷达与段位评分规范

时间窗口：取过去 **90 天**内各维度最佳有效表现。采用**分段线性插值** `interp(x, anchors)`（低于最小锚点取 `0`，高于最大锚点取 `100`）。

### 6.1 男女相对力量与有氧速度评分锚点表

相对力量比值定义：$r = \frac{\text{e1RM}}{BW}$（无量纲体重倍率）。

| 雷达维度 `radarAxis` | 代表基准指标 | 性别 | `0分` | `25分` | `50分` | `70分` | `85分` | `100分` |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `upper_push` | 杠铃卧推 `e1RM/BW` | 男 | 0.40 | 0.65 | 0.95 | 1.20 | 1.50 | 1.85 |
| `upper_push` | 杠铃卧推 `e1RM/BW` | 女 | 0.20 | 0.40 | 0.60 | 0.80 | 1.05 | 1.30 |
| `upper_pull` | 引体向上 `(BW+load)/BW` | 男 | 0.60 | 0.90 | 1.15 | 1.35 | 1.60 | 1.90 |
| `upper_pull` | 引体向上 `(BW+load)/BW` | 女 | 0.40 | 0.65 | 0.85 | 1.05 | 1.25 | 1.50 |
| `lower_strength` | 杠铃深蹲 `e1RM/BW` | 男 | 0.60 | 1.00 | 1.35 | 1.70 | 2.10 | 2.60 |
| `lower_strength` | 杠铃深蹲 `e1RM/BW` | 女 | 0.45 | 0.75 | 1.05 | 1.35 | 1.70 | 2.10 |
| `core_functional` | 农夫行走总重/BW（折算基准） | 男 | 0.30 | 0.50 | 0.75 | 1.00 | 1.25 | 1.55 |
| `core_functional` | 农夫行走总重/BW（折算基准） | 女 | 0.20 | 0.35 | 0.55 | 0.75 | 0.95 | 1.20 |
| `aerobic_speed` | **VDOT**（见 6.2） | 男 | 22 | 30 | 38 | 45 | 53 | 62 |
| `aerobic_speed` | **VDOT**（见 6.2） | 女 | 18 | 25 | 33 | 40 | 47 | 55 |

*(非直接锚点动作如上斜哑铃卧推、高位下拉、腿举可通过预设 `radarBenchmarkRatio` 折算，例如腿举约按 `0.55`、上斜哑铃卧推双侧合计约按 `1.18` 折算为估算主项比值，并在溯源抽屉注明“折算估算”。)*

### 6.2 VDOT 跑力近似公式（Jack Daniels / Gilbert）

基于近 90 天任意 `≥ 3km` 最佳跑步成绩（距离 $d$ 米、耗时 $t$ 分钟、平均速度 $v = d / t$ m/min）：

$$
VO_2 = -4.60 + 0.182258 v + 0.000104 v^2
$$
$$
\%VO_{2\max} = 0.8 + 0.1894393 e^{-0.012778 t} + 0.2989558 e^{-0.1932605 t}
$$
$$
\text{VDOT} = \frac{VO_2}{\%VO_{2\max}}
$$

### 6.3 有氧耐力基础分 `aerobic_endurance`

$$
S_{\text{endurance}} = 0.45 \cdot S_{\text{longest}} + 0.35 \cdot S_{\text{weeklyAU}} + 0.20 \cdot S_{\text{EF}}
$$
- 最长连续距离锚点（km）：`(2→0), (5→25), (10→50), (21.1→75), (32→90), (42.2→100)`
- 近 4 周周均有效有氧 AU 锚点：`(0→0), (60→25), (140→50), (220→70), (320→85), (450→100)`
- 有氧效率 EF 锚点（$\text{m/min} \div \text{bpm}$）：
  - 男：`(0.90→0), (1.10→25), (1.30→50), (1.50→70), (1.70→85), (1.95→100)`
  - 女：`(0.75→0), (0.95→25), (1.15→50), (1.35→70), (1.55→85), (1.80→100)`

### 6.4 混合总分、均衡修正系数与 7 级段位表

设 4 个力量维均值为 $\bar{S}_{\text{str}}$，2 个有氧维均值为 $\bar{S}_{\text{car}}$，偏科差 $G = |\bar{S}_{\text{str}} - \bar{S}_{\text{car}}|$：

$$
M_{\text{balance}} = \begin{cases}
+2.0 & \text{if } G \le 5.0 \text{（双修均衡奖励）} \\
0 & \text{if } 5.0 < G \le 10.0 \\
-\min\big(8.0,\; (G - 10.0) \times 0.25\big) & \text{if } G > 10.0 \text{（严重偏科修正）}
\end{cases}
$$
$$
S_{\text{total}} = \text{clamp}\left(\frac{1}{6}\sum_{i=1}^{6} S_i + M_{\text{balance}},\; 0,\; 100\right)
$$

| 总分 $S_{\text{total}}$ | 段位中文 | 段位英文 | 定位描述 |
| :---: | :--- | :--- | :--- |
| `0.0 – 24.9` | **铁阶** | Iron | 刚踏入双修大门，建立基础动作与有氧习惯 |
| `25.0 – 39.9` | **青铜** | Bronze | 初步成型，开始具备稳定训练节奏 |
| `40.0 – 54.9` | **白银** | Silver | 规律进阶，力量与耐力明显高于普通人群 |
| `55.0 – 69.9` | **黄金** | Gold | 成熟双修玩家，可兼顾体态力量与 10km/半马 |
| `70.0 – 81.9` | **铂金** | Platinum | 强悍混合体能，HYROX 进阶竞争水准 |
| `82.0 – 91.9` | **钻石** | Diamond | 稀缺级全能选手，力量与心肺双双出众 |
| `92.0 – 100.0` | **巅峰** | Apex | 精英级双修体能天花板 |

**缺省维度规则**：
- 若 6 维全部具备：正式认证段位。
- 若至少具备 1 个力量维 + 1 个有氧维（未集齐 6 维）：仅按已有维度均值计算并标记 `isProvisional: true`（「估算段位，待解锁 X 项」），不应用偏科奖励。
- 若仅有纯力量或纯有氧：雷达图仅绘制已解锁维度，总段位显示「待完成至少 1 次有氧/力量激活双修评估」。

---

## 7. 端到端数值算例（Golden Test Fixtures）

> [!TIP]
> 以下两组算例已通过精确数值验算，应直接作为 `packages/science-engine/src/__tests__/golden.test.ts` 的基准测试用例。

### 算例 A：75kg 男性双修用户（干扰预警触发验证）
- **基础档案**：男，`BW = 75 kg`，$HR_{\text{rest}} = 58$，$HR_{\text{max}} = 192$；周二结束时 `ATL = 58.00`，`CTL = 46.00`（已过 14 天冷启动期）。
- **周三 19:00（$t = 0$）：下肢力量课（60 min，整体 RPE = 8.5）**
  - 杠铃深蹲：`4 × 100 kg × 6 @ RPE 8.5`（$M_{\text{rpe}} = 1.06$）→ `e1RM = 100 × (1 + 6/30) = 120.00 kg`，`e1RM_rpe = 100 × (1 + 7.5/30) = 125.00 kg`
  - 罗马尼亚硬拉：`4 × 80 kg × 8 @ RPE 8.0`（$M_{\text{rpe}} = 1.00$）→ `e1RM = 80 × (1 + 8/30) = 101.33 kg`
  - 倒蹬机腿举：`3 × 180 kg × 10 @ RPE 9.0`（$M_{\text{rpe}} = 1.12$）→ `e1RM = 180 × (1 + 10/30) = 240.00 kg`
- **力量加权有效组与初始肌群疲劳**：
  - `quads`：$S_{\text{eff}} = 4(1.06)(1.0) + 3(1.12)(1.0) = 7.60 \Rightarrow F_{\text{str}} = 100(1 - e^{-0.20 \times 7.60}) = \mathbf{78.13}$
  - `glutes`：$S_{\text{eff}} = 4(1.06)(0.5) + 4(1.00)(1.0) + 3(1.12)(0.5) = 7.80 \Rightarrow F_{\text{str}} = \mathbf{78.99}$
  - `hamstrings`：$S_{\text{eff}} = 4(1.06)(0.3) + 4(1.00)(1.0) = 5.27 \Rightarrow F_{\text{str}} = \mathbf{65.16}$
  - `adductors`：$S_{\text{eff}} = 4(1.06)(0.4) + 3(1.12)(0.3) = 2.70 \Rightarrow F_{\text{str}} = \mathbf{44.84}$
  - `abs`：$S_{\text{eff}} = 4(1.06)(0.3) = 1.27 \Rightarrow F_{\text{str}} = \mathbf{24.41}$
- **周三负荷与 EWMA**：
  - $S_{\text{total}} = 4.24 + 4.00 + 3.36 = 11.60$
  - $L_{\text{str}} = 60 \times 8.5 \times 0.10 + 11.60 \times 3.2 = 51.00 + 37.12 = \mathbf{88.12\ AU}$
  - `ATL_wed = 58.00 × 0.75 + 88.12 × 0.25 = 65.53`
  - `CTL_wed = 46.00 × (27/29) + 88.12 × (2/29) = 48.90`
  - `ACWR_wed = 65.53 / 48.90 = 1.34`（状态：`caution` 警戒区）
- **周四 13:00（$t = 18\text{h}$ 后）跑前残余恢复度**：
  - `quads`：$78.13 \cdot e^{-18/31.2692} = 43.94 \Rightarrow$ 恢复度 **`56.06%`**（琥珀橙）
  - `glutes`：$78.99 \cdot e^{-18/31.2692} = 44.42 \Rightarrow$ 恢复度 **`55.58%`**（琥珀橙）
  - `hamstrings`：$65.16 \cdot e^{-18/31.2692} = 36.64 \Rightarrow$ 恢复度 **`63.36%`**（琥珀橙）
  - `adductors`：$44.84 \cdot e^{-18/20.8461} = 18.91 \Rightarrow$ 恢复度 **`81.09%`**（青酸橙）
  - `abs`：$24.41 \cdot e^{-18/20.8461} = 10.29 \Rightarrow$ 恢复度 **`89.71%`**（青酸橙）
- **周四 13:00 完成 10km 节奏跑（48 min，平均心率 162 bpm，爬升 80m）**：
  - $\text{HRR} = (162 - 58) / (192 - 58) = \mathbf{0.7761}$（Z4 节奏区，故 $\gamma_{\text{int}} = 1.25$）
  - $\text{TRIMP} = 48 \times 0.7761 \times 0.64 \times e^{1.92 \times 0.7761} = \mathbf{105.81}$
  - $L_{\text{cardio}} = 105.81 \times 0.65 = \mathbf{68.77\ AU}$
  - `ATL_thu = 65.53 × 0.75 + 68.77 × 0.25 = 66.34`
  - `CTL_thu = 48.90 × (27/29) + 68.77 × (2/29) = 50.28`
  - `ACWR_thu = 66.34 / 50.28 = 1.32`（状态：`caution` 警戒区）
  - 跑后下肢冲击（$B_{\text{run}} = 10 \times 14.0 \times 1.25 \times (1 + 80/1000 \times 0.6) = \mathbf{183.40}$）：
    - `calves`：$55.02 \Rightarrow$ 恢复度 **`44.98%`**
    - `quads`：$43.94 + 45.85 = 89.79 \Rightarrow$ 恢复度 **`10.21%`**（熔岩红）
    - `hamstrings`：$36.64 + 36.68 = 73.32 \Rightarrow$ 恢复度 **`26.68%`**（熔岩红）
    - `glutes`：$44.42 + 27.51 = 71.93 \Rightarrow$ 恢复度 **`28.07%`**（熔岩红）
    - `tibialis`：$18.34 \Rightarrow$ 恢复度 **`81.66%`**
- **干扰效应命中**：触发 **`INT_01_LEG_HI_RUN`（danger 红灯）**——距周三高强度下肢课（`quads` 初始疲劳 `78.13 ≥ 60`）仅 18h `< 24h`，且完成了 $\text{HRR} = 0.7761 \ge 0.77$ 的节奏跑。
- **六边形段位评估（假设近 90 天另有卧推 90kg e1RM、引体 97.5kg e1RM、农夫行走单手 32.5kg、最长跑 14km、周均跑量 185 AU）**：
  - `upper_push`（1.20×BW）= **`70.00`**；`upper_pull`（1.30×BW）= **`65.00`**；`lower_strength`（1.60×BW）= **`64.29`**；`core_functional`（65/75=0.867×BW）= **`59.33`**
  - `aerobic_speed`（VDOT `41.97`）= **`61.35`**（未四舍五入 VDOT=`41.9717`）
  - `aerobic_endurance`（`EF = 1.2860`→`48.25`，最长跑 `59.01`，周均 AU `61.25`）= **`57.64`**
  - $\bar{S}_{\text{str}} = 64.65$，$\bar{S}_{\text{car}} = 59.49$，$G = 5.16 \Rightarrow M_{\text{balance}} = 0.00$
  - **总分 `62.93` → 段位：黄金（Gold）**。

### 算例 B：55kg 女性双修用户（冷启动保护 + 性别系数 + 无干扰绿灯）
- **基础档案**：女，`BW = 55 kg`，$HR_{\text{rest}} = 62$，$HR_{\text{max}} = 194$，注册第 **6** 天（`< 14` 天冷启动期）。
- **上肢推拉力量课（45 min，整体 RPE = 7.5）**：
  - 上斜哑铃卧推（`per_hand`）：`3 × 10 kg × 10 @ RPE 7.5` → $W_{\text{eff}} = 20\text{ kg}$，`e1RM = 26.67 kg`（$M_{\text{rpe}} = 0.925$）
  - 辅助引体向上（`assisted`, `bwFactor=1.0`）：`3 × (辅助15kg) × 8 @ RPE 8.0` → $W_{\text{eff}} = 55 - 15 = 40\text{ kg}$，`e1RM = 50.67 kg`（$M_{\text{rpe}} = 1.00$）
  - 俯卧撑（`bodyweight`, `bwFactor=0.65`）：`3 × 12 @ RPE 7.0` → $W_{\text{eff}} = 35.75\text{ kg}$，`e1RM = 50.05 kg`（$M_{\text{rpe}} = 0.85$）
  - 全课负荷：$S_{\text{total}} = 8.325$，$L_{\text{str}} = 45 \times 7.5 \times 0.10 + 8.325 \times 3.2 = 33.75 + 26.64 = \mathbf{60.39\ AU}$。
- **20h 后各肌群恢复度（跑前）**：
  - `chest`（$S_{\text{eff}}=5.325, F_0=65.53$）→ 残余 `34.57` / 恢复度 **`65.43%`**
  - `lats`（$S_{\text{eff}}=3.000, F_0=45.12$）→ 残余 `23.80` / 恢复度 **`76.20%`**
  - `front_delts`（$S_{\text{eff}}=2.408, F_0=41.12$）→ 残余 `15.75` / 恢复度 **`84.25%`**
  - `triceps`（$S_{\text{eff}}=2.130, F_0=41.29$）→ 残余 `11.49` / 恢复度 **`88.51%`**
  - `biceps`（$S_{\text{eff}}=1.500, F_0=31.27$）→ 残余 `8.70` / 恢复度 **`91.30%`**
- **20h 后完成 5km Z2 轻松跑（35 min，平均心率 142 bpm，爬升 20m）**：
  - $\text{HRR} = (142 - 62)/(194 - 62) = \mathbf{0.6061}$（Z2，$\gamma_{\text{int}} = 0.85$）
  - $\text{TRIMP} = 35 \times 0.6061 \times 0.64 \times e^{1.67 \times 0.6061} = \mathbf{37.35}$
  - $L_{\text{cardio}} = 37.35 \times 0.78 = \mathbf{29.14\ AU}$；`EF = 1.0060`；`VDOT = 25.57`
  - 下肢冲击（$B_{\text{run}} = 5 \times 14.0 \times 0.85 \times (1 + 20/1000 \times 0.6) = \mathbf{60.21}$）：`calves` 即时恢复 **`81.94%`**、`quads` **`84.95%`**、`hamstrings` **`87.96%`**。
- **状态校验**：`acwrStatus = 'calibrating'`（「基线校准中 6/14 天」）；无任何干扰红/橙警报触发（完美绿灯）。

---

## 8. 参考文献与行业依据
1. Epley, B. (1985). *Poundage Chart*. Boyd Epley Workout.
2. Banister, E. W. (1991). *Modeling elite athletic performance*. Physiological Testing of Elite Athletes.
3. Edwards, S. (1993). *High performance training and racing*. The Heart Rate Monitor Book.
4. Williams, S., et al. (2017). *Better way to determine the acute:chronic workload ratio?* British Journal of Sports Medicine.
5. Daniels, J. (2013). *Daniels' Running Formula* (VDOT tables & equations).
6. Israetel, M., Hoffmann, J., & Smith, C. W. (2020). *Scientific Principles of Hypertrophy Training* (MEV/MAV/MRV 区间参考).
