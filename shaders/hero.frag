#version 300 es
// ---------------------------------------------------------------------------
//  hero.frag: the glass picture, shown as a still frame on the graphics page.
//
//  A block of flint glass stands in a gallery, in front of a wall painting.
//  No meshes, no textures, no libraries: one fragment shader, per pixel.
//
//  The room (floor and wall) is intersected analytically. The painting is
//  a handful of 2D distance functions on the wall, so its edges are
//  filtered against the pixel footprint (analytic anti-aliasing) instead of
//  being supersampled; that also holds where it is seen through the glass.
//
//  The glass is a signed distance function (SDF): a slab whose back-right
//  edge is a quarter cylinder and whose front-left edge is cut at 45
//  degrees, so one solid has flat faces (a clean, shifted image), a prism
//  (the chamfer) and a lens (the round shoulder).
//
//  Pixels that see the glass ......................................... glass()
//    sphere-trace to the surface; Schlick Fresnel reflection of the room
//    and of a studio softbox that follows the key light
//    refract in, trace the interior with the SDF to the far face,
//    refract out; the internal reflection there is traced too, with
//    total internal reflection ...................................... inside()
//    dispersion: six wavelengths with a Cauchy index (flint-like),
//    weighted back to RGB; the far-face crossing for each wavelength is
//    found on the tangent plane of the traced one (first order)
//    Beer-Lambert absorption along the path inside
//  Room ............................................................ light()
//    a distant key light that follows the pointer and the page scroll
//    (both eased in hero.js), shaped into a soft spot: the room falls to dark
//    shadow of the glass: soft penumbra from the SDF; light through the
//    flat body is thinned and absorbed, with a dark rim; light through the
//    round shoulder is focused by a thin-lens model per colour channel.
//    This caustic is an APPROXIMATION, not a photon simulation . glassShadow()
//    occlusion: analytic in the wall-floor corner, SDF taps at the glass foot
//  Khronos PBR Neutral tone map, exact sRGB encode, paper grain, TPDF dither.
//  Every loop has a compile-time bound; see the budget below.
// ---------------------------------------------------------------------------
precision highp float;
precision highp int;

uniform vec2  u_res;     // drawing buffer, px
uniform float u_time;    // seconds; frozen while paused
uniform vec2  u_ptr;     // eased pointer in [-1,1]^2, y up (rests at 0.35, 0.2)
uniform vec2  u_center;  // px where the composition is centred (layout aware)
uniform float u_fit;     // px per unit of image plane at the focal distance
uniform int   u_spp;     // 1: one sample, three on glass edges; 2: two on glass, four on its edges; 4: four
uniform int   u_debug;   // 1 = heat map of SDF evaluations instead of colour
uniform float u_scroll;  // 0 at the top of the page, 1 once the hero has scrolled away (eased)

out vec4 fragColor;

// ---- budget. SDF evaluations per sample, worst case:
//      MARCH 48 + normal 4 + INNER 24 + normal 4 + INNER 24 + normal 4
//      + SHADOW 24 + AO 4, plus 1 to land on the surface = 137 (the floor
//      under the glass costs less: 48 + 2 x (24 + 4) = 104). Pixels away from
//      the glass take one sample;
//      glass pixels take at most four (u_spp 2) or three (u_spp 1).
const int MARCH_STEPS  = 48;   // camera ray, only inside the glass's bounding box
const int INNER_STEPS  = 24;   // each path through the interior
const int SHADOW_STEPS = 24;   // shadow ray, only inside the padded box
const int AO_TAPS      = 4;
const int NWL          = 6;    // wavelengths
const float MAX_EVALS  = 548.0;   // 4 samples x (48 march + 4+1 surface + 2 x (24 + 4) interior + 24 shadow + 4 AO)

const float TAU    = 6.2831853;
const float FOCAL  = 3.2;      // focal length in units of u_fit: a long lens, calm perspective
const float PERIOD = 24.0;     // one slow turn of the glass, seconds
const vec2  RGSS4[4] = vec2[4](vec2(-0.125, -0.375), vec2(0.375, -0.125), vec2(-0.375, 0.125), vec2(0.125, 0.375));

// ---- room: floor y = 0, wall z = WALL_Z
const float WALL_Z = -1.45;

