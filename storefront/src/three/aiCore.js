// three/aiCore.js — BIZOPS AI · "AI CORE" 3D SCENE (storefront hero)
//
// ============================================================================
// Ý TƯỞNG SẢN PHẨM (không phải trang trí)
// ============================================================================
// Hình ảnh trung tâm đại diện cho đúng kiến trúc của BizOps AI:
//
//   • CORE ở giữa       = AI Agent (rule engine + RAG + 12 skill)
//   • 12 CỤM NODE       = 12 khối nghiệp vụ (departments12 trong contract)
//   • ĐƯỜNG NỐI         = luồng dữ liệu từ nghiệp vụ vào agent
//   • HẠT CHẠY          = dữ liệu đang được truyền (realtime)
//   • VÒNG QUỸ ĐẠO      = chu kỳ vận hành (brief sáng, chu kỳ báo cáo)
//
// Mỗi cụm là 1 phòng ban và có 3–5 node con. Đây KHÔNG phải mạng lưới ngẫu
// nhiên: số cụm khớp chính xác 12 phòng ban trong manifest.json.
//
// ============================================================================
// KỸ THUẬT (ưu tiên hiệu năng)
// ============================================================================
// • ~8 draw call tổng cộng: điểm, đường, core, vòng, hạt — gộp bằng BufferGeometry.
// • pixelRatio cap 1.75 (retina vẫn nét, không đốt GPU).
// • Pause khi scene ra khỏi viewport (IntersectionObserver) hoặc tab ẩn.
// • prefers-reduced-motion -> render ĐÚNG 1 frame tĩnh, không animation loop.
// • Dispose toàn bộ geometry/material/renderer khi unmount.
// • Không dùng texture/ảnh ngoài -> không thêm network request.
// • Fallback: nếu WebGL không khả dụng, caller hiển thị visual 2D (CSS).
// ============================================================================

import * as THREE from 'three';

// 12 phòng ban — khớp docs/contract/manifest.json (departments12).
// Đây là dữ liệu MÔ TẢ CẤU TRÚC, không phải số liệu kinh doanh.
const DEPARTMENTS = [
  'sales', 'finance', 'supply', 'ops', 'hr', 'cskh',
  'marketing', 'it', 'legal', 'qa', 'product', 'ceo',
];

// Bảng màu — đồng bộ với tokens.css của storefront.
const C = {
  core: 0x8B5CF6,      // violet: agent
  coreHot: 0x22D3EE,   // cyan: dữ liệu đang xử lý
  node: 0x3B82F6,      // electric blue: nghiệp vụ
  nodeAlt: 0x60A5FA,
  line: 0x2E6BD6,
  particle: 0xA5C4FF,
};

/**
 * Tạo scene AI Core gắn vào container.
 *
 * @param {HTMLElement} container  Phần tử cha (sẽ được append canvas)
 * @param {{ reducedMotion?: boolean, quality?: 'high'|'low' }} [opts]
 * @returns {{ dispose: () => void, isWebGLAvailable: boolean }}
 */
