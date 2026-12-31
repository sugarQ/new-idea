import {
  CARDIO_EQUIV_SETS_FORMULA_ID,
  CARDIO_IMPACT_PER_EQUIV_SET,
} from '@forgestride/science-engine';
import type { ConfidenceLevel } from '@forgestride/shared-types';
import { NON_MEDICAL_DISCLAIMER_ZH } from '@/features/onboarding/physiology';

export { NON_MEDICAL_DISCLAIMER_ZH };

export type TraceabilityMetricType =
  | 'muscle_recovery'
  | 'acwr'
  | 'interference'
  | 'hexagon_tier'
  | 'e1rm'
  | 'aerobic_ef'
  | 'weekly_volume'
  | 'load_au';

export interface LiteratureReference {
  id: string;
  citation: string;
  year: number;
  summaryZh: string;
}

export const LITERATURE_REFERENCES: Readonly<Record<string, LiteratureReference>> = {
  epley_1985: {
    id: 'epley_1985',
    citation: 'Epley, B. (1985). Poundage Chart. Boyd Epley Workout.',
    year: 1985,
    summaryZh: '经典力量 1RM 估算模型：e1RM = W_eff × (1 + reps / 30)。',
  },
  banister_1991: {
    id: 'banister_1991',
    citation: 'Banister, E. W. (1991). Modeling elite athletic performance. Physiological Testing of Elite Athletes.',
    year: 1991,
    summaryZh: '基于心率储备 HRR 指数加权的 TRIMP 冲量模型，量化有氧负荷。',
  },
  edwards_1993: {
    id: 'edwards_1993',
    citation: 'Edwards, S. (1993). The Heart Rate Monitor Book. Fleet Feet Press.',
    year: 1993,
    summaryZh: '基于 5 区间心率停留时长加权的有氧训练负荷方法。',
  },
  williams_2017: {
    id: 'williams_2017',
    citation: 'Williams, S., West, S., Cross, M. J., & Stokes, K. A. (2017). Better way to determine the acute:chronic workload ratio? BJSM.',
    year: 2017,
    summaryZh: '指数加权移动平均 (EWMA) ACWR 算法，衰减权重更贴合生理适应规律。',
  },
  daniels_2013: {
    id: 'daniels_2013',
    citation: "Daniels, J. (2013). Daniels' Running Formula (3rd ed.). Human Kinetics.",
    year: 2013,
    summaryZh: '由 ≥3km 跑步配速与距离反推 VDOT 有氧速度能力指数。',
  },
  israetel_2020: {
    id: 'israetel_2020',
    citation: 'Israetel, M., Hoffmann, J., & Smith, C. W. (2020). Scientific Principles of Hypertrophy Training. Renaissance Periodization.',
    year: 2020,
    summaryZh: '按肌群定义的每周有效组容量阈值：MEV / MAV / MRV 区间框架。',
  },
};

export const ALL_LITERATURE_REFERENCES: ReadonlyArray<LiteratureReference> = [
  LITERATURE_REFERENCES.epley_1985!,
  LITERATURE_REFERENCES.banister_1991!,
  LITERATURE_REFERENCES.edwards_1993!,
  LITERATURE_REFERENCES.williams_2017!,
  LITERATURE_REFERENCES.daniels_2013!,
  LITERATURE_REFERENCES.israetel_2020!,
];

export interface TraceabilityEntry {
  metricType: TraceabilityMetricType;
  formulaId: string;
  formulaText: string;
  titleZh: string;
  summaryZh: string;
  confidence: ConfidenceLevel;
  breakdownLines: ReadonlyArray<string>;
  references: ReadonlyArray<LiteratureReference>;
}

