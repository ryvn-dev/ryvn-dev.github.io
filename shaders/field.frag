#version 300 es
/*
  field.frag: the live background of the graphics page.

  The picture: a Steinmetz solid (three unit cylinders at right angles,
  intersected), its top sliced off by a sloping plane, floating over a
  floor, printed as a dot screen on black. Over the dots, drawn per pixel:
  the creases where two curved faces meet, the outline of the cut in
  yellow, and faint outlines of the three endless cylinders the solid is
  carved from.

  Map of the file
    solid()   the ray against the solid, exactly. Each cylinder is a
              quadratic in t, the cut is a linear one, and the solid is
              where all the intervals overlap. No marching, no meshes,
              no textures, no libraries.
    shade()   one tone per dot, taken at the centre of its cell: key
              light, highlight and rim on the solid; on the floor, a pool
              of light and a hard shadow (one more solid() test, toward
              the light).
    main()    the dot screen, each dot's area following its tone; then
              the lines, each held to about one pixel wide with fwidth().

  Inputs from js/graphics.js: the spin and tilt of the solid, the height
  of the cut, the light direction (it follows the pointer), the dot pitch
  (it coarsens as the page scrolls) and where the solid sits on the canvas.

  Budget: the only loop is a fixed three steps, one per cylinder. Per
  pixel: two solid() tests, and a third where the dot lands on the floor.
*/
precision highp float;

uniform vec3  u_frame;   // xy: where the solid's centre lands, buffer px; z: buffer px per view unit
uniform float u_pitch;   // dot cell, buffer px
uniform vec3  u_pose;    // spin, tilt, roll of the solid, radians
uniform float u_cut;     // height of the cut along its normal; the solid spans -1.22..1.22 at most
uniform vec2  u_light;   // key light azimuth and elevation, radians

out vec4 fragColor;

const vec3  BONE   = vec3(0.925, 0.910, 0.875);
const vec3  YELLOW = vec3(0.965, 0.765, 0.110);
const float FOCAL  = 4.2;      // long lens: little perspective, drawing-like
const float FLOOR  = -1.7;     // no point of the solid is further than sqrt(1.5) from its centre
const vec3  EYE    = vec3(0.0, 2.641, 7.020);   // 7.5 units out, 20.6 degrees up

vec3 camU, camV, camW;   // camera basis, world space
mat3 toObj;              // world to object space
vec3 cutN;               // the cut's normal, object space
vec3 keyL;               // toward the key light, world space

mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c); }
mat3 rotY(float a) { float c = cos(a), s = sin(a); return mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c); }
mat3 rotZ(float a) { float c = cos(a), s = sin(a); return mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0); }

void setup() {
  camW = normalize(vec3(0.0, 0.05, 0.0) - EYE);
  camU = normalize(cross(camW, vec3(0.0, 1.0, 0.0)));
  camV = cross(camU, camW);
  toObj = rotZ(u_pose.z) * rotX(u_pose.y) * rotY(u_pose.x);
  cutN = toObj * normalize(vec3(-0.3, 1.0, 0.35));          // fixed in the room, so the cut stays on top
  keyL = vec3(sin(u_light.x) * cos(u_light.y), sin(u_light.y), cos(u_light.x) * cos(u_light.y));
}

vec3 rayDir(vec2 px) {
  vec2 v = (px - u_frame.xy) / u_frame.z;
  return normalize(v.x * camU + v.y * camV + FOCAL * camW);
}

struct Hit {
  bool  hit;
  float tIn, tOut;   // where the ray enters and leaves the solid
  int   face;        // face it enters by: 0, 1, 2 the cylinders around x, y, z; 3 the cut
  int   face2;       // the face whose entry comes next-latest
  float crease;      // tIn minus that next entry: zero exactly on a crease
  vec3  outline;     // per cylinder, 1 - (nearest distance of the ray to its axis)^2: zero on its outline
};

void enter(inout Hit h, inout float t2, float t, int f) {
  if (t > h.tIn) { t2 = h.tIn; h.face2 = h.face; h.tIn = t; h.face = f; }
  else if (t > t2) { t2 = t; h.face2 = f; }
}

