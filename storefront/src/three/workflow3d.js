// three/workflow3d.js — BIZOPS AI · "INTERACTIVE WORKFLOW 3D" (storefront)
//
// ============================================================================
// Ý TƯỞNG SẢN PHẨM
// ============================================================================
// Mô phỏng ĐÚNG vòng đời một yêu cầu trong BizOps AI, khớp với luồng thật đã
// mô tả ở trang AI Agent:
//
//   01 Input        — câu hỏi / đơn / ticket từ người dùng
//   02 Processing   — rule engine chuẩn hóa, khớp từ có dấu
//   03 AI Analysis  — RAG trích top-3 đoạn + skill phòng ban
//   04 Decision     — kiểm soát phạm vi, gắn cờ [CẦN-DUYỆT]
//   05 Action       — state machine thực thi (ORDER_FLOW / IT_FLOW)
//   06 Result       — kết quả có nguồn, ghi audit append-only
//
// Người dùng hover/click một giai đoạn (DOM button, có keyboard) -> scene làm
// nổi bật gate tương ứng và tăng tốc luồng hạt qua gate đó.
//
// ============================================================================
// KỸ THUẬT
// ============================================================================
// • KHÔNG dùng raycasting: trạng thái active do DOM điều khiển. Điều này làm
//   interaction chính xác, truy cập được bằng bàn phím, và rẻ hơn nhiều so với
//   bắn tia mỗi lần di chuột.
// • Gate dùng InstancedMesh -> 6 gate chỉ 1 draw call.
// • Path là CatmullRomCurve3 dùng chung cho tube + hạt (không tính lại).
// • Pause ngoài viewport, dispose đầy đủ, tôn trọng reduced-motion.
// ============================================================================

import * as THREE from 'three';
import { isWebGLAvailable } from './aiCore.js';

const C = {
  path: 0x1E3A8A,
  gate: 0x3B82F6,
  gateActive: 0x8B5CF6,
  hot: 0x22D3EE,
};

/**
 * @param {HTMLElement} container
 * @param {{
 *   reducedMotion?: boolean,
 *   quality?: 'high'|'low',
 *   stageCount?: number,
 *   onStageHover?: (index:number|null)=>void,
 * }} opts
 * @returns {{ dispose: ()=>void, setActiveStage: (i:number|null)=>void, isWebGLAvailable: boolean }}
 */
