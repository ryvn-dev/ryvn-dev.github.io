#version 300 es
// space-scene.frag: the one picture on space/index.html.
//
// Concept page. The stills are generated images (scene 01 also has a generated 5 s loop,
// which space.js uploads into uTexA once it has crossfaded in over the still through uTexV,
// and dissolves across its loop point the same way);
// this shader only adds what a still cannot do: drifting ground mist, a breathing sun, film grain,
// a few pixels of pointer parallax, a pointer trail, scroll-velocity
// stretch, the iris cut from one still into the next, and the ending, where
// the sun blooms into the colour of the page's closing section.
//
// The iris opens on something that is in the shot we leave (space.js picks the point):
// it starts as a small round disc of light with a warm rim, and the next still shows
// through it, scaled and placed so its own circle (ripple, visor, porthole) is concentric
// with the opening; space.js then slides that still to its own framing as the iris fills.
//
// Techniques borrowed from two production sites (read from their source):
//   cover fit (aspectCover) and the noisy progress front ........ artefakt shader 13
//   velocity + zoom blur along uVel, 12 taps, w = 1 - |t| * 1.2 ... artefakt shader 18
//   depth fog curve 1 - .6 * pow(fogT, 1.4), mip blur by depth .... artefakt shader 12
//   ambient glow sampled from the media (blur, .8 bright, 1.15 sat) artefakt DOM .t-amb
//   bicubic sampling, sRGB transfer functions .................... atlas shader 16/17
//   golden-angle disc blur ...................................... atlas shader 13
//   grade, aspect vignette, hash13 / 255 dither .................. atlas shader 14
// The ground mist is worked out at low resolution by space-mist.frag (gradient noise from
// atlas shader 3, fog curve from artefakt shader 12); this shader colours it and adds it.
// The pointer trail texture is made by space-paint.frag and space-blur.frag (atlas 3 and 5).

precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec2  uRes;          // drawing buffer, px
uniform float uTime;         // seconds since start
uniform float uGrainSeed;    // steps 24 times a second, like film
uniform float uScale;        // drawing-buffer px per CSS px at 900 px tall (px sizes scale with it)
uniform vec2  uPointer;      // smoothed pointer, -1..1, y up
uniform vec2  uVel;          // scroll stretch, screen uv (y down)
uniform float uZoomBlur;     // iris zoom blur
uniform float uFade;         // 0 black .. 1 picture

uniform sampler2D uTexA;     // current still (sRGB texture, sampled linear)
uniform sampler2D uTexB;     // next still
uniform sampler2D uPaint;    // blurred pointer trail: rg = velocity around .5, b = amount
uniform sampler2D uMist;     // mist thickness from space-mist.frag: r current still, g next
uniform sampler2D uTexV;     // scene 01's clip, while it crossfades in over uTexA (the still, or its own held last frame)
uniform float uVidMix;       // that crossfade, 0..1 (0 when there is none: uTexA alone)

// per still: index 0 = current, 1 = next
uniform vec4 uCover[2];      // image uv = screen uv (y down) * xy + zw
uniform vec2 uTexSize[2];    // px
uniform vec4 uSun[2];        // xy sun (image uv), z glow, w mist warmth
uniform vec4 uGround[2];     // x horizon (image v), y mist amount, z near parallax, w far parallax
uniform vec4 uHint[6];       // depth hints, three per still: xy centre (image uv), zw radii
uniform vec3 uHintDepth[2];  // their depths (negative = unused)

// iris
uniform vec4  uIris;         // xy centre (px, y up), z radius px, w light (1 = the opening is only light)
uniform float uIrisP;        // 0..1
uniform float uIrisRim;      // rim strength
uniform vec3  uMapA;         // screen uv -> the outgoing still's own screen uv: s * x + yz (its push-in)
uniform vec3  uMapB;         // the same for the incoming still (its scale and slide)

// ending
uniform vec3  uBloom;        // xy centre (px, y up), z amount 0..1
uniform vec3  uPaper;        // the closing section's ground, linear

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

