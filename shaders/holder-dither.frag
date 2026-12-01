#version 300 es
// holder-dither.frag: the one picture on lab/holder-dither/index.html.
//
// Written from the formulas in
//   Ergun Akleman, "Hölder Dither: Free-Form Artistic Dithering Using Generalized Means",
//   arXiv 2611.39169, 28 Nov 2026.
// Only the paper's equations were used. The author's own application and code were not
// opened. Equation numbers below are the paper's.
//
// ---------------------------------------------------------------------------------------
// WHAT IS EVALUATED, PER FRAGMENT
//
//   x       pixel position in CSS px, y up, origin at the centre of the picture box
//   f(x)    input intensity in [0,1]: 0.33 R + 0.33 G + 0.34 B of the still
//           (the paper's monochrome weights, Sec. 4.4). For palettes whose ink is lighter
//           than the paper, f = 1 - that value (see "added here" below).
//
//   Eq. (3)  pencil i of N, orientation theta_i, period T, common reference point p:
//              M(t)   = 2 | t - floor(t + 1/2) |                 triangle wave, period 1
//              g_i(x) = M( n_i . (x - p) / T ),  n_i = (cos theta_i, sin theta_i)
//            g_i is 0 on the lines of the pencil and 1 half way between them.
//            Orientations: theta_i = theta_0 + i * pi / N        (Sec. 4.2 and 4.6)
//
//   Eq. (2)  generalised Hölder (power) mean of the N pencil functions:
//              H_p = ( (1/N) * sum_i g_i^p )^(1/p)               finite p != 0
//              H_0 = ( prod_i g_i )^(1/N)                         limit p -> 0
//              H_+inf = max_i g_i ,  H_-inf = min_i g_i
//            and, as the paper specifies, H_p = 0 for p <= 0 when any g_i = 0.
//            Evaluated with the extremum factored out (Sec. 4.6 mentions this):
//              p > 0 : H_p = max * ( (1/N) sum (g_i / max)^p )^(1/p)
//              p < 0 : H_p = min * ( (1/N) sum (g_i / min)^p )^(1/p)
//
//   Eq. (1)  binary rendering with h = f - g:  d = 0 (ink) if h <= 0, d = 1 (paper) if h > 0.
//            Here g = (A/2) * H_p, the threshold scale A of Eq. (7) taken with one layer
//            (m = 1, w_0 = 1) and no noise (eta = 0):  ceil(f - A * H_p / 2).
//            A = 2 is Eq. (1) exactly; the page starts at A = 2.
//
//   Eq. (4)  ink region B_p = { x : f(x) <= (A/2) H_p(x) };  p < q  =>  B_p is a subset of B_q,
//            so the ink area can only grow with p. (Checked by measurement, see the report.)
//
//   "Follow image" (optional): the piecewise stationary construction of Sec. 4.1 and 5.4.
//   Eq. (5)  K candidate directions phi_k = 2 pi k / K, v_k = (cos phi_k, sin phi_k);
//              C_k(x) = s(x - 0.1 R v_k) - s(x + R v_k),   k* = argmax_k |C_k(x)|
//            s = mean of R, G, B of a smoothed guide (the still itself, read from a mip
//            level). Ties keep the first maximum; if every C_k is 0, k* = 0.
//   Eq. (17) G_k = H_p(g_k,0 ... g_k,N-1),  g(x) = G_k*(x)(x), with theta_0 = phi_k* + offset
//            (Sec. 4.2: theta_0 = psi gives lines perpendicular to the gradient).
//            Choices made here, not given as numbers in the paper: K = 16, R = 2 T,
//            guide = mip level log2(R / 2 in texels) + 1.5 (picked by eye: one level less
//            breaks textured ice into many small patches of different direction).
//
// ---------------------------------------------------------------------------------------
// ADDED HERE, NOT FROM THE PAPER
//   - Edge smoothing: instead of the hard step of Eq. (1), paper coverage is
//     clamp(0.5 + h / fwidth(h), 0, 1), a ramp one device pixel wide. uAA = 0 restores the
//     hard step; the tone measurement uses that.
//   - The exponent dial: uS in [-100, 100] maps to p piecewise linearly through
//     0, 0.5, 1, 2, 3, 4, 6, 8, 12, 24 at |uS| = 0, 10, ... 90, then to 64 at 99;
//     |uS| = 100 is the exact max / min. Between 99 and 100 the shader blends H_64 with
//     the max (or H_-64 with the min) linearly; both blends are monotone, so the order of
//     Eq. (4) holds along the whole dial.
//   - The pointer lens: inside a soft disc the dial position moves towards uLensS, so p
//     varies over space. Eq. (4) is a statement for one p; with p varying over space it
//     holds point by point.
//   - Light ink on dark paper: f = 1 - intensity, so the ink region still marks the
//     parts of the picture that should carry ink and the picture stays positive.
//   - The still is placed to cover a box (uStage) with a focal point, like CSS
//     object-fit: cover. Left of uSplit the original still is shown, for comparison.
//
// NOT IMPLEMENTED: multilevel layers (Eq. 7 with m > 1), threshold noise (Sec. 4.3),
// per-channel colour, composite functions (Eq. 8), radial pencils.

