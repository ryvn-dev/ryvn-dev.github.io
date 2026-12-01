#version 300 es
// space-mist.frag: the drifting ground mist on space/index.html, worked out at a third
// of the screen's resolution (mist has no fine detail, and this is the costly part).
// Writes how thick the mist is for the current still (r) and the next one (g);
// space-scene.frag colours it (warm towards the sun, cold away) and adds it.
//
// The mist is noise laid on the ground plane: each pixel below the horizon is projected
// to a distance z on the ground, so the sheets shrink and crowd towards the horizon and
// drift towards the camera. Far away, and wherever the noise would change faster than a
// pixel can show, the sheets merge into an even haze (artefakt shader 12's fog curve,
// 1 - .6 * pow(fogT, 1.4)). Gradient noise is the value part of atlas shader 3's noised().
// The pointer trail (space-paint.frag) pushes the mist about as it bends the picture.
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec2  uMainRes;      // the main drawing buffer, px (for the pixel footprint)
uniform float uTime;
uniform sampler2D uPaint;
uniform vec4  uCover[2];     // as space-scene.frag
uniform vec2  uTexSize[2];
uniform vec4  uGround[2];    // x horizon (image v), y mist amount
uniform vec4  uHint[6];
uniform vec3  uHintDepth[2];
uniform vec3  uMapA;         // screen uv -> each still's own screen uv: s * x + yz (as space-scene.frag)
uniform vec3  uMapB;
uniform float uIrisP;

vec2 hash22(vec2 p) {                   // atlas 3
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy) * 2.0 - 1.0;
}
float gnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float va = dot(hash22(i), f);
  float vb = dot(hash22(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0));
  float vc = dot(hash22(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0));
  float vd = dot(hash22(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0));
  return va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * (va - vb - vc + vd);
}
const mat2 ROT = mat2(0.8, -0.6, 0.6, 0.8);
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int k = 0; k < 4; k++) { s += a * gnoise(p); p = ROT * p * 2.03 + 11.7; a *= 0.5; }
  return s;                             // about -0.6 .. 0.6
}
float fbm2(vec2 p) {                    // two octaves, for the domain warp
  return 0.5 * gnoise(p) + 0.25 * gnoise(ROT * p * 2.03 + 11.7);
}

// sky far (0), ground runs from the horizon (0) to the bottom edge (1); hints override
float rampAt(int i, vec2 iuv) {
  float hz = uGround[i].x;
  return pow(clamp((iuv.y - hz) / max(1.0 - hz, 0.05), 0.0, 1.0), 0.8);
}
float depthAt(int i, vec2 iuv) {
  float d = rampAt(i, iuv);
  vec3 hd = uHintDepth[i];
  for (int k = 0; k < 3; k++) {
    float hk = k == 0 ? hd.x : (k == 1 ? hd.y : hd.z);
    if (hk < 0.0) continue;
    vec4 h = uHint[i * 3 + k];
    float m = 1.0 - smoothstep(0.55, 1.0, length((iuv - h.xy) / h.zw));
    d = mix(d, hk, m);
  }
  return d;
}

float mist(int i, vec2 s, vec2 trail, float inv) {
  float amount = uGround[i].y;
  if (amount <= 0.0) return 0.0;
  vec4 cov = uCover[i];
  vec2 iuv = s * cov.xy + cov.zw + trail * cov.xy * inv * 1.5;
  float hz = uGround[i].x;
  float below = iuv.y - hz;
  float band = smoothstep(-0.07, 0.015, below) * mix(1.0, 0.45, smoothstep(0.06, 0.42, below));
  if (band <= 0.001) return 0.0;
  float aspect = uTexSize[i].x / uTexSize[i].y;
  vec2 duv = cov.xy * inv / uMainRes;                     // image uv per main-buffer px, as shown

  float zb = max(below + 0.02, 0.012);
  float z = 0.16 / zb;                                    // distance into the scene
  vec2 g = vec2((iuv.x - 0.5) * aspect * z, z);
  float t = uTime;
  vec2 wind = vec2(-0.045, -0.11) * t;                    // across and toward the camera
  vec2 q = vec2(g.x * 0.42, g.y * 1.15) + wind;
  vec2 warp = vec2(fbm2(q * 0.7 + vec2(0.0, t * 0.03)), fbm2(q * 0.7 + vec2(5.2, 1.3)));
  float n = fbm(q + warp * 1.4 + vec2(t * 0.02, 0.0));
  float sheet = smoothstep(-0.12, 0.42, n);
  float fqy = 1.15 * (below + 0.02 > 0.012 ? 0.16 / (zb * zb) : 0.0) * duv.y;
  float fqx = 0.42 * aspect * z * duv.x;
  float fogT = max(smoothstep(4.0, 18.0, z), smoothstep(0.03, 0.12, max(fqx, fqy)));
  fogT = max(fogT, 1.0 - smoothstep(-0.03, 0.0, below));
  float dens = mix(sheet, 0.55, fogT) * (1.0 - 0.6 * pow(fogT, 1.4) * 0.5);

  // behind anything that stands nearer than the ground it lies on (the depth hints)
  float occl = 1.0 - smoothstep(0.03, 0.14, depthAt(i, iuv) - rampAt(i, iuv));
  return dens * band * amount * occl;
}

void main() {
  vec2 s = vec2(vUv.x, 1.0 - vUv.y);
  vec4 paint = texture(uPaint, vUv);
  vec2 trail = (paint.rg - 0.5) * vec2(1.0, -1.0) * 0.045 * clamp(paint.b * 1.6, 0.0, 1.0);
  float a = mist(0, s * uMapA.x + uMapA.yz, trail, uMapA.x);
  float b = uIrisP > 0.0 ? mist(1, s * uMapB.x + uMapB.yz, trail, uMapB.x) : 0.0;
  fragColor = vec4(a, b, 0.0, 1.0);
}