// ---- glass, metres, in its own frame: x across, y up, z through
const float G_W  = 0.45;       // half width
const float G_D  = 0.22;       // half thickness
const float G_RR = 0.36;       // radius of the quarter-round back-right edge: the lens
const float G_H  = 1.85;       // height
const float G_CH = 0.16;       // 45-degree chamfer on the front-left vertical edge: the prism
const float G_R  = 0.012;      // every other edge eased by this
const vec3  G_MIN = vec3(-G_W, 0.0, -G_D);
const vec3  G_MAX = vec3( G_W, G_H,  G_D);
const float N_MID = 1.5353;    // index at 545 nm; the traced path
const vec3  N_RGB   = vec3(1.5282, 1.5347, 1.5496);   // the same Cauchy law at 610, 550, 460 nm
const vec3  SIGMA = vec3(0.24, 0.15, 0.08);  // absorption per metre (cool, faint)
const float F0    = 0.045;     // normal-incidence reflectance of n ~ 1.53

// ---- light
const vec3  KEY_COL = vec3(1.00, 0.95, 0.88);
const float KEY_I   = 2.60;
const vec3  SKY     = vec3(0.82, 0.85, 0.90) * 0.060;
const vec3  GROUND  = vec3(0.90, 0.86, 0.80) * 0.040;
const vec3  WASH    = vec3(1.00, 0.97, 0.92) * 0.10;
const vec3  SPOT_AT = vec3(0.40, 1.00, -0.75);   const float SPOT_R = 1.75;   // the key's beam: axis point, radius
const float SHADOW_K = 14.0;

// per-frame state, set once in main()
vec2  gCs;                     // glass yaw (cos, sin)
vec3  gKeyDir;                 // towards the key light (distant)
float gPix;                    // radians per drawing-buffer pixel
float gN[NWL];                 // index per wavelength
vec3  gW[NWL];                 // RGB weight per wavelength, sums to 1 per channel
vec3  cWall, cFloor, cBlue, cRed, cLine, cOchre;
int   gEvals;
bool  gEdge;