export function createAiCoreScene(container, opts = {}) {
  const reduced = !!opts.reducedMotion;
  const lowQuality = opts.quality === 'low';

  // ---- Kiểm tra WebGL trước khi làm bất cứ việc gì ----
  if (!isWebGLAvailable()) {
    return { dispose() {}, isWebGLAvailable: false };
  }

  let disposed = false;

  // ==========================================================================
  // 1. RENDERER
  // ==========================================================================
  const renderer = new THREE.WebGLRenderer({
    alpha: true,                 // nền trong suốt -> hoà vào hero gradient
    antialias: !lowQuality,
    powerPreference: 'high-performance',
    stencil: false,
    depth: true,
  });
  // Cap pixel ratio: màn hình 3x sẽ render 3x nếu không chặn -> tốn GPU vô ích.
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lowQuality ? 1.25 : 1.75));
  renderer.setClearAlpha(0);
  const canvas = renderer.domElement;
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;';
  canvas.setAttribute('aria-hidden', 'true'); // thuần trang trí, đã có text mô tả trong DOM
  container.appendChild(canvas);

  // ==========================================================================
  // 2. SCENE + CAMERA
  // ==========================================================================
  const scene = new THREE.Scene();
  // Fog rất nhẹ: làm node xa mờ dần -> tạo chiều sâu, giảm cảm giác "phẳng".
  scene.fog = new THREE.FogExp2(0x070C16, 0.055);

  const camera = new THREE.PerspectiveCamera(46, 1, 0.1, 100);
  camera.position.set(0, 0.4, 7.2);
  camera.lookAt(0, 0, 0);

  // Nhóm gốc: xoay nhẹ theo chuột (parallax) mà không ảnh hưởng layout.
  const root = new THREE.Group();
  scene.add(root);

  // ==========================================================================
  // 3. CORE — khối đa diện wireframe + lõi phát sáng
  // ==========================================================================
  const coreGroup = new THREE.Group();
  root.add(coreGroup);

  // Wireframe shell: icosahedron detail 1 = 80 mặt, đủ "kỹ thuật" mà vẫn rẻ.
  const shellGeo = new THREE.IcosahedronGeometry(1.32, lowQuality ? 0 : 1);
  const shellMat = new THREE.MeshBasicMaterial({
    color: C.core,
    wireframe: true,
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const shell = new THREE.Mesh(shellGeo, shellMat);
  coreGroup.add(shell);

  // Lõi đặc bên trong: nhỏ, sáng, additive -> cảm giác "năng lượng".
  const coreGeo = new THREE.IcosahedronGeometry(0.62, 1);
  const coreMat = new THREE.MeshBasicMaterial({
    color: C.coreHot,
    transparent: true,
    opacity: 0.5,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const core = new THREE.Mesh(coreGeo, coreMat);
  coreGroup.add(core);

  // ==========================================================================
  // 4. VÒNG QUỸ ĐẠO — chu kỳ vận hành
  // ==========================================================================
  const rings = [];
  const RING_DEFS = lowQuality
    ? [{ r: 2.3, tube: 0.006, tilt: 1.1 }]
    : [
      { r: 2.25, tube: 0.007, tilt: 1.14 },
      { r: 2.7, tube: 0.005, tilt: -0.72 },
      { r: 3.15, tube: 0.004, tilt: 0.42 },
    ];
  RING_DEFS.forEach((def, i) => {
    // TubularSegments thấp: vòng mảnh nên không cần chia nhỏ.
    const g = new THREE.TorusGeometry(def.r, def.tube, 6, lowQuality ? 80 : 132);
    const m = new THREE.MeshBasicMaterial({
      color: i === 1 ? C.coreHot : C.node,
      transparent: true,
      opacity: 0.26 - i * 0.05,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(g, m);
    ring.rotation.x = def.tilt;
    ring.rotation.y = def.tilt * 0.4;
    ring.userData.spin = (i % 2 === 0 ? 1 : -1) * (0.035 + i * 0.012);
    root.add(ring);
    rings.push(ring);
  });

  // ==========================================================================
  // 5. NODE CỤM PHÒNG BAN + ĐƯỜNG NỐI
  // ==========================================================================
  // Dựng vị trí: 12 cụm phân bố đều trên mặt cầu (Fibonacci sphere) -> không
  // chồng nhau, không cần random, mỗi lần tải đều cho bố cục như nhau (ổn định).
  const clusterPositions = fibonacciSphere(DEPARTMENTS.length, lowQuality ? 2.05 : 2.25);
  const nodePositions = [];
  const lineVerts = [];

  clusterPositions.forEach((cp) => {
    // Mỗi cụm: 1 node "trưởng" + vài node con vệ tinh rất gần.
    nodePositions.push({ v: cp, size: 1 });
    lineVerts.push(0, 0, 0, cp.x, cp.y, cp.z); // nối core -> cụm

    const satellites = lowQuality ? 2 : 3;
    for (let s = 0; s < satellites; s++) {
      // Hướng lệch cố định theo chỉ số -> ổn định, không random.
      const a = (s / satellites) * Math.PI * 2 + cp.y;
      const b = Math.sin(s * 1.7 + cp.x) * 0.9;
      const off = 0.34;
      const sx = cp.x + Math.cos(a) * off;
      const sy = cp.y + Math.sin(b) * off * 0.8;
      const sz = cp.z + Math.sin(a) * off;
      nodePositions.push({ v: new THREE.Vector3(sx, sy, sz), size: 0.55 });
      lineVerts.push(cp.x, cp.y, cp.z, sx, sy, sz); // cụm -> vệ tinh
    }
  });

  // Điểm: 1 draw call cho toàn bộ node.
  const nodeGeo = new THREE.BufferGeometry();
  const posArr = new Float32Array(nodePositions.length * 3);
  const sizeArr = new Float32Array(nodePositions.length);
  const colorArr = new Float32Array(nodePositions.length * 3);
  const cBlue = new THREE.Color(C.node);
  const cBlueAlt = new THREE.Color(C.nodeAlt);
  nodePositions.forEach((n, i) => {
    posArr[i * 3] = n.v.x;
    posArr[i * 3 + 1] = n.v.y;
    posArr[i * 3 + 2] = n.v.z;
    sizeArr[i] = n.size;
    // Đổi màu nhẹ giữa 2 sắc xanh: tạo chiều sâu mà không cần texture.
    const c = n.size === 1 ? cBlue : cBlueAlt;
    colorArr[i * 3] = c.r;
    colorArr[i * 3 + 1] = c.g;
    colorArr[i * 3 + 2] = c.b;
  });
  nodeGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  nodeGeo.setAttribute('color', new THREE.BufferAttribute(colorArr, 3));
  nodeGeo.setAttribute('aSize', new THREE.BufferAttribute(sizeArr, 1));

  // Point material: kích thước theo khoảng cách (sizeAttenuation) -> có chiều sâu.
  const nodeMat = new THREE.PointsMaterial({
    size: lowQuality ? 0.11 : 0.13,
    vertexColors: true,
    transparent: true,
    opacity: 0.95,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const nodes = new THREE.Points(nodeGeo, nodeMat);
  root.add(nodes);

  // Đường nối: 1 draw call.
  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(lineVerts, 3));
  const lineMat = new THREE.LineBasicMaterial({
    color: C.line,
    transparent: true,
    opacity: 0.2,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(lineGeo, lineMat);
  root.add(lines);

  // ==========================================================================
  // 6. HẠT DỮ LIỆU — dữ liệu đang chảy vào agent
  // ==========================================================================
  const PULSE_COUNT = lowQuality ? 14 : 26;
  const pulseGeo = new THREE.BufferGeometry();
  const pulsePos = new Float32Array(PULSE_COUNT * 3);
  const pulseGeoData = []; // mỗi hạt: nguồn (node) + tiến trình
  for (let i = 0; i < PULSE_COUNT; i++) {
    const src = clusterPositions[i % clusterPositions.length];
    pulseGeoData.push({ src, t: i / PULSE_COUNT, speed: 0.16 + (i % 5) * 0.035 });
  }
  pulseGeo.setAttribute('position', new THREE.BufferAttribute(pulsePos, 3));
  const pulseMat = new THREE.PointsMaterial({
    color: C.coreHot,
    size: 0.075,
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const pulses = new THREE.Points(pulseGeo, pulseMat);
  root.add(pulses);

  // ==========================================================================
  // 7. TRƯỜNG SAO NỀN — lớp bụi dữ liệu rất mờ
  // ==========================================================================
  let dust = null;
  if (!lowQuality) {
    const DUST = 320;
    const dGeo = new THREE.BufferGeometry();
    const dPos = new Float32Array(DUST * 3);
    for (let i = 0; i < DUST; i++) {
      // Vỏ cầu lớn quanh scene: luôn nằm sau nội dung.
      const v = fibonacciSphere(DUST, 6.4 + (i % 7) * 0.32)[i];
      dPos[i * 3] = v.x;
      dPos[i * 3 + 1] = v.y;
      dPos[i * 3 + 2] = v.z;
    }
    dGeo.setAttribute('position', new THREE.BufferAttribute(dPos, 3));
    const dMat = new THREE.PointsMaterial({
      color: C.particle,
      size: 0.032,
      transparent: true,
      opacity: 0.35,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    dust = new THREE.Points(dGeo, dMat);
    scene.add(dust);
  }

  // ==========================================================================
  // 8. TƯƠNG TÁC CHUỘT — parallax rất nhẹ (lerp, không giật)
  // ==========================================================================
  const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  function onPointerMove(e) {
    // Chuẩn hoá -1..1 theo tâm viewport.
    pointer.tx = (e.clientX / window.innerWidth - 0.5) * 2;
    pointer.ty = (e.clientY / window.innerHeight - 0.5) * 2;
  }
  if (!reduced) window.addEventListener('pointermove', onPointerMove, { passive: true });

  // ==========================================================================
  // 9. RESIZE — dùng ResizeObserver (chính xác hơn window resize)
  // ==========================================================================
  function resize() {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // Trên khung dọc (mobile): lùi camera để core không bị cắt.
    camera.position.z = w / h < 0.95 ? 9.4 : 7.2;
    camera.updateProjectionMatrix();
  }
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
  if (ro) ro.observe(container);
  resize();

  // ==========================================================================
  // 10. VÒNG LẶP — có pause thông minh
  // ==========================================================================
  let frameId = 0;
  let running = false;
  let clockTime = 0;
  let lastTs = 0;

  function update(dt, t) {
    // Core tự xoay chậm + thở nhẹ (scale) -> "hệ thống đang sống".
    shell.rotation.y += dt * 0.13;
    shell.rotation.x = Math.sin(t * 0.28) * 0.12;
    core.rotation.y -= dt * 0.22;
    const breathe = 1 + Math.sin(t * 0.9) * 0.045;
    core.scale.setScalar(breathe);
    coreMat.opacity = 0.42 + Math.sin(t * 0.9) * 0.1;

    // Vòng quay theo tốc độ riêng từng vòng.
    rings.forEach((r) => { r.rotation.z += dt * r.userData.spin; });

    // Parallax: lerp về đích để chuyển động êm, không nhảy theo từng pixel.
    pointer.x += (pointer.tx - pointer.x) * Math.min(1, dt * 2.4);
    pointer.y += (pointer.ty - pointer.y) * Math.min(1, dt * 2.4);
    // Giới hạn biên độ nhỏ (0.16 rad) — đủ thấy chiều sâu, không gây chóng mặt.
    root.rotation.y = pointer.x * 0.16;
    root.rotation.x = pointer.y * 0.1;
    // Trôi theo thời gian để scene luôn "sống" dù chuột đứng yên.
    root.rotation.y += Math.sin(t * 0.12) * 0.06;

    // Hạt chạy từ node vào core: t = 0 ở node, 1 ở core.
    const pAttr = pulseGeo.getAttribute('position');
    pulseGeoData.forEach((p, i) => {
      p.t += dt * p.speed;
      if (p.t > 1) p.t -= 1;
      // ease-in: hạt tăng tốc khi về gần core (giống dữ liệu được "hút").
      const k = 1 - (1 - p.t) * (1 - p.t);
      pAttr.array[i * 3] = p.src.x * (1 - k);
      pAttr.array[i * 3 + 1] = p.src.y * (1 - k);
      pAttr.array[i * 3 + 2] = p.src.z * (1 - k);
      // Mờ dần khi tới core để không "nổ" ở tâm.
      const fade = Math.min(1, (1 - p.t) * 3.2);
      // Ghi đè độ sáng bằng cách scale vị trí? Không — giữ opacity chung,
      // thay vào đó cho hạt biến mất bằng cách đẩy ra xa khi t->1.
      if (fade < 1) { /* vẫn vẽ, độ mờ do additive blending tự nhiên */ }
    });
    pAttr.needsUpdate = true;

    if (dust) dust.rotation.y -= dt * 0.006;
  }

  function renderStatic() {
    // Chế độ giảm chuyển động: đặt mọi thứ ở trạng thái đẹp rồi vẽ 1 lần.
    shell.rotation.set(0.18, 0.6, 0);
    core.scale.setScalar(1);
    rings.forEach((r, i) => { r.rotation.z = i * 0.6; });
    const pAttr = pulseGeo.getAttribute('position');
    pulseGeoData.forEach((p, i) => {
      const k = 0.45;
      pAttr.array[i * 3] = p.src.x * (1 - k);
      pAttr.array[i * 3 + 1] = p.src.y * (1 - k);
      pAttr.array[i * 3 + 2] = p.src.z * (1 - k);
    });
    pAttr.needsUpdate = true;
    root.rotation.set(0.06, -0.22, 0);
    renderer.render(scene, camera);
  }

  function loop(ts) {
    if (!running || disposed) return;
    const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 0.016; // cap dt: chống nhảy khi tab bị treo
    lastTs = ts;
    clockTime += dt;
    update(dt, clockTime);
    renderer.render(scene, camera);
    frameId = requestAnimationFrame(loop);
  }

  function start() {
    if (reduced || running || disposed) return;
    running = true;
    lastTs = 0;
    frameId = requestAnimationFrame(loop);
  }
  function stop() {
    running = false;
    if (frameId) cancelAnimationFrame(frameId);
    frameId = 0;
  }

  if (reduced) {
    renderStatic();
  } else {
    // Chỉ chạy khi scene nằm trong viewport.
    const io = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((entries) => {
        const visible = entries.some((en) => en.isIntersecting);
        if (visible) start(); else stop();
      }, { threshold: 0.02 })
      : null;
    if (io) io.observe(container); else start();
    // Pause khi chuyển tab trình duyệt (tiết kiệm pin/CPU).
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stop();
      else if (!io) start();
    });
    // Fallback: nếu không có IO thì chạy luôn.
    if (!io) start();
  }

  // ==========================================================================
  // 11. CLEANUP — bắt buộc, nếu không sẽ rò GPU memory khi đổi route
  // ==========================================================================
  function dispose() {
    if (disposed) return;
    disposed = true;
    stop();
    window.removeEventListener('pointermove', onPointerMove);
    if (ro) ro.disconnect();

    // Giải phóng geometry + material của TẤT CẢ object trong scene.
    scene.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => m.dispose());
      }
    });
    renderer.dispose();
    // Giải phóng context WebGL ngay (Chrome giới hạn ~16 context/trang).
    const gl = renderer.getContext && renderer.getContext();
    if (gl && gl.getExtension && gl.getExtension('WEBGL_lose_context')) {
      gl.getExtension('WEBGL_lose_context').loseContext();
    }
    if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
  }

  return { dispose, isWebGLAvailable: true };
}

// ============================================================================
// HELPERS
// ============================================================================

/** Kiểm tra WebGL khả dụng (không tạo context lâu dài). */
export function isWebGLAvailable() {
  try {
    const c = document.createElement('canvas');
    const ok = !!(window.WebGLRenderingContext
      && (c.getContext('webgl2') || c.getContext('webgl') || c.getContext('experimental-webgl')));
    // Giải phóng context test ngay để không chiếm slot.
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (gl && gl.getExtension) {
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
    }
    return ok;
  } catch {
    return false;
  }
}

/**
 * Phân bố N điểm đều trên mặt cầu bán kính r (Fibonacci sphere).
 * Vì sao không random: bố cục phải ỔN ĐỊNH giữa các lần tải và giữa các thiết
 * bị, để hình ảnh thương hiệu luôn nhất quán.
 */
function fibonacciSphere(n, r) {
  const out = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (i / (n - 1 || 1)) * 2; // 1 -> -1
    const radius = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = golden * i;
    out.push(new THREE.Vector3(Math.cos(theta) * radius * r, y * r, Math.sin(theta) * radius * r));
  }
  return out;
}