precision highp float;
precision highp int;

out vec4 fragColor;

uniform sampler2D uImg;
uniform vec2  uImgSize;   // texels
uniform vec2  uRes;       // drawing buffer, device px
uniform float uDpr;       // device px per CSS px
uniform vec4  uStage;     // CSS px, top-left origin: x, y, w, h; the still covers this box
uniform vec2  uFocus;     // focal point of the still, 0..1 (top-left origin)
uniform float uConst;     // >= 0: constant input f (as in the paper's Figs. 12, 15-17); < 0: the still
uniform float uInvert;    // 1: f = 1 - intensity (ink lighter than paper)
uniform float uS;         // exponent dial, -100..100
uniform int   uN;         // number of pencils, 1..6
uniform float uT;         // period T, CSS px
uniform float uTheta;     // theta_0 (or the offset added to phi_k* when following), radians
uniform float uA;         // threshold scale A (Eq. 7, one layer); 2 = Eq. (1)
uniform int   uFollow;    // 1: piecewise stationary orientation, Eq. (5) and (17)
uniform vec3  uInk;       // linear RGB
uniform vec3  uPaper;     // linear RGB
uniform float uSplit;     // CSS px; the original still left of it; < 0: off
uniform vec3  uLens;      // CSS px: x, y (top-left origin), radius
uniform float uLensAmt;   // 0..1
uniform float uLensS;     // dial position the lens pulls towards
uniform float uAA;        // 1: edge smoothing; 0: the hard step of Eq. (1)

const float PI = 3.14159265358979;
const int   K  = 16;      // candidate directions for "follow image"

// ---------------------------------------------------------------- Eq. (3)
float M(float t) { return 2.0 * abs(t - floor(t + 0.5)); }

// ---------------------------------------------------------------- Eq. (2)
float powerMean(float g[6], int n, float p, float mn, float mx) {
  float fn = float(n);
  if (abs(p) < 1e-3) {                       // H_0, the geometric mean
    if (mn <= 0.0) return 0.0;               // a zero input with p <= 0 gives 0
    float l = 0.0;
    for (int i = 0; i < 6; i++) { if (i >= n) break; l += log(g[i]); }
    return exp(l / fn);
  }
  if (p < 0.0) {
    if (mn <= 0.0) return 0.0;               // a zero input with p <= 0 gives 0
    float acc = 0.0;                          // every term in (0, 1]; the min term is 1
    for (int i = 0; i < 6; i++) { if (i >= n) break; acc += pow(g[i] / mn, p); }
    return mn * pow(acc / fn, 1.0 / p);
  }
  if (mx <= 0.0) return 0.0;
  float acc = 0.0;                            // every term in [0, 1]; the max term is 1
  for (int i = 0; i < 6; i++) {
    if (i >= n) break;
    float r = g[i] / mx;
    acc += r > 0.0 ? pow(r, p) : 0.0;
  }
  return mx * pow(acc / fn, 1.0 / p);
}

// dial position -> exponent p (finite part of the dial)
float pOf(float s) {
  float a = min(abs(s), 99.0);
  float p;
  if (a >= 90.0) {
    p = mix(24.0, 64.0, (a - 90.0) / 9.0);
  } else {
    float k = floor(a / 10.0);
    float u = (a - 10.0 * k) / 10.0;
    // 0, .5, 1, 2, 3, 4, 6, 8, 12, 24
    float lo = k < 1.0 ? 0.0 : k < 2.0 ? 0.5 : k < 3.0 ? 1.0 : k < 4.0 ? 2.0 : k < 5.0 ? 3.0
             : k < 6.0 ? 4.0 : k < 7.0 ? 6.0 : k < 8.0 ? 8.0 : 12.0;
    float hi = k < 1.0 ? 0.5 : k < 2.0 ? 1.0 : k < 3.0 ? 2.0 : k < 4.0 ? 3.0 : k < 5.0 ? 4.0
             : k < 6.0 ? 6.0 : k < 7.0 ? 8.0 : k < 8.0 ? 12.0 : 24.0;
    p = mix(lo, hi, u);
  }
  return s < 0.0 ? -p : p;
}

