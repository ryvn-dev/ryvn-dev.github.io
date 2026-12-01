#version 300 es
// space-blur.frag: one direction of a 9-tap Gaussian, run twice (across, then down)
// over the pointer-trail texture. Weights are the ones atlas shader 5 uses.
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uTex;
uniform vec2 uDelta;           // one texel step in the blur direction

void main() {
  vec4 c = texture(uTex, vUv) * 0.1633;
  vec2 d = uDelta;
  c += (texture(uTex, vUv - d) + texture(uTex, vUv + d)) * 0.1531; d += uDelta;
  c += (texture(uTex, vUv - d) + texture(uTex, vUv + d)) * 0.12245; d += uDelta;
  c += (texture(uTex, vUv - d) + texture(uTex, vUv + d)) * 0.0918; d += uDelta;
  c += (texture(uTex, vUv - d) + texture(uTex, vUv + d)) * 0.051;
  fragColor = c;
}