Hit solid(vec3 o, vec3 d) {
  Hit h;
  h.hit = true; h.tIn = -1e9; h.tOut = 1e9; h.face = -1; h.face2 = -1; h.outline = vec3(0.0);
  float t2 = -1e9;
  for (int i = 0; i < 3; i++) {
    // the cylinder around axis i ignores coordinate i: |p.other| = 1
    vec2 oo = i == 0 ? o.yz : (i == 1 ? o.xz : o.xy);
    vec2 dd = i == 0 ? d.yz : (i == 1 ? d.xz : d.xy);
    float a = max(dot(dd, dd), 1e-8);
    float b = dot(oo, dd);
    float q = b * b / a - (dot(oo, oo) - 1.0);    // discriminant over a
    h.outline[i] = q;
    if (q < 0.0) { h.hit = false; continue; }
    float s = sqrt(q / a);
    enter(h, t2, -b / a - s, i);
    h.tOut = min(h.tOut, -b / a + s);
  }
  // the cut keeps dot(p, n) <= u_cut
  float k = dot(d, cutN), s0 = dot(o, cutN) - u_cut;
  if (k < -1e-6) enter(h, t2, -s0 / k, 3);
  else if (k > 1e-6) h.tOut = min(h.tOut, -s0 / k);
  else if (s0 > 0.0) h.hit = false;
  h.crease = h.tIn - t2;
  h.hit = h.hit && h.tIn < h.tOut && h.tOut > 0.0;
  return h;
}

vec3 faceNormal(vec3 p, int f) {
  if (f == 0) return normalize(vec3(0.0, p.yz));
  if (f == 1) return normalize(vec3(p.x, 0.0, p.z));
  if (f == 2) return normalize(vec3(p.xy, 0.0));
  return cutN;
}

// ink colour and tone (0..1) for the dot whose cell centre is px
vec4 shade(vec2 px) {
  vec3 rd = rayDir(px);
  vec3 o = toObj * EYE, d = toObj * rd;
  Hit h = solid(o, d);
  if (h.hit) {
    vec3 n = transpose(toObj) * faceNormal(o + d * h.tIn, h.face);   // back to world space
    float dif  = max(dot(n, keyL), 0.0);
    float spec = pow(max(dot(n, normalize(keyL - rd)), 0.0), 36.0);
    float rim  = pow(1.0 - max(dot(n, -rd), 0.0), 3.0);
    float tone = 0.03 + 0.62 * dif * dif + 0.5 * spec + 0.3 * rim;
    return vec4(h.face == 3 ? YELLOW : BONE, clamp(tone, 0.0, 1.0));
  }
  if (rd.y < 0.0) {
    vec3 p = EYE + rd * ((FLOOR - EYE.y) / rd.y);
    Hit s = solid(toObj * p, toObj * keyL);
    float pool = exp(-0.32 * dot(p.xz, p.xz));   // a pool of light under the solid, gone by about 3 units out
    return vec4(BONE, s.hit ? 0.0 : 0.2 * pool);
  }
  return vec4(BONE, 0.0);
}

void main() {
  setup();
  vec2 px = gl_FragCoord.xy;

  // the dot screen: one tone per cell, read at the cell's centre
  vec2 c = (floor(px / u_pitch) + 0.5) * u_pitch;
  vec4 ink = shade(c);
  float aa = 0.75 / u_pitch;                   // a pixel, in cells
  float d = length(px - c) / u_pitch;
  float r = 0.48 * sqrt(ink.a);                // dot area follows tone
  float dotMask = (1.0 - smoothstep(r - aa, r + aa, d)) * smoothstep(0.0, 2.0 * aa, r);
  vec2 e = (c - u_frame.xy) / u_frame.z;        // view units from the solid's centre
  float near = 1.0 - smoothstep(0.7, 3.2, length(e));
  float fieldMask = 1.0 - smoothstep(0.075 - aa, 0.075 + aa, d);
  vec3 col = BONE * (0.1 + 0.16 * near) * fieldMask;          // the empty field: a faint dot in every cell
  col = mix(col, ink.rgb, dotMask);

  // the lines, per pixel. Derivatives first, while every pixel still runs the same code.
  vec3 rd = rayDir(px);
  Hit h = solid(toObj * EYE, toObj * rd);
  float crease = h.crease / max(fwidth(h.crease), 1e-6);
  float chord  = (h.tOut - h.tIn) / max(fwidth(h.tOut - h.tIn), 1e-6);
  vec3  outl   = abs(h.outline) / max(fwidth(h.outline), vec3(1e-6));

  float build = 0.0;
  for (int i = 0; i < 3; i++) build = max(build, 1.0 - smoothstep(0.4, 1.3, outl[i]));
  vec2 v = (px - u_frame.xy) / u_frame.z;
  build *= (h.hit ? 0.0 : 1.0) * (1.0 - smoothstep(0.6, 1.4, length(v)));
  col = mix(col, BONE, 0.3 * build);

  if (h.hit) {
    bool cutEdge = h.face == 3 || h.face2 == 3;
    float sil = 1.0 - smoothstep(0.5, 1.6, chord);
    float cr  = 1.0 - smoothstep(0.4, 1.3, crease);
    col = mix(col, BONE, 0.55 * sil);
    col = mix(col, cutEdge ? YELLOW : BONE, cr * (cutEdge ? 0.95 : 0.6));
  }
  fragColor = vec4(col, 1.0);
}