// ------------------------------------------------------------ colour (atlas 16/17)
vec3 toLinear(vec3 c) {
  return mix(pow(c * 0.9478672986 + 0.0521327014, vec3(2.4)), c * 0.0773993808, vec3(lessThanEqual(c, vec3(0.04045))));
}
vec3 toSRGB(vec3 c) {
  return mix(pow(c, vec3(0.41666)) * 1.055 - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308))));
}

// ------------------------------------------------------------ hashes and noise
float hash13(vec3 p3) {                 // atlas 14
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {                  // value noise (artefakt 13 shape, fract hash)
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash13(vec3(i, 1.0)), b = hash13(vec3(i + vec2(1.0, 0.0), 1.0));
  float c = hash13(vec3(i + vec2(0.0, 1.0), 1.0)), d = hash13(vec3(i + vec2(1.0, 1.0), 1.0));
  return mix(a, b, u.x) + (c - a) * u.y * (1.0 - u.x) + (d - b) * u.x * u.y;
}

// ------------------------------------------------------------ sampling
vec4 cubicW(float v) {                  // atlas 16
  vec4 n = vec4(1.0, 2.0, 3.0, 4.0) - v;
  vec4 s = n * n * n;
  float x = s.x, y = s.y - 4.0 * s.x, z = s.z - 4.0 * s.y + 6.0 * s.x;
  return vec4(x, y, z, 6.0 - x - y - z);
}
vec3 bicubic(sampler2D t, vec2 uv, vec2 size, float lod) {
  vec2 inv = 1.0 / size;
  uv = uv * size - 0.5;
  vec2 f = fract(uv); uv -= f;
  vec4 xc = cubicW(f.x), yc = cubicW(f.y);
  vec4 c = uv.xxyy + vec2(-0.5, 1.5).xyxy;
  vec4 s = vec4(xc.xz + xc.yw, yc.xz + yc.yw);
  vec4 o = (c + vec4(xc.yw, yc.yw) / s) * inv.xxyy;
  vec3 s0 = textureLod(t, o.xz, lod).rgb, s1 = textureLod(t, o.yz, lod).rgb;
  vec3 s2 = textureLod(t, o.xw, lod).rgb, s3 = textureLod(t, o.yw, lod).rgb;
  float sx = s.x / (s.x + s.y), sy = s.z / (s.z + s.w);
  return mix(mix(s3, s2, sx), mix(s1, s0, sx), sy);
}
// golden-angle disc blur, atlas 13 (8 taps, rotated per pixel)
vec3 discBlur(sampler2D t, vec2 uv, vec2 radiusUv, float n, float lod) {
  const float G = 2.39996323;
  mat2 rot = mat2(cos(G), sin(G), -sin(G), cos(G));
  float a0 = n * 6.28318530718;
  vec2 d = vec2(cos(a0), sin(a0));
  vec3 c = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    float r = sqrt(float(i + 1)) / sqrt(8.0);
    c += textureLod(t, uv + d * r * radiusUv, lod).rgb;
    d = rot * d;
  }
  return c / 8.0;
}

// ------------------------------------------------------------ depth ramp per still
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

// ------------------------------------------------------------ ground mist colour
// lit from behind: bright and warm towards the sun, cold and dim away from it
vec3 mistColor(int i, vec2 iuv, float aspect) {
  vec2 ds = (iuv - uSun[i].xy) * vec2(aspect, 1.0) * vec2(0.85, 2.6);
  float toward = exp(-length(ds) * 3.2);
  return mix(vec3(0.020, 0.030, 0.042), vec3(0.55, 0.22, 0.07), toward * uSun[i].w);
}

