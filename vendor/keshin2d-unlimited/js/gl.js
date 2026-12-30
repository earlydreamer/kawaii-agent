// WebGL（シェーダ・テクスチャ・メッシュ）。avatar.js から分けた（Unlimited のリファクタリングの段階 1。中身は変えていない）。
// env: avatar.js の値と関数（$・status）
export function setupGL(env) {
  const { $, status } = env;
  // ---- WebGL -----------------------------------------------------------------
  const view = $('#view');
  const gl = view.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: true });
  if (!gl) { status('WebGL2 が使えません'); throw new Error('no webgl2'); }
  const prog = (() => {
    const sh = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, `#version 300 es
      in vec2 aPos; in vec2 aUV; out vec2 vUV; out vec2 vScr; uniform vec4 uView; // 中心x, 中心y, 1/半幅x, 1/半幅y
      void main(){ vec2 p = vec2((aPos.x - uView.x) * uView.z, -(aPos.y - uView.y) * uView.w);
        vUV = aUV; vScr = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, `#version 300 es
      precision highp float; in vec2 vUV; in vec2 vScr; out vec4 o;
      uniform sampler2D uTex; uniform sampler2D uMask; uniform float uAlpha; uniform int uMode; // 0 通常 1 乗算 2 マスク描き込み
      uniform vec4 uSel1; uniform vec4 uSel2; uniform vec3 uTint;
      void main(){
        vec4 c = texture(uTex, vUV);
        c.rgb *= uTint;
        if (uMode == 2) { o = vec4(c.a * uAlpha); return; }
        float f = 1.0;
        vec4 m = texture(uMask, vScr);
        if (dot(uSel1, vec4(1.0)) > 0.5) f *= dot(m, uSel1);
        if (dot(uSel2, vec4(1.0)) > 0.5) f *= dot(m, uSel2);
        c *= uAlpha * f;
        if (uMode == 1) o = vec4(vec3(1.0 - c.a) + c.rgb, 1.0); else o = c;
      }`));
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.bindAttribLocation(p, 1, 'aUV');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  })();
  gl.useProgram(prog);
  const U = {};
  for (const n of ['uView', 'uTex', 'uMask', 'uAlpha', 'uMode', 'uSel1', 'uSel2', 'uTint']) U[n] = gl.getUniformLocation(prog, n);
  gl.uniform3f(U.uTint, 1, 1, 1);
  gl.uniform1i(U.uTex, 0);
  gl.uniform1i(U.uMask, 1);
  gl.enable(gl.BLEND);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);

  function makeTexture(source) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  const WHITE = (() => { const c = document.createElement('canvas'); c.width = c.height = 2; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 2, 2); return makeTexture(c); })();

  // 頂点を毎フレーム書き換えるメッシュ
  function makeMesh(pos, uv, idx) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const pb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pb);
    gl.bufferData(gl.ARRAY_BUFFER, pos, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const ub = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, ub);
    gl.bufferData(gl.ARRAY_BUFFER, uv, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.DYNAMIC_DRAW);
    return { vao, pb, ub, ib, pos, uv, count: idx.length };
  }
  function uploadPos(m) { gl.bindBuffer(gl.ARRAY_BUFFER, m.pb); gl.bufferSubData(gl.ARRAY_BUFFER, 0, m.pos); }
  function gridMesh(L, cell) {
    const nx = Math.max(2, Math.ceil(L.w / cell)), ny = Math.max(2, Math.ceil(L.h / cell));
    const n = (nx + 1) * (ny + 1);
    const rest = new Float32Array(n * 2), uv = new Float32Array(n * 2), idx = [];
    for (let j = 0, k = 0; j <= ny; j++) {
      for (let i = 0; i <= nx; i++, k++) {
        rest[k * 2] = L.x + (L.w * i) / nx; rest[k * 2 + 1] = L.y + (L.h * j) / ny;
        uv[k * 2] = i / nx; uv[k * 2 + 1] = j / ny;
        if (i < nx && j < ny) idx.push(k, k + 1, k + nx + 1, k + 1, k + nx + 2, k + nx + 1);
      }
    }
    const m = makeMesh(new Float32Array(n * 2), uv, new Uint16Array(idx));
    m.rest = rest; m.n = n; m.nx = nx; m.ny = ny;   // nx・ny: 横と縦のます目の数（画面より下の行を省くときに使う。render.js）
    return m;
  }
  // 短冊や四角を毎フレーム作り直す用（口）
  function stripMesh(maxVerts) {
    const m = makeMesh(new Float32Array(maxVerts * 2), new Float32Array(maxVerts * 2), new Uint16Array(maxVerts * 3));
    m.idx = new Uint16Array(maxVerts * 3);
    return m;
  }
  function uploadAll(m, nv, ni) {
    gl.bindBuffer(gl.ARRAY_BUFFER, m.pb); gl.bufferSubData(gl.ARRAY_BUFFER, 0, m.pos, 0, nv * 2);
    gl.bindBuffer(gl.ARRAY_BUFFER, m.ub); gl.bufferSubData(gl.ARRAY_BUFFER, 0, m.uv, 0, nv * 2);
    gl.bindVertexArray(m.vao);
    gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, m.idx, 0, ni);
    m.count = ni;
  }
  return { U, WHITE, gl, gridMesh, makeMesh, makeTexture, stripMesh, uploadAll, uploadPos, view };
}