export function buildTraceabilityEntry(
  metricType: TraceabilityMetricType,
  overrides?: {
    formulaId?: string;
    formulaText?: string;
    confidence?: ConfidenceLevel;
    breakdownLines?: ReadonlyArray<string>;
  }
): TraceabilityEntry {
  switch (metricType) {
    case 'e1rm':
      return {
        metricType,
        formulaId: overrides?.formulaId ?? 'EPLEY_1RM_V1',
        formulaText: overrides?.formulaText ?? 'e1RM = W_eff × (1 + reps / 30)  (reps = 1 时等于 W_eff)',
        titleZh: '估算极限重量 (e1RM)',
        summaryZh: '将有效负重（含每手×2、自重系数或助力扣减）与完成次数折算为等效 1RM。',
        confidence: overrides?.confidence ?? 'high',
        breakdownLines: overrides?.breakdownLines ?? [
          '仅使用已完成的正式工作组 (working) 计算最佳 e1RM，自动过滤热身组。',
          '双边哑铃按 per_hand × 2 换算为总有效负重。',
        ],
        references: [LITERATURE_REFERENCES.epley_1985!],
      };
    case 'load_au':
      return {
        metricType,
        formulaId: overrides?.formulaId ?? 'HYBRID_STRENGTH_LOAD_V1 / BANISTER_TRIMP_AVG_V1',
        formulaText:
          overrides?.formulaText ??
          'L_str = min(200, t×sRPE×0.10 + S_total×3.2) | L_cardio = min(250, TRIMP×c_sex)',
        titleZh: '双轨训练负荷 (AU)',
        summaryZh: '力量课按时长、sRPE 与有效组数计入；有氧课按 HRR TRIMP → Edwards 5区间 → rTSS-lite → sRPE 四级回退计入。',
        confidence: overrides?.confidence ?? 'high',
        breakdownLines: overrides?.breakdownLines ?? [
          '单次力量负荷上限 200 AU，单次有氧负荷上限 250 AU。',
          'Banister 性别系数用于平衡生理心率响应差异。',
        ],
        references: [
          LITERATURE_REFERENCES.banister_1991!,
          LITERATURE_REFERENCES.edwards_1993!,
        ],
      };
    case 'acwr':
      return {
        metricType,
        formulaId: overrides?.formulaId ?? 'EWMA_ACWR_V1',
        formulaText:
          overrides?.formulaText ??
          'ATL_t = ATL_{t-1}×0.75 + L_t×0.25 | CTL_t = CTL_{t-1}×(27/29) + L_t×(2/29) | ACWR = ATL / max(CTL, 25)',
        titleZh: '急慢性负荷比 (EWMA ACWR)',
        summaryZh: '用 7 天急性负荷与 28 天慢性负荷之比评估近期增量是否过快；前 14 天保持校准中状态。',
        confidence: overrides?.confidence ?? 'high',
        breakdownLines: overrides?.breakdownLines ?? [
          'CTL 保底 25 AU，避免初练阶段比值虚高触发假阳性预警。',
          '训练历史不足 14 天时仅显示基线校准进度，不显示高危红灯。',
        ],
        references: [LITERATURE_REFERENCES.williams_2017!],
      };
    case 'muscle_recovery':
      return {
        metricType,
        formulaId: overrides?.formulaId ?? 'MUSCLE_DECAY_14D_V1',
        formulaText:
          overrides?.formulaText ??
          'residual = Σ(fatigue_i × e^(−Δh_i / τ_m)) | recovery% = clamp(0, 100, 100 − residual)',
        titleZh: '肌群 14 天指数衰减恢复度',
        summaryZh: '综合过去 14 天力量与有氧冲击对该肌群的残留疲劳，按大/中/小肌群专属时间常数 τ_m 衰减。',
        confidence: overrides?.confidence ?? 'medium',
        breakdownLines: overrides?.breakdownLines ?? [
          '≥90% 充分恢复（可冲击 PR），70–89% 良好，40–69% 轻度疲劳，<40% 高疲劳。',
          '支持「综合 / 仅力量 / 仅耐力冲击」三视图独立排查疲劳来源。',
        ],
        references: [
          LITERATURE_REFERENCES.israetel_2020!,
          LITERATURE_REFERENCES.banister_1991!,
        ],
      };
    case 'interference':
      return {
        metricType,
        formulaId: overrides?.formulaId ?? 'HYBRID_INTERFERENCE_RULES_V1',
        formulaText:
          overrides?.formulaText ??
          'INT_01(下肢+高强跑) / INT_02(ACWR过载) / INT_03(高强跑后练腿) / INT_04(有氧拥挤) / INT_05(同日双练)',
        titleZh: '力量 × 有氧干扰预警规则',
        summaryZh: '结合肌群即时疲劳、高强度有氧占比、EWMA ACWR 与排课间隔，降低并发训练相互抵消效应。',
        confidence: overrides?.confidence ?? 'medium',
        breakdownLines: overrides?.breakdownLines ?? [
          '规则按 danger（高危）→ caution（警戒）→ info（排课提示）顺序呈现。',
          '同日双练触发 INT_05，建议间隔 ≥6 小时并优先补碳水与蛋白质。',
        ],
        references: [
          LITERATURE_REFERENCES.williams_2017!,
          LITERATURE_REFERENCES.banister_1991!,
        ],
      };
    case 'hexagon_tier':
      return {
        metricType,
        formulaId: overrides?.formulaId ?? 'HEXAGON_RADAR_V1',
        formulaText:
          overrides?.formulaText ??
          'totalScore = (0.5×strAvg + 0.5×cardioAvg) × balanceModifier  (7 段位: 铁→青铜→白银→黄金→铂金→钻石→巅峰)',
        titleZh: '六边形混合体能段位',
        summaryZh: '从上肢推、上肢拉、下肢力量、核心功能、有氧速度 (VDOT) 与有氧耐力六个维度评估均衡表现。',
        confidence: overrides?.confidence ?? 'medium',
        breakdownLines: overrides?.breakdownLines ?? [
          '缺维度时以虚线标注「待解锁」并提供补测入口；仅解锁单侧能力时不强行定级。',
          '偏科差值越大平衡修正系数越低，鼓励力量与耐力双轨齐升。',
        ],
        references: [
          LITERATURE_REFERENCES.daniels_2013!,
          LITERATURE_REFERENCES.epley_1985!,
        ],
      };
    case 'aerobic_ef':
      return {
        metricType,
        formulaId: overrides?.formulaId ?? 'AEROBIC_EF_VDOT_V1',
        formulaText:
          overrides?.formulaText ??
          'EF = speed(m/min) / avgHr(bpm) | VDOT = Daniels/Gilbert(distanceM, durationMin)',
        titleZh: '有氧效率因子 (EF) 与 VDOT',
        summaryZh: 'EF 反映同等心率下的推进速度；VDOT 源自 Daniels 跑步公式（有效距离 ≥3km）。',
        confidence: overrides?.confidence ?? 'high',
        breakdownLines: overrides?.breakdownLines ?? [
          'EF 升高说明相同心血管成本下配速更快，是有氧适应的重要证据。',
          '无心率记录时无法生成 EF PR，但不影响基于配速估算的负荷。',
        ],
        references: [LITERATURE_REFERENCES.daniels_2013!],
      };
    case 'weekly_volume':
      return {
        metricType,
        formulaId: overrides?.formulaId ?? CARDIO_EQUIV_SETS_FORMULA_ID,
        formulaText:
          overrides?.formulaText ??
          `totalEquivSets = strengthEffectiveSets + round1(ΣcardioImpact_m / ${CARDIO_IMPACT_PER_EQUIV_SET})`,
        titleZh: '周有效组容量与 MEV/MAV/MRV',
        summaryZh: `将有氧对该肌群的冲击按每 ${CARDIO_IMPACT_PER_EQUIV_SET} 点折算为 1 组等效容量，与力量有效组叠加对照周期阈值。`,
        confidence: overrides?.confidence ?? 'medium',
        breakdownLines: overrides?.breakdownLines ?? [
          'MEV：最小有效容量；MAV：最佳适应区间；MRV：最大可恢复容量。',
          '超过 MRV 时建议主动安排减载或下调高冲击有氧里程。',
        ],
        references: [LITERATURE_REFERENCES.israetel_2020!],
      };
  }
}