// ------------------------------------------------------------ one still, alive
// s is this still's own screen uv (after uMapA / uMapB); inv is that map's scale, so k below
// is image uv per screen uv as the still is actually shown
vec3 shot(sampler2D tex, int i, vec2 s, vec2 cs, vec2 trail, float blurPx, float mistAmt, float inv) {
  vec4 cov = uCover[i];
  vec2 k = cov.xy * inv;
  vec2 size = uTexSize[i];
  float aspect = size.x / size.y;
  vec2 iuv = s * cov.xy + cov.zw;

  // pointer parallax: a few px, near ground moves most, sky hardly at all
  float depth = depthAt(i, iuv);
  float amt = mix(uGround[i].w, uGround[i].z, depth);
  vec2 par = uPointer * vec2(-1.0, 1.0) * amt * vec2(uRes.y / uRes.x, 1.0);
  iuv += par * k;
  // pointer trail distortion (atlas fluid feel), scaled by depth a little
  iuv += trail * k * (0.6 + 0.4 * depth);

  // base picture: bicubic when still, velocity / zoom blur when moving (artefakt 18).
  // Mip level by hand: this runs inside per-pixel branches, where texture() cannot know it.
  vec2 duv = k / uRes;                                        // image uv per drawing-buffer px
  float lod = max(0.0, log2(max(duv.y * size.y, 1e-4)));
  vec3 col;
  vec2 dirS = uVel + (s - cs) * uZoomBlur;
  if (blurPx > 0.5) {
    col = discBlur(tex, iuv, vec2(blurPx / uRes.x, blurPx / uRes.y) * k, hash13(vec3(gl_FragCoord.xy, 7.0)), lod + clamp(log2(blurPx * 0.5), 0.0, 3.0));
  } else if (dot(dirS, dirS) < 1e-8) {
    col = bicubic(tex, iuv, size, lod);
  } else {
    vec2 dir = dirS * k;
    vec3 acc = vec3(0.0); float ws = 0.0;
    for (int k = 0; k < 12; k++) {
      float tt = float(k) / 11.0 - 0.5;
      float w = 1.0 - abs(tt) * 1.2;
      acc += textureLod(tex, iuv + dir * tt, lod).rgb * w; ws += w;
    }
    col = acc / ws;
  }

  // halation: film lets bright highlights bleed red-orange into their surroundings
  vec3 hl = textureLod(tex, iuv, max(3.6, lod + 1.0)).rgb;
  col += max(hl - 0.22, 0.0) * vec3(0.55, 0.22, 0.10) * 0.55;

  // ground mist (thickness from space-mist.frag)
  col += mistColor(i, iuv, aspect) * mistAmt;

  // the sun breathes: a slow uneven swell of its glow
  vec4 sun = uSun[i];
  if (sun.z > 0.0) {
    vec2 d = (iuv - sun.xy) * vec2(aspect, 1.0);
    float r = length(d);
    float breathe = 0.78 + 0.22 * (0.62 * sin(uTime * 0.55) + 0.38 * sin(uTime * 1.37 + 1.7));
    float core = exp(-r * 30.0);
    float halo = exp(-r * 7.5);
    float streak = exp(-abs(d.y) * 190.0) * exp(-abs(d.x) * 4.2);
    vec3 sunCol = vec3(1.0, 0.46, 0.16);
    col += sunCol * (core * 0.2 + halo * 0.085 + streak * 0.04) * breathe * sun.z;
  }
  return col;
}

