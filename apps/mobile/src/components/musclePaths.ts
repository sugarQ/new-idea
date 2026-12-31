import type { MuscleId } from '@forgestride/shared-types';

export interface MuscleSvgRegion {
  muscleId: MuscleId;
  paths: ReadonlyArray<string>;
}

/** ViewBox `0 0 220 400` neutral silhouette contours (pure geometry, zero RN imports). */
export const BODY_SILHOUETTE_PATH =
  'M110 22 C124 22 132 33 132 48 C132 61 124 70 119 73 L122 86 C144 90 163 101 169 124 L182 184 L188 228 C189 235 182 238 176 232 L166 196 L154 148 L149 208 L153 266 L146 346 L148 378 C148 386 131 388 128 378 L122 312 L114 236 L106 236 L98 312 L92 378 C89 388 72 386 72 378 L74 346 L67 266 L71 208 L66 148 L54 196 L44 232 C38 238 31 235 32 228 L38 184 L51 124 C57 101 76 90 98 86 L101 73 C96 70 88 61 88 48 C88 33 96 22 110 22 Z';

export const FRONT_MUSCLE_PATHS: Readonly<Partial<Record<MuscleId, ReadonlyArray<string>>>> = {
  front_delts: [
    'M63 97 C54 102 51 116 55 129 L69 125 L75 102 Z',
    'M157 97 C166 102 169 116 165 129 L151 125 L145 102 Z',
  ],
  side_delts: [
    'M54 105 C47 113 46 127 51 138 L58 134 C56 122 57 112 61 106 Z',
    'M166 105 C173 113 174 127 169 138 L162 134 C164 122 163 112 159 106 Z',
  ],
  chest: [
    'M76 103 L109 103 L109 138 L78 135 C71 127 71 112 76 103 Z',
    'M144 103 L111 103 L111 138 L142 135 C149 127 149 112 144 103 Z',
  ],
  biceps: [
    'M53 136 L67 132 L63 173 L49 170 Z',
    'M167 136 L153 132 L157 173 L171 170 Z',
  ],
  forearms: [
    'M46 177 L61 179 L52 222 L38 218 Z',
    'M174 177 L159 179 L168 222 L182 218 Z',
  ],
  abs: [
    'M95 143 L109 143 L109 164 L94 164 Z',
    'M111 143 L125 143 L126 164 L111 164 Z',
    'M94 167 L109 167 L109 188 L95 188 Z',
    'M111 167 L126 167 L125 188 L111 188 Z',
    'M96 191 L109 191 L109 216 L99 214 Z',
    'M111 191 L124 191 L121 214 L111 216 Z',
  ],
  obliques: [
    'M76 142 L91 145 L91 206 L74 202 Z',
    'M144 142 L129 145 L129 206 L146 202 Z',
  ],
  quads: [
    'M72 222 L95 224 L99 294 L77 294 Z',
    'M148 222 L125 224 L121 294 L143 294 Z',
  ],
  adductors: [
    'M97 226 L108 228 L104 282 L99 280 Z',
    'M123 226 L112 228 L116 282 L121 280 Z',
  ],
  tibialis: [
    'M79 310 L91 312 L88 364 L78 364 Z',
    'M141 310 L129 312 L132 364 L142 364 Z',
  ],
};

export const BACK_MUSCLE_PATHS: Readonly<Partial<Record<MuscleId, ReadonlyArray<string>>>> = {
  traps: [
    'M93 84 L127 84 L138 106 L110 124 L82 106 Z',
  ],
  rear_delts: [
    'M63 98 L77 104 L71 128 L55 125 Z',
    'M157 98 L143 104 L149 128 L165 125 Z',
  ],
  side_delts: [
    'M54 106 C47 114 46 126 51 136 L58 132 C56 121 57 112 61 107 Z',
    'M166 106 C173 114 174 126 169 136 L162 132 C164 121 163 112 159 107 Z',
  ],
  mid_back: [
    'M91 114 L109 126 L109 170 L89 166 Z',
    'M129 114 L111 126 L111 170 L131 166 Z',
  ],
  lats: [
    'M73 128 L89 124 L89 182 L75 186 Z',
    'M147 128 L131 124 L131 182 L145 186 Z',
  ],
  triceps: [
    'M52 135 L68 132 L63 174 L48 171 Z',
    'M168 135 L152 132 L157 174 L172 171 Z',
  ],
  forearms: [
    'M46 177 L61 179 L52 222 L38 218 Z',
    'M174 177 L159 179 L168 222 L182 218 Z',
  ],
  glutes: [
    'M72 198 L108 198 L108 238 L71 232 Z',
    'M148 198 L112 198 L112 238 L149 232 Z',
  ],
  hamstrings: [
    'M73 242 L102 242 L98 300 L77 298 Z',
    'M147 242 L118 242 L122 300 L143 298 Z',
  ],
  calves: [
    'M76 312 L97 312 L93 360 L79 358 Z',
    'M144 312 L123 312 L127 360 L141 358 Z',
  ],
};

export function getCoveredSvgMuscleIds(): MuscleId[] {
  const set = new Set<MuscleId>();
  for (const k of Object.keys(FRONT_MUSCLE_PATHS) as MuscleId[]) set.add(k);
  for (const k of Object.keys(BACK_MUSCLE_PATHS) as MuscleId[]) set.add(k);
  return [...set];
}
