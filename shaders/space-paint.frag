#version 300 es
// space-paint.frag: the pointer trail on space/index.html.
// One ping-pong step of a small paint simulation, after atlas shader 3:
// the pointer draws a capsule from its last position to its new one; inside
// it the pointer velocity is written into rg (stored around .5) and a weight
// into ba; every frame the texture advects itself along a blurred copy of its
// own velocity, gets a little curl noise, and fades by the dissipation rates.
// The main shader reads the blurred result to bend the picture a few pixels.
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uLow;        // blurred previous state (space-blur.frag)
uniform sampler2D uPrev;       // previous state
uniform vec2  uTexel;          // 1 / sim size
uniform vec4  uFrom;           // xy px in sim space, z radius px, w weight
uniform vec4  uTo;
uniform vec2  uVelIn;          // pointer velocity to write
uniform float uPush;           // self-advection strength, texels
uniform vec3  uDiss;           // dissipation: x velocity, y and z weights
uniform float uCurlScale;
uniform float uCurlStrength;
uniform float uMinDecay;       // forces fading on 8-bit targets

vec2 sdSegment(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return vec2(length(pa - ba * h), h);
}
vec2 hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy) * 2.0 - 1.0;
}
vec3 noised(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  vec2 ga = hash(i), gb = hash(i + vec2(1.0, 0.0)), gc = hash(i + vec2(0.0, 1.0)), gd = hash(i + vec2(1.0, 1.0));
  float va = dot(ga, f), vb = dot(gb, f - vec2(1.0, 0.0)), vc = dot(gc, f - vec2(0.0, 1.0)), vd = dot(gd, f - vec2(1.0, 1.0));
  return vec3(va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * (va - vb - vc + vd),
              ga + u.x * (gb - ga) + u.y * (gc - ga) + u.x * u.y * (ga - gb - gc + gd) + du * (u.yx * (va - vb - vc + vd) + vec2(vb, vc) - va));
}

void main() {
  vec2 res = sdSegment(gl_FragCoord.xy, uFrom.xy, uTo.xy);
  vec2 rw = mix(uFrom.zw, uTo.zw, res.y);
  float d = 1.0 - smoothstep(-0.01, max(rw.x, 0.001), res.x);
  if (rw.x <= 0.0) d = 0.0;

  vec4 low = texture(uLow, vUv);
  vec2 velInv = (0.5 - low.xy) * uPush;
  vec3 n3 = noised(gl_FragCoord.xy * uCurlScale * (1.0 - low.xy));
  vec2 n = noised(gl_FragCoord.xy * uCurlScale * (2.0 - low.xy * (0.5 + n3.x) + n3.yz * 0.1)).yz;
  velInv += n * (low.z + low.w) * uCurlStrength;

  vec4 data = texture(uPrev, vUv + velInv * uTexel);
  data.xy -= 0.5;
  vec4 delta = (uDiss.xxyz - 1.0) * data;
  // as atlas: weights always fade by at least .004 a frame
  delta.zw = sign(delta.zw) * max(vec2(0.004), abs(delta.zw));
  // on 8-bit targets a small velocity decay rounds to nothing: fade by at least
  // uMinDecay, and snap to rest below it (uMinDecay is 0 on float targets)
  if (uMinDecay > 0.0) {
    vec2 big = step(vec2(uMinDecay), abs(data.xy));
    delta.xy = big * sign(delta.xy) * max(vec2(uMinDecay), abs(delta.xy)) - (1.0 - big) * data.xy;
  }
  delta += vec4(uVelIn * d, rw.yy * d);
  data += delta;
  data.xy += 0.5;
  fragColor = clamp(data, 0.0, 1.0);
}