// ---------------------------------------------------------------- utilities
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSRGB(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

// Khronos PBR Neutral tone map (Khronos Group, Apache-2.0): keeps flat
// saturated paint at its own hue instead of bending it like ACES.
vec3 toneMap(vec3 c) {
    const float start = 0.76, desat = 0.15;
    float x = min(c.r, min(c.g, c.b));
    float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
    c -= offset;
    float peak = max(c.r, max(c.g, c.b));
    if (peak < start) return c;
    const float d = 1.0 - start;
    float newPeak = 1.0 - d * d / (peak + d - start);
    c *= newPeak / peak;
    float g = 1.0 - 1.0 / (desat * (peak - newPeak) + 1.0);
    return mix(c, vec3(newPeak), g);
}

// hash without sine (after Dave Hoskins, MIT): stable across GPUs
float hash12(vec2 p) { vec3 q = fract(p.xyx * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
}

float schlick(float c) { return F0 + (1.0 - F0) * pow(1.0 - clamp(c, 0.0, 1.0), 5.0); }

// glass frame: yaw about +y around the origin
vec3 toLocal(vec3 v)  { return vec3(gCs.x * v.x - gCs.y * v.z, v.y, gCs.y * v.x + gCs.x * v.z); }
vec3 toWorld(vec3 v)  { return vec3(gCs.x * v.x + gCs.y * v.z, v.y, -gCs.y * v.x + gCs.x * v.z); }

vec2 boxHit(vec3 ro, vec3 rd, vec3 bmin, vec3 bmax) {
    vec3 s = vec3(greaterThanEqual(rd, vec3(0.0))) * 2.0 - 1.0;
    vec3 inv = s / max(abs(rd), vec3(1e-7));
    vec3 t0 = (bmin - ro) * inv, t1 = (bmax - ro) * inv;
    vec3 tn = min(t0, t1), tf = max(t0, t1);
    return vec2(max(max(tn.x, tn.y), tn.z), min(min(tf.x, tf.y), tf.z));
}

// ---------------------------------------------------------------- the glass
float sdBox2(vec2 p, vec2 b) { vec2 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0); }

// quarter plane x <= 0, y <= 0 grown by r: exact, a rounded corner of radius r at (-r, -r)
float sdCorner2(vec2 p, float r) { vec2 q = p + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
float smax(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return max(a, b) + h * h * k * 0.25; }

// plan view (x, z): a box with its back-right edge rounded by G_RR and its
// front-left edge cut at 45 degrees; shrunk by G_R, extruded to G_H and grown
// by G_R again, so every remaining edge is eased by the same small radius
float sdGlass(vec3 q) {
    gEvals++;
    const float w = G_W - G_R, d = G_D - G_R;
    float s = max(sdBox2(q.xz, vec2(w, d)), sdCorner2(vec2(q.x - w, -q.z - d), G_RR - G_R));
    s = smax(s, dot(q.xz, vec2(-0.70710678, 0.70710678)) - (w + d - G_CH) * 0.70710678, 0.02);
    vec2 e = vec2(s, abs(q.y - 0.5 * G_H) - (0.5 * G_H - G_R));
    return min(max(e.x, e.y), 0.0) + length(max(e, 0.0)) - G_R;
}

vec3 glassNormal(vec3 q) {                           // tetrahedral differences
    const vec2 k = vec2(1.0, -1.0);
    const float e = 0.0005;
    return normalize(k.xyy * sdGlass(q + k.xyy * e) + k.yyx * sdGlass(q + k.yyx * e) +
                     k.yxy * sdGlass(q + k.yxy * e) + k.xxx * sdGlass(q + k.xxx * e));
}

// march from just inside the surface to where the ray leaves the solid
float inside(vec3 o, vec3 d, out vec3 q) {
    float t = 0.004;
    for (int i = 0; i < INNER_STEPS; i++) {
        float h = -sdGlass(o + d * t);
        if (h < 0.0005) break;
        t += h;
    }
    q = o + d * t;
    return t;
}

// ---------------------------------------------------------------- the painting
float cover(float d, float fw) { return clamp(0.5 - d / fw, 0.0, 1.0); }

// albedo of the wall at wall coordinates w (metres), fw = pixel footprint there
vec3 paint(vec2 w, float fw) {
    vec3 c = cWall;
    c = mix(c, cBlue,  cover(sdBox2(w - vec2(0.525, 1.125), vec2(0.775, 1.125)), fw));        // field
    c = mix(c, cRed,   cover(max(length(w - vec2(0.43, 0.0)) - 0.60, -w.y), fw));              // half disc on the floor line
    c = mix(c, cLine, cover(sdBox2(w - vec2(-0.58, 1.125), vec2(0.011, 1.125)), fw));        // a line, full height
    c = mix(c, cOchre, cover(sdBox2(w - vec2(-0.11, 2.07), vec2(0.06)), fw));                 // small accent
    // roller texture in the paint, faded out before it could alias
    float n = vnoise(w * 26.0) - 0.5;
    return c * (1.0 + 0.045 * n * clamp(1.5 - fw * 40.0, 0.0, 1.0));
}

vec3 floorAlbedo(vec3 p) { return cFloor * (1.0 + 0.05 * (vnoise(p.xz * 2.2) - 0.5)); }

// the rest of the gallery, behind the camera: dark walls like this one, a tall
// window-like softbox at the key light's azimuth, and black cards at both
// sides, the photographer's trick that gives clear glass its dark edges
vec3 env(vec3 d) {
    vec3 c = mix(vec3(0.012, 0.012, 0.013), vec3(0.035, 0.035, 0.038), smoothstep(-0.40, 0.50, d.y));
    float az = atan(d.x, d.z);                       // 0 = towards the camera
    float tall = smoothstep(-0.45, -0.05, d.y) * smoothstep(0.95, 0.55, d.y);
    float key = atan(gKeyDir.x, gKeyDir.z);
    c += KEY_COL * 5.0 * tall * smoothstep(0.12, 0.05, abs(az - key));          // softbox
    c += vec3(1.4) * tall * smoothstep(0.30, 0.10, abs(az - 0.50)) * smoothstep(-0.25, 0.15, d.y); // broad fill: a sheen that sweeps the front face
    float card = smoothstep(1.05, 1.25, abs(az)) * smoothstep(2.05, 1.85, abs(az));
    return c * (1.0 - 0.92 * card * smoothstep(-0.6, -0.2, d.y));
}

// what a ray from o along d sees in the room: rgb albedo and w = 1 for a lit
// surface (hit point and normal written out), or radiance and w = 0 for the
// open side. fw0 + t * spread is the footprint where it lands.
vec4 room(vec3 o, vec3 d, float fw0, float spread, out vec3 p, out vec3 n) {
    float tW = d.z < -1e-5 ? (WALL_Z - o.z) / d.z : 1e9;
    float tF = d.y < -1e-5 ? -o.y / d.y : 1e9;
    n = vec3(0.0, 1.0, 0.0);
    p = o + d * min(tW, tF);
    if (min(tW, tF) > 1e8) return vec4(env(d), 0.0);
    if (tW > 1e8) return vec4(floorAlbedo(p), 1.0);
    vec3 pw = o + d * tW;
    float fw = fw0 + tW * spread;
    float cov = clamp(0.5 + pw.y / fw, 0.0, 1.0);    // wall or floor, filtered across the corner line
    if (cov > 0.5) { p = pw; n = vec3(0.0, 0.0, 1.0); }
    vec3 a = cov > 0.0 ? paint(pw.xy, fw) : vec3(0.0);
    if (cov < 1.0) a = mix(floorAlbedo(o + d * min(tF, 1e3)), a, cov);
    return vec4(a, 1.0);
}

// ---------------------------------------------------------------- light
float band(float x, float lo, float hi, float w) {   // filtered inside-test of [lo, hi]
    return smoothstep(lo - w, lo + w, x) * smoothstep(hi + w, hi - w, x);
}

// Shadow of the glass, with an APPROXIMATE caustic (no light is traced from
// the source). Outside: the usual SDF penumbra, the closest miss over the
// distance travelled. Through the flat body: light arrives thinned and
// absorbed along the path, with a dark rim where the edges bend it away.
// Through the round shoulder: a thin plano-convex cylinder lens in plan view,
// f = R / (n - 1) per channel, so the light pinches into a bright line and
// fans out again, red focusing a little farther than blue.
vec3 glassShadow(vec3 p, vec3 l, float tmax) {
    vec3 o = toLocal(p), d = toLocal(l);
    vec2 bb = boxHit(o, d, G_MIN - 0.3, G_MAX + 0.3);
    if (bb.x > bb.y || bb.y < 0.0) return vec3(1.0);
    float t = max(bb.x, 0.004), tEnd = min(bb.y, tmax);
    float res = 1.0, depth = 0.0, len = 0.0;
    for (int i = 0; i < SHADOW_STEPS; i++) {
        if (t > tEnd) break;
        float h = sdGlass(o + d * t);
        if (h > 0.0) res = min(res, SHADOW_K * h / t);
        depth = max(depth, -h);
        float st = clamp(abs(h), 0.012, 0.25);
        if (h < 0.0) len += st;
        t += st;
    }
    res = clamp(res, 0.0, 1.0);
    res = res * res * (3.0 - 2.0 * res);
    if (res > 0.999) return vec3(1.0);
    vec3 absorb = exp(-SIGMA * len);
    vec3 body = 0.58 * absorb * smoothstep(0.004, 0.045, depth);

    // the shoulder as a lens: coordinates across (b) and along (s) the light,
    // measured from the cylinder's axis
    float dh = length(d.xz);
    vec2 lh = -d.xz / max(dh, 1e-4);                 // where the light travels
    vec2 rel = o.xz - vec2(G_W - G_RR, G_RR - G_D);
    float s = dot(rel, lh);
    float b = lh.x * rel.y - lh.y * rel.x;
    float e1 = -lh.y * G_RR, e2 = -lh.x * G_RR;      // the arc's two ends, across the light
    float lo = min(e1, e2), hi = max(e1, e2);
    float sl = max(s - 0.8 * G_RR, 0.0);             // distance past the curved face
    float yc = o.y + s * d.y / max(dh, 1e-4);        // height where the ray meets the shoulder
    float soft = 0.004 + 0.03 * sl;                  // the softbox's size blurs it with distance
    float zone = step(0.0, s) * band(b, lo, hi, soft) * smoothstep(G_H + 0.02, G_H - 0.04, yc);
    vec3 lens;
    for (int c = 0; c < 3; c++) {
        float m = 1.0 - sl * (N_RGB[c] - 1.0) / G_RR;
        lens[c] = band(b, min(m * lo, m * hi), max(m * lo, m * hi), soft) / max(abs(m), 0.22);
    }
    vec3 through = mix(body, 0.86 * absorb * lens, zone);
    return mix(through, vec3(1.0), res);
}

// occlusion: the wall/floor corner analytically, the glass's foot by SDF taps
float cornerAO(vec3 p) { return 1.0 - 0.30 * exp(-min(p.y, p.z - WALL_Z) / 0.20); }

float glassAO(vec3 p, vec3 n) {
    vec3 o = toLocal(p), d = toLocal(n);
    if (sdBox2(o.xz, G_MAX.xz) > 0.5) return 1.0;
    float occ = 0.0, w = 1.0;
    for (int i = 0; i < AO_TAPS; i++) {
        float h = 0.02 + 0.09 * float(i);
        occ += (h - max(sdGlass(o + d * h), 0.0)) * w;
        w *= 0.7;
    }
    return mix(1.0, clamp(1.0 - 1.8 * occ, 0.0, 1.0), 0.65);  // clear glass hides less of the sky
}

// incoming light at a room point; full = with the glass's shadow and occlusion.
// The key is a distant light shaped into a soft spot on the glass and the
// painting, with a little spill; past its edge the room falls away to dark.
vec3 light(vec3 p, vec3 n, bool full) {
    vec3 q = p - SPOT_AT;                            // distance from the beam's axis, across the beam
    float pool = smoothstep(SPOT_R, 0.3 * SPOT_R, length(q - dot(q, gKeyDir) * gKeyDir));
    float ndl = max(dot(n, gKeyDir), 0.0) * pool;
    vec3 sh = vec3(1.0);
    float ao = cornerAO(p);
    if (full) {
        if (ndl > 0.0) sh = glassShadow(p + n * 0.002, gKeyDir, 1e3);
        ao *= glassAO(p, n);
    }
    return KEY_COL * (KEY_I * ndl) * sh + (mix(GROUND, SKY, 0.5 + 0.5 * n.y) + WASH * pool) * ao;
}

vec3 roomRadiance(vec3 o, vec3 d, float fw0, float spread, bool full) {
    vec3 p, n;
    vec4 a = room(o, d, fw0, spread, p, n);
    if (a.w < 0.5) return a.rgb;
    // the set's floor ends a few metres in front of the glass; past it, the
    // open room (no hard horizon line in the reflections)
    return mix(a.rgb * light(p, n, full), env(d), smoothstep(1.0, 3.5, p.z));
}

// ---------------------------------------------------------------- the glass, shaded
// q0: hit point in the glass frame, dl: ray direction there, t0: distance from the eye
vec3 glass(vec3 q0, vec3 dl, float t0) {
    vec3 n0 = glassNormal(q0);
    q0 -= n0 * sdGlass(q0);                          // onto the surface
    if (abs(dot(dl, n0)) < 0.25) gEdge = true;       // silhouette: worth more samples
    float F = schlick(-dot(dl, n0));
    vec3 refl = roomRadiance(toWorld(q0), toWorld(reflect(dl, n0)), t0 * gPix, gPix, false);

    // the traced path, mid wavelength: in, across, and the reflection at the far face
    vec3 dg = refract(dl, n0, 1.0 / N_MID);
    vec3 q1;
    float L1 = inside(q0 - n0 * 0.003, dg, q1);
    vec3 n1 = glassNormal(q1);
    vec3 r1 = reflect(dg, n1);
    vec3 q2;
    float L2 = inside(q1 - n1 * 0.003, r1, q2);
    vec3 n2 = glassNormal(q2);
    vec3 o2 = refract(r1, -n2, N_MID);
    float k2 = 1.0;
    if (dot(o2, o2) < 0.5) { o2 = reflect(r1, n2); k2 = 0.55; }  // trapped again: let it go (approximation)
    else k2 = 1.0 - schlick(dot(o2, n2));
    // a lens spreads the pixel's cone: widen the filter where the round shoulder is involved
    vec2 c1 = vec2(q1.x, -q1.z) - vec2(G_W - G_RR, G_D - G_RR);   // left through the round edge?
    float spread = gPix * (1.0 + 4.0 * smoothstep(0.0, 0.1, min(c1.x, c1.y)));
    float fw0 = (t0 + L1) * gPix;
    vec3 bounce = k2 * exp(-SIGMA * (L1 + L2)) *
                  roomRadiance(toWorld(q2), toWorld(o2), fw0 + L2 * gPix, spread, false);

    // light where the traced path lands (shadow and occlusion included)
    vec3 og = refract(dg, -n1, N_MID);
    vec3 lit = vec3(1.0);
    if (dot(og, og) > 0.5) {
        vec3 p, n;
        if (room(toWorld(q1), toWorld(og), fw0, spread, p, n).w > 0.5) lit = light(p, n, true);
    }

    // dispersion: each wavelength refracts in and out with its own index;
    // its far-face crossing is taken on the traced path's tangent plane
    vec3 acc = vec3(0.0);
    float dn = dot(q1 - q0, n1);
    for (int k = 0; k < NWL; k++) {
        vec3 dk = refract(dl, n0, 1.0 / gN[k]);
        float tk = clamp(dn / max(dot(dk, n1), 1e-3), 0.5 * L1, 2.0 * L1 + 0.01);
        vec3 qk = q0 + dk * tk;
        vec3 ok = refract(dk, -n1, gN[k]);
        vec3 c = bounce;                             // total internal reflection: all of it stays in
        if (dot(ok, ok) > 0.5) {
            float Fk = schlick(dot(ok, n1));
            vec3 p, n;
            vec4 a = room(toWorld(qk), toWorld(ok), fw0, spread, p, n);
            c = (1.0 - Fk) * exp(-SIGMA * tk) * (a.w > 0.5 ? a.rgb * lit : a.rgb) + Fk * bounce;
        }
        acc += gW[k] * c;
    }
    return F * refl + (1.0 - F) * acc;
}

// ---------------------------------------------------------------- one sample
vec3 shade(vec2 fc, vec3 ro, mat3 cam) {
    vec2 uv = (fc - u_center) / u_fit;
    vec3 rd = normalize(cam * vec3(uv, FOCAL));

    vec3 ol = toLocal(ro), dl = toLocal(rd);
    vec2 bb = boxHit(ol, dl, G_MIN - 0.01, G_MAX + 0.01);
    float tFloor = rd.y < 0.0 ? -ro.y / rd.y : 1e9;
    float tEnd = min(bb.y, tFloor);
    if (bb.x < tEnd && tEnd > 0.0) {
        float t = max(bb.x, 0.0), minPx = 1e9;
        for (int i = 0; i < MARCH_STEPS; i++) {
            float h = sdGlass(ol + dl * t);
            float px = h / (t * gPix);
            if (px < 0.25) return toneMap(glass(ol + dl * t, dl, t));
            minPx = min(minPx, px);
            t += h;
            if (t > tEnd) break;
        }
        if (minPx < 1.25) gEdge = true;              // passed within a pixel of the silhouette
    }

    // the room seen directly: wall and floor, filtered across their corner line
    float tW = rd.z < 0.0 ? (WALL_Z - ro.z) / rd.z : 1e9;
    if (min(tW, tFloor) > 1e8) return toneMap(env(rd));
    vec3 pw = ro + rd * tW;
    float fw = tW * gPix;
    float cov = tW < 1e8 ? clamp(0.5 + pw.y / fw, 0.0, 1.0) : 0.0;
    vec3 col = vec3(0.0);
    if (cov > 0.0) col += cov * paint(pw.xy, fw) * light(pw, vec3(0.0, 0.0, 1.0), true);
    if (cov < 1.0) {
        vec3 pf = ro + rd * min(tFloor, 1e3);
        pf.z = max(pf.z, WALL_Z);
        col += (1.0 - cov) * floorAlbedo(pf) * light(pf, vec3(0.0, 1.0, 0.0), true);
    }
    return toneMap(col);
}

vec3 spectrum(float l) {                             // micrometres -> rough linear-sRGB response
    vec3 g = vec3((l - 0.605) / 0.050, (l - 0.545) / 0.045, (l - 0.455) / 0.040);
    vec3 w = exp(-g * g);
    w.r += 0.25 * exp(-pow((l - 0.440) / 0.030, 2.0));
    return w;
}

// ---------------------------------------------------------------- main
void main() {
    float ph = TAU * u_time / PERIOD, sc = u_scroll * u_scroll * (3.0 - 2.0 * u_scroll);
    float yaw = 0.22 + 0.14 * sin(ph);               // +-8 degrees about a 13-degree rest
    gCs = vec2(cos(yaw), sin(yaw));

    // key light: rest position, a slow drift, the pointer, and the scroll (it swings to the right and drops)
    vec2 dr = vec2(sin(TAU * u_time / 29.0), sin(TAU * u_time / 37.0 + 1.0));
    gKeyDir = normalize(vec3(-0.62 + 0.55 * u_ptr.x + 0.05 * dr.x + 0.70 * sc, 0.80 + 0.10 * u_ptr.y + 0.03 * dr.y - 0.15 * sc, 0.45));

    cWall  = toLinear(vec3( 86.0,  83.0,  88.0) / 255.0);  // charcoal
    cFloor = toLinear(vec3( 74.0,  71.0,  68.0) / 255.0);  // dark stone, a step above the wall
    cBlue  = toLinear(vec3( 27.0,  42.0, 145.0) / 255.0);  // deep ultramarine
    cRed   = toLinear(vec3(226.0,  64.0,  36.0) / 255.0);  // vermilion
    cLine = toLinear(vec3(236.0, 233.0, 225.0) / 255.0);  // the line: bone on the dark wall
    cOchre = toLinear(vec3(203.0, 146.0,  44.0) / 255.0);

    // six wavelengths 430..660 nm: Cauchy index A + B / lambda^2 (dense flint),
    // and weights that sum to white
    vec3 sum = vec3(0.0);
    for (int k = 0; k < NWL; k++) {
        float l = 0.43 + 0.23 * (float(k) + 0.5) / float(NWL);
        gN[k] = 1.5 + 0.0105 / (l * l);
        gW[k] = spectrum(l);
        sum += gW[k];
    }
    for (int k = 0; k < NWL; k++) gW[k] /= sum;

    // camera: slight parallax with the pointer, a very slow sway; scrolling away orbits it up, right and in
    vec3 ro = vec3(0.45 + 0.35 * u_ptr.x + 0.08 * sin(ph * 0.5) + 0.80 * sc, 2.05 + 0.12 * u_ptr.y + 0.70 * sc, 7.5 - 0.7 * sc);
    vec3 ta = vec3(0.40, 1.00, -0.60);
    vec3 cw = normalize(ta - ro);
    vec3 cu = normalize(cross(cw, vec3(0.0, 1.0, 0.0))), cv = cross(cu, cw);
    mat3 cam = mat3(cu, cv, cw);
    gPix = 1.0 / (FOCAL * u_fit);

    gEvals = 0; gEdge = false;
    vec2 fc = gl_FragCoord.xy;

    // does this pixel come near the glass at all? (box padded by ~3 px)
    vec3 rd0 = normalize(cam * vec3((fc - u_center) / u_fit, FOCAL));
    vec2 bb = boxHit(toLocal(ro), toLocal(rd0), G_MIN - 0.03, G_MAX + 0.03);
    bool near = bb.x < bb.y && bb.y > 0.0;

    vec3 acc;
    if (!near) {
        acc = shade(fc, ro, cam);                    // analytic edges: one sample is enough
    } else if (u_spp >= 4) {
        acc = 0.25 * (shade(fc + RGSS4[0], ro, cam) + shade(fc + RGSS4[1], ro, cam) +
                      shade(fc + RGSS4[2], ro, cam) + shade(fc + RGSS4[3], ro, cam));
    } else if (u_spp >= 2) {
        vec3 a = shade(fc + RGSS4[0], ro, cam);
        vec3 b = shade(fc + RGSS4[3], ro, cam);
        if (gEdge || dot(abs(sqrt(a) - sqrt(b)), vec3(1.0)) > 0.06) {
            acc = 0.25 * (a + b + shade(fc + RGSS4[1], ro, cam) + shade(fc + RGSS4[2], ro, cam));
        } else {
            acc = 0.5 * (a + b);
        }
    } else {
        acc = shade(fc, ro, cam);
        if (gEdge) acc = (acc + shade(fc + RGSS4[0], ro, cam) + shade(fc + RGSS4[3], ro, cam)) / 3.0;
    }

    if (u_debug == 1) {
        fragColor = vec4(vec3(float(gEvals) / MAX_EVALS), 1.0);
        return;
    }

    vec3 c = toSRGB(acc);
    c *= 1.0 + 0.030 * (hash12(floor(gl_FragCoord.xy)) - 0.5);                 // paper grain, fixed to the screen
    c += (hash12(gl_FragCoord.xy + 0.37) + hash12(gl_FragCoord.xy * 1.31 + 11.7) - 1.0) / 255.0;  // TPDF dither
    fragColor = vec4(c, 1.0);
}