void main() {
  vec2 s = vec2(vUv.x, 1.0 - vUv.y);          // screen uv, y down
  vec2 px = vUv * uRes;                        // px, y up

  // pointer trail (paint sim is in GL orientation: flip y for screen uv)
  vec4 paint = texture(uPaint, vUv);
  vec2 trail = (paint.rg - 0.5) * vec2(1.0, -1.0) * 0.045 * clamp(paint.b * 1.6, 0.0, 1.0);
  vec2 mistAB = texture(uMist, vUv).rg;

  vec2 cpx = uIris.xy;
  vec2 cs = vec2(cpx.x / uRes.x, 1.0 - cpx.y / uRes.y);
  vec2 sA = s * uMapA.x + uMapA.yz;
  vec3 col;

  if (uIrisP <= 0.0) {
    col = shot(uTexA, 0, sA, cs, trail, 0.0, mistAB.x, uMapA.x);
    if (uVidMix > 0.0) col = mix(col, shot(uTexV, 0, sA, cs, trail, 0.0, mistAB.x, uMapA.x), uVidMix);
  } else {
    vec2 sB = s * uMapB.x + uMapB.yz;
    vec2 q = px - cpx;
    float d = max(length(q), 1e-3);
    float R = uIris.z;                         // radius, px
    float light = uIris.w;
    vec2 nrm = q / d;                          // outward normal, y up
    // irregular front, calmer as it opens (artefakt 13 revealMask idea); noise on the unit
    // circle so it closes on itself without a seam
    float wob = (vnoise(nrm * 1.8 + vec2(uTime * 0.25, 3.0)) - 0.5) * min(R, 400.0 * uScale) * 0.03 * (1.0 - uIrisP);
    float e = d - R - wob;                     // distance to the edge, px, < 0 inside
    // soft while it is still a disc of light, a clean edge once the picture shows through
    float aa = 0.8 * uScale + light * R * 0.35;
    float inside = 1.0 - smoothstep(-aa, aa, e);

    float bw = 4.0 * uScale + R * 0.06;        // refraction band, px
    float band = exp(-(e * e) / (bw * bw)) * (1.0 - light);
    vec2 refr = vec2(nrm.x, -nrm.y) * band * (bw / uRes.y) * 0.9;

    // light from the next still (artefakt .t-amb): what is just inside the opening, on this
    // pixel's side of it, spills out round it and lights the rim
    vec2 edge = cpx + nrm * R * 0.8;
    vec2 sE = vec2(edge.x / uRes.x, 1.0 - edge.y / uRes.y);
    vec2 iuvBe = (sE * uMapB.x + uMapB.yz) * uCover[1].xy + uCover[1].zw;
    vec3 amb = textureLod(uTexB, iuvBe, 6.5).rgb * 0.8;
    amb = mix(vec3(dot(amb, LUMA)), amb, 1.15);
    vec2 iuvA = sA * uCover[0].xy + uCover[0].zw;
    float sceneLum = dot(amb + textureLod(uTexA, iuvA, 5.0).rgb, LUMA);

    vec3 a = vec3(0.0), b = vec3(0.0);
    if (inside < 0.999) {
      // the frame we leave goes out of focus and darkens as it is pushed through (a focus pull),
      // so the opening reads as the next shot arriving, not as a thing inside this one
      float defocus = smoothstep(0.10, 0.5, uIrisP) * 5.0 * uScale;
      float blur = max(band * min(bw * 0.6, 14.0 * uScale), defocus);
      a = shot(uTexA, 0, sA - refr, cs, trail, blur, mistAB.x, uMapA.x);
      if (uVidMix > 0.0) a = mix(a, shot(uTexV, 0, sA - refr, cs, trail, blur, mistAB.x, uMapA.x), uVidMix);
      a *=mix(1.0, 0.5, smoothstep(0.12, 0.7, uIrisP));
      a += amb * 0.75 * exp(-max(e, 0.0) / (R * 0.5 + 30.0 * uScale)) * smoothstep(0.05, 0.25, uIrisP) * 0.55;
    }
    if (inside > 0.001) {
      b = shot(uTexB, 1, sB + refr * 0.6 * uMapB.x, cs, trail, 0.0, mistAB.y, uMapB.x);
      // at first the opening is only light (a white-hot middle, warm towards its edge);
      // the picture comes through it over-exposed and settles, like an eye adjusting
      vec3 hot = mix(vec3(1.0, 0.50, 0.20) * 1.3, vec3(1.7, 1.45, 1.15), smoothstep(1.0, 0.15, d / max(R, 1.0)));
      b = mix(b * (1.0 + 7.0 * light), hot, light * light);
    }
    col = mix(a, b, inside);

    // while it is a disc of light it glows into the shot round it, with a faint flat streak
    // (the breathing sun's streak, stretched)
    float glow = exp(-max(e, 0.0) / (R * 0.9 + 14.0 * uScale));
    float streak = exp(-abs(q.y) / (1.6 * uScale + R * 0.05)) * exp(-abs(q.x) / (R * 5.0 + 90.0 * uScale));
    col += vec3(1.0, 0.55, 0.24) * light * (glow * 0.9 + streak * 0.35);

    // thin warm rim, faintly split (deeper inside, paler outside), brighter where the scene is bright,
    // so it reads as light caught on an edge rather than a drawn line
    float rw = 0.8 * uScale + R * 0.002;
    float rim = exp(-(e * e) / (rw * rw));
    float lit = clamp(0.35 + sceneLum * 2.6, 0.35, 1.3);
    vec3 rimCol = mix(vec3(1.0, 0.60, 0.30), vec3(1.0, 0.84, 0.66), smoothstep(-rw * 2.0, rw * 2.0, e));
    col += rimCol * rim * uIrisRim * 0.8 * lit;
    col += vec3(1.0, 0.80, 0.60) * band * uIrisRim * 0.03 * lit;
  }

  // ------------------------------------------------------------ grade (atlas 14)
  float aspectS = uRes.x / uRes.y;
  // lifted, slightly blue blacks like a print
  col = col * 0.985 + vec3(0.0016, 0.0022, 0.0030);
  // vignette: dist = length((uv - .5) * aspect) * 2
  float vd = length((vUv - 0.5) * vec2(1.0, 1.0 / min(aspectS, 1.6) * 0.9)) * 2.0;
  float eB = uBloom.z;                                     // the ending (below) lifts the vignette
  col *= mix(1.0, 0.42, smoothstep(0.75, 1.75, vd) * (1.0 - smoothstep(0.0, 0.6, eB)));

  // ------------------------------------------------------------ the ending
  // the sun on the limb swells: its halo widens and brightens and the exposure climbs, light
  // that is too bright burns to white as on film, and the frame settles on exactly the
  // closing section's ground, nearest the sun first
  if (eB > 0.0) {
    float db = length(px - uBloom.xy) / uRes.y;           // screen heights from the sun
    float r1 = 0.025 + 0.55 * eB * eB;
    col += vec3(1.0, 0.56, 0.26) * exp(-db / r1) * (2.5 * eB + 6.0 * eB * eB);
    col *= 1.0 + 5.0 * eB * eB;
    float l = dot(col, LUMA);
    col = mix(col, vec3(l), smoothstep(0.6, 2.4, l));
    float wm = max(smoothstep(0.35, 0.95, eB + 0.3 * (0.5 - db)), smoothstep(0.82, 1.0, eB));
    col = mix(min(col, vec3(1.4)), uPaper, wm);
  }
  float filmK = 1.0 - smoothstep(0.5, 0.95, eB);          // no grain or flicker on the paper

  vec3 c = toSRGB(max(col, 0.0));
  // grain: soft clumps plus fine speckle, strongest in the mid tones, new 24 times a second
  float lum = dot(c, LUMA);
  vec2 gp = px / max(uScale, 1.0);
  float g = (vnoise(gp * 0.72 + uGrainSeed * vec2(37.1, 91.7)) - 0.5) * 1.35
          + (hash13(vec3(px, uGrainSeed)) - 0.5) * 0.75;
  c += g * (0.024 + 0.045 * lum * (1.0 - lum) * 2.0) * filmK;
  // exposure flicker, half a percent
  c *= 1.0 + (hash13(vec3(uGrainSeed, 3.1, 7.7)) - 0.5) * 0.01 * filmK;
  // dither (atlas 14)
  c += (hash13(vec3(px, uGrainSeed + 19.0)) - 0.5) / 255.0;
  fragColor = vec4(clamp(c, 0.0, 1.0) * uFade, 1.0);
}