export function createWorkflowScene(container, opts = {}) {
  const reduced = !!opts.reducedMotion;
  const lowQuality = opts.quality === 'low';
  const STAGES = Math.max(2, opts.stageCount || 6);

  if (!isWebGLAvailable()) return { dispose() {}, setActiveStage() {}, isWebGLAvailable: false };

  let disposed = false;

  // ---- Renderer ----
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: !lowQuality, powerPreference: 'high-performance', stencil: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lowQuality ? 1.25 : 1.75));
  renderer.setClearAlpha(0);
  const canvas = renderer.domElement;
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;';
  canvas.setAttribute('aria-hidden', 'true');
  container.appendChild(canvas);

  // ---- Scene / camera ----
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x070C16, 0.042);
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
  // Nhìn nghiêng nhẹ: thấy rõ chiều sâu của đường ống, không "phẳng" như 2D.
  const CAM_BASE = new THREE.Vector3(0.4, 2.5, 8.4);
  camera.position.copy(CAM_BASE);
  camera.lookAt(0, 0, 0);

  const root = new THREE.Group();
  scene.add(root);

  // ---- ĐƯỜNG ỐNG: cong nhẹ theo trục X ----
  // Điểm uốn: trục X trải đều, trục Y gợn sóng -> đường "chảy" tự nhiên, không
  // phải đường thẳng nhàm chán, nhưng vẫn đọc được thứ tự trái -> phải.
  const pts = [];
  const span = 6.6;
  for (let i = 0; i < STAGES; i++) {
    const t = i / (STAGES - 1); // 0..1
    const x = -span / 2 + t * span;
    const y = Math.sin(t * Math.PI * 1.6) * 0.44;
    const z = Math.cos(t * Math.PI * 1.1) * 0.5;
    pts.push(new THREE.Vector3(x, y, z));
  }
  const curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.4);

  // Tube: bán kính rất nhỏ, radialSegments 5 -> rẻ mà vẫn mượt.
  const tubeGeo = new THREE.TubeGeometry(curve, lowQuality ? 90 : 180, 0.014, 5, false);
  const tubeMat = new THREE.MeshBasicMaterial({
    color: C.path, transparent: true, opacity: 0.75,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  root.add(new THREE.Mesh(tubeGeo, tubeMat));

  // Track mờ bao ngoài: làm ống có "thể tích" mà không tốn thêm nhiều.
  if (!lowQuality) {
    const glowGeo = new THREE.TubeGeometry(curve, 90, 0.055, 5, false);
    const glowMat = new THREE.MeshBasicMaterial({
      color: C.gate, transparent: true, opacity: 0.07,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    root.add(new THREE.Mesh(glowGeo, glowMat));
  }

  // ---- GATE: InstancedMesh (1 draw call cho toàn bộ) ----
  const gateGeo = new THREE.TorusGeometry(0.3, 0.028, 6, lowQuality ? 22 : 34);
  const gateMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0.9,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const gates = new THREE.InstancedMesh(gateGeo, gateMat, STAGES);
  gates.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  // Màu từng gate: dùng instanceColor để highlight không cần material riêng.
  gates.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(STAGES * 3), 3);
  const gateNodes = []; // {pos, quaternion, i}
  const dummy = new THREE.Object3D();
  const tanVec = new THREE.Vector3();

  for (let i = 0; i < STAGES; i++) {
    const t = i / (STAGES - 1);
    const p = curve.getPointAt(Math.min(1, Math.max(0, t)));
    curve.getTangentAt(Math.min(1, Math.max(0, t)), tanVec);
    dummy.position.copy(p);
    // Xoay gate vuông góc với đường đi -> trông như "cổng" dữ liệu đi qua.
    dummy.lookAt(p.clone().add(tanVec));
    dummy.updateMatrix();
    gates.setMatrixAt(i, dummy.matrix);
    gateNodes.push({ p, quat: dummy.quaternion.clone(), tan: tanVec.clone(), i });
    gates.setColorAt(i, new THREE.Color(C.gate));
  }
  gates.instanceMatrix.needsUpdate = true;
  gates.instanceColor.needsUpdate = true;
  root.add(gates);

  // ---- LÕI TẠI MỖI GATE: InstancedMesh thứ 2 (cầu nhỏ phát sáng) ----
  const nodeGeo = new THREE.IcosahedronGeometry(0.075, 0);
  const nodeMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0.95,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const nodeMesh = new THREE.InstancedMesh(nodeGeo, nodeMat, STAGES);
  nodeMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(STAGES * 3), 3);
  for (let i = 0; i < STAGES; i++) {
    dummy.position.copy(gateNodes[i].p);
    dummy.quaternion.identity();
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    nodeMesh.setMatrixAt(i, dummy.matrix);
    nodeMesh.setColorAt(i, new THREE.Color(C.hot));
  }
  nodeMesh.instanceMatrix.needsUpdate = true;
  nodeMesh.instanceColor.needsUpdate = true;
  root.add(nodeMesh);

  // ---- HẠT DỮ LIỆU CHẢY DỌC ĐƯỜNG ----
  const P = lowQuality ? 26 : 54;
  const flowGeo = new THREE.BufferGeometry();
  const flowPos = new Float32Array(P * 3);
  const flowT = new Float32Array(P); // tiến trình 0..1 trên curve
  for (let i = 0; i < P; i++) flowT[i] = i / P;
  flowGeo.setAttribute('position', new THREE.BufferAttribute(flowPos, 3));
  const flowMat = new THREE.PointsMaterial({
    color: C.hot, size: lowQuality ? 0.055 : 0.07, transparent: true, opacity: 0.95,
    blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
  });
  root.add(new THREE.Points(flowGeo, flowMat));

  // ---- TRẠNG THÁI ----
  const state = {
    active: null,
    // Đích lerp cho từng gate (scale + độ sáng) -> chuyển động mượt, không giật.
    scale: new Float32Array(STAGES).fill(1),
    light: new Float32Array(STAGES).fill(0),
    speedBoost: 1,
    pointerX: 0, pointerY: 0, tx: 0, ty: 0,
  };

  function setActiveStage(i) {
    state.active = (typeof i === 'number' && i >= 0 && i < STAGES) ? i : null;
  }

  // ---- TƯƠNG TÁC CHUỘT: chỉ parallax, không raycast ----
  function onPointerMove(e) {
    state.tx = (e.clientX / window.innerWidth - 0.5) * 2;
    state.ty = (e.clientY / window.innerHeight - 0.5) * 2;
  }
  if (!reduced) window.addEventListener('pointermove', onPointerMove, { passive: true });

  // ---- RESIZE ----
  function resize() {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    const aspect = w / h;
    camera.aspect = aspect;
    // Khung dọc: lùi camera để cả 6 gate vẫn nằm trong hình.
    const zFactor = aspect < 1 ? 8.4 / Math.max(0.42, aspect) : 8.4;
    camera.position.set(CAM_BASE.x, CAM_BASE.y, Math.min(zFactor * 1.05, 20));
    camera.updateProjectionMatrix();
  }
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
  if (ro) ro.observe(container);
  resize();

  // ---- UPDATE ----
  const cGate = new THREE.Color(C.gate);
  const cActive = new THREE.Color(C.gateActive);
  const cHot = new THREE.Color(C.hot);
  const tmpColor = new THREE.Color();
  const tmpVec = new THREE.Vector3();
  let time = 0;

  function update(dt) {
    time += dt;

    // Lerp trạng thái highlight.
    for (let i = 0; i < STAGES; i++) {
      const targetScale = state.active === i ? 1.5 : 1;
      const targetLight = state.active === i ? 1 : 0;
      state.scale[i] += (targetScale - state.scale[i]) * Math.min(1, dt * 7);
      state.light[i] += (targetLight - state.light[i]) * Math.min(1, dt * 7);
    }

    // Cập nhật instance matrix + color cho gate.
    for (let i = 0; i < STAGES; i++) {
      const g = gateNodes[i];
      const s = state.scale[i] * (1 + Math.sin(time * 1.6 + i) * 0.03); // thở rất nhẹ
      dummy.position.copy(g.p);
      dummy.quaternion.copy(g.quat);
      dummy.scale.setScalar(s);
      dummy.updateMatrix();
      gates.setMatrixAt(i, dummy.matrix);

      // Màu: blue -> violet khi active.
      tmpColor.copy(cGate).lerp(cActive, state.light[i]);
      gates.setColorAt(i, tmpColor);

      // Lõi: sáng hơn + to hơn khi active.
      dummy.position.copy(g.p);
      dummy.quaternion.identity();
      dummy.scale.setScalar(1 + state.light[i] * 0.9);
      dummy.updateMatrix();
      nodeMesh.setMatrixAt(i, dummy.matrix);
      tmpColor.copy(cHot).lerp(cActive, state.light[i] * 0.7);
      nodeMesh.setColorAt(i, tmpColor);
    }
    gates.instanceMatrix.needsUpdate = true;
    if (gates.instanceColor) gates.instanceColor.needsUpdate = true;
    nodeMesh.instanceMatrix.needsUpdate = true;
    if (nodeMesh.instanceColor) nodeMesh.instanceColor.needsUpdate = true;

    // Parallax camera: nhẹ, có lerp.
    state.pointerX += (state.tx - state.pointerX) * Math.min(1, dt * 2.2);
    state.pointerY += (state.ty - state.pointerY) * Math.min(1, dt * 2.2);
    root.rotation.y = state.pointerX * 0.1 + Math.sin(time * 0.1) * 0.03;
    root.rotation.x = state.pointerY * 0.06;

    // Hạt chảy: tăng tốc khi có gate active -> "đổ dữ liệu vào giai đoạn đó".
    const boost = state.active === null ? 1 : 1.55;
    state.speedBoost += (boost - state.speedBoost) * Math.min(1, dt * 3);
    const attr = flowGeo.getAttribute('position');
    for (let i = 0; i < P; i++) {
      flowT[i] += dt * 0.085 * state.speedBoost;
      if (flowT[i] > 1) flowT[i] -= 1;
      curve.getPointAt(flowT[i], tmpVec);
      attr.array[i * 3] = tmpVec.x;
      attr.array[i * 3 + 1] = tmpVec.y;
      attr.array[i * 3 + 2] = tmpVec.z;
    }
    attr.needsUpdate = true;
  }

  function renderStatic() {
    // Một frame tĩnh đẹp: gate sáng đều, hạt rải suốt đường.
    const attr = flowGeo.getAttribute('position');
    for (let i = 0; i < P; i++) {
      curve.getPointAt(flowT[i], tmpVec);
      attr.array[i * 3] = tmpVec.x;
      attr.array[i * 3 + 1] = tmpVec.y;
      attr.array[i * 3 + 2] = tmpVec.z;
    }
    attr.needsUpdate = true;
    renderer.render(scene, camera);
  }

  // ---- LOOP ----
  let frameId = 0;
  let running = false;
  let lastTs = 0;
  function loop(ts) {
    if (!running || disposed) return;
    const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 0.016;
    lastTs = ts;
    update(dt);
    renderer.render(scene, camera);
    frameId = requestAnimationFrame(loop);
  }
  function start() {
    if (reduced || running || disposed) return;
    running = true; lastTs = 0;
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
    const io = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) start(); else stop(); }, { threshold: 0.02 })
      : null;
    if (io) io.observe(container); else start();
    document.addEventListener('visibilitychange', onVis);
    if (!io) start();
  }
  function onVis() { if (document.hidden) stop(); }

  function dispose() {
    if (disposed) return;
    disposed = true;
    stop();
    window.removeEventListener('pointermove', onPointerMove);
    document.removeEventListener('visibilitychange', onVis);
    if (ro) ro.disconnect();
    scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
      }
    });
    renderer.dispose();
    const gl = renderer.getContext && renderer.getContext();
    if (gl && gl.getExtension && gl.getExtension('WEBGL_lose_context')) gl.getExtension('WEBGL_lose_context').loseContext();
    if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
  }

  return { dispose, setActiveStage, isWebGLAvailable: true };
}