float holder(float g[6], int n, float s) {
  float mn = g[0], mx = g[0];
  for (int i = 1; i < 6; i++) { if (i >= n) break; mn = min(mn, g[i]); mx = max(mx, g[i]); }
  if (s >= 100.0)  return mx;                                   // p -> +inf
  if (s <= -100.0) return mn;                                   // p -> -inf
  if (s > 99.0)  return mix(powerMean(g, n, 64.0, mn, mx), mx, s - 99.0);
  if (s < -99.0) return mix(powerMean(g, n, -64.0, mn, mx), mn, -99.0 - s);
  return powerMean(g, n, pOf(s), mn, mx);
}

// ---------------------------------------------------------------- the still, placed like object-fit: cover
vec2 coverScale() {                                             // CSS px per texel, and offset
  return vec2(max(uStage.z / uImgSize.x, uStage.w / uImgSize.y));
}
vec2 imageUv(vec2 pTL) {
  float k = coverScale().x;
  vec2 D = uImgSize * k;
  vec2 c = uStage.xy + 0.5 * uStage.zw;
  vec2 off = clamp(c - uFocus * D, uStage.xy + uStage.zw - D, uStage.xy);
  return (pTL - off) / D;
}

vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c)   { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

// guide for Eq. (5): mean of R, G, B at a smoothed level
float guide(vec2 pTL, float lod) {
  return dot(textureLod(uImg, imageUv(pTL), lod).rgb, vec3(1.0 / 3.0));
}

void main() {
  vec2 pTL = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uDpr;   // CSS px, top-left origin
  vec2 centre = uStage.xy + 0.5 * uStage.zw;                          // reference point p
  vec2 x = vec2(pTL.x - centre.x, centre.y - pTL.y);                  // y up

  vec2 uv = imageUv(pTL);
  vec3 still = texture(uImg, uv).rgb;
  float f = uConst >= 0.0 ? uConst : dot(still, vec3(0.33, 0.33, 0.34));
  if (uConst < 0.0 && uInvert > 0.5) f = 1.0 - f;

  // orientation theta_0
  float theta0 = uTheta;
  if (uFollow == 1) {
    float R = 2.0 * uT;                                               // sampling radius, CSS px
    float lod = log2(max(1.0, 0.5 * R / coverScale().x)) + 1.5;
    float best = -1.0;
    float psi = 0.0;
    for (int k = 0; k < K; k++) {
      float phi = 2.0 * PI * float(k) / float(K);
      vec2 v = vec2(cos(phi), -sin(phi));                             // v_k in top-left px
      float C = guide(pTL - 0.1 * R * v, lod) - guide(pTL + R * v, lod);
      if (abs(C) > best) { best = abs(C); psi = phi; }                // first maximum kept
    }
    theta0 = psi + uTheta;
  }

  // Eq. (3): the N pencil functions
  float g[6];
  float step_ = PI / float(uN);
  for (int i = 0; i < 6; i++) {
    float th = theta0 + float(i) * step_;
    g[i] = i < uN ? M(dot(vec2(cos(th), sin(th)), x) / uT) : 0.0;
  }

  // the exponent, with the pointer lens
  float s = uS;
  if (uLensAmt > 0.0) {
    float d = distance(pTL, uLens.xy);
    float w = uLensAmt * (1.0 - smoothstep(0.3 * uLens.z, uLens.z, d));
    s = mix(uS, uLensS, w);
  }

  // Eq. (2), then Eq. (1) with the threshold scale A
  float H = holder(g, uN, s);
  float h = f - 0.5 * uA * H;                                         // ink where h <= 0

  float paper;
  if (uAA > 0.5) {
    float w = max(fwidth(h), 1e-5);
    paper = clamp(0.5 + h / w, 0.0, 1.0);
  } else {
    paper = h > 0.0 ? 1.0 : 0.0;
  }

  vec3 col = toSrgb(mix(uInk, uPaper, paper));
  if (pTL.x < uSplit) col = still;                                    // the original, for comparison
  fragColor = vec4(col, 1.0);
}
