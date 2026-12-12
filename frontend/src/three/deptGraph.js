// three/deptGraph.js — ERP · "DEPARTMENT CONSTELLATION" (selective 3D)
//
// ============================================================================
// VÌ SAO 3D Ở ĐÂY LÀ HỢP LÝ (và không phải trang trí)
// ============================================================================
// Dữ liệu đầu vào là /api/departments/overview — danh sách phòng ban mà người
// dùng được phép xem. Mỗi phòng ban trở thành một node 3D:
//
//   • KÍCH THƯỚC NODE  ~ số liệu nghiệp vụ của phòng ban (càng nhiều hoạt động
//                        đang mở càng lớn) -> nhìn 1 giây biết khối nào đang
//                        "nặng" nhất.
//   • ĐỘ SÁNG NODE     ~ phòng ban CÓ dữ liệu + trong phạm vi quyền (bright)
//                        hay NGOÀI phạm vi (dim + khoá, vẫn hiện vị trí để
//                        người dùng biết khối đó tồn tại nhưng không xem được).
//   • ĐƯỜNG NỐI        ~ quan hệ báo cáo về CEO core.
//   • SỐ HẠT TRÊN DÂY  ~ tỉ lệ thuận với số việc đang mở -> "dòng dữ liệu".
//
// Đây là biểu đồ, không phải hiệu ứng: bỏ 3D đi thì mất thông tin so sánh.
//
// ============================================================================
// NGUYÊN TẮC AN TOÀN (RBAC)
// ============================================================================
// Scene KHÔNG tự quyết định phạm vi. Nó chỉ vẽ những gì server trả về và đánh
// dấu `hidden` đúng theo cờ phòng ban mà backend đặt. Không có suy luận phía
// client về quyền.
//
// ============================================================================
// HIỆU NĂNG
// ============================================================================
// • Một InstancedMesh cho toàn bộ node, một cho hạt -> 2 draw call + core.
// • Chỉ dựng khi người dùng mở khối này (mount) và chỉ chạy khi trong viewport.
// • pixelRatio cap 1.5 (ERP ưu tiên hiệu suất hơn storefront).
// • dispose đầy đủ.
// ============================================================================

import * as THREE from 'three';

const C = {
  core: 0xB08A3E,      // champagne gold — nhận diện ERP
  coreHot: 0xE8C878,
  node: 0x4A6B8A,      // steel blue
  nodeHot: 0x8FB4D6,
  locked: 0x2A3441,
  line: 0x2E4054,
};

/**
 * @param {HTMLElement} container
 * @param {{ reducedMotion?: boolean, lowQuality?: boolean }} opts
 * @returns {{ dispose: ()=>void, setData: (nodes: Array<{key:string,label:string,value:number,hidden?:boolean}>)=>void, isWebGLAvailable: boolean }}
 */
export function createDeptGraph(container, opts = {}) {
  const reduced = !!opts.reducedMotion;
  const lowQuality = !!opts.lowQuality;

  if (!isWebGLAvailable()) {
    return { dispose() {}, setData() {}, isWebGLAvailable: false };
  }

  let disposed = false;

  const renderer = new THREE.WebGLRenderer({
    alpha: true, antialias: !lowQuality, powerPreference: 'high-performance',
    stencil: false, depth: false, // depth không cần: mọi thứ additive, không che nhau
  });
  // Cap thấp hơn storefront: đây là widget trong app làm việc, không phải hero.
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setClearAlpha(0);
  const canvas = renderer.domElement;
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;';
  canvas.setAttribute('aria-hidden', 'true');
  container.appendChild(canvas);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x0A1424, 0.06);
  const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 100);
  camera.position.set(0, 0.6, 6.6);
  camera.lookAt(0, 0, 0);

  const root = new THREE.Group();
  scene.add(root);

  // ---- CORE (CEO / phạm vi người dùng) ----
  const coreGeo = new THREE.IcosahedronGeometry(0.42, 1);
  const coreMat = new THREE.MeshBasicMaterial({
    color: C.core, transparent: true, opacity: 0.62,
    wireframe: true, blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const core = new THREE.Mesh(coreGeo, coreMat);
  root.add(core);

  const coreInnerGeo = new THREE.IcosahedronGeometry(0.2, 1);
  const coreInnerMat = new THREE.MeshBasicMaterial({
    color: C.coreHot, transparent: true, opacity: 0.55,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const coreInner = new THREE.Mesh(coreInnerGeo, coreInnerMat);
  root.add(coreInner);

  // ---- ĐỐI TƯỢNG DỮ LIỆU (dựng 1 lần, cập nhật khi setData) ----
  const MAX_NODES = 14; // 12 phòng ban + đệm
  const MAX_LINKS = MAX_NODES;
  const MAX_PARTICLES = lowQuality ? 24 : 60;

  // Node: InstancedMesh
  const nodeGeo = new THREE.IcosahedronGeometry(0.1, lowQuality ? 0 : 1);
  const nodeMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0.95,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const nodeMesh = new THREE.InstancedMesh(nodeGeo, nodeMat, MAX_NODES);
  nodeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  nodeMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_NODES * 3), 3);
  nodeMesh.count = 0;
  root.add(nodeMesh);

  // Vòng tròn bao quanh node "trong phạm vi": cho biết mức hoạt động bằng vành.
  const HaloGeo = new THREE.RingGeometry(0.14, 0.17, 20);
  const haloMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0.35,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
  const haloMesh = new THREE.InstancedMesh(HaloGeo, haloMat, MAX_NODES);
  haloMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  haloMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_NODES * 3), 3);
  haloMesh.count = 0;
  root.add(haloMesh);

  // Đường nối: LineSegments
  const linkGeo = new THREE.BufferGeometry();
  const linkPos = new Float32Array(MAX_LINKS * 6);
  linkGeo.setAttribute('position', new THREE.BufferAttribute(linkPos, 3));
  linkGeo.setDrawRange(0, 0);
  const linkMat = new THREE.LineBasicMaterial({
    color: C.line, transparent: true, opacity: 0.5,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  root.add(new THREE.LineSegments(linkGeo, linkMat));

  // Hạt dữ liệu: mỗi node có ít nhất 1 hạt chạy về core, số lượng theo "trọng số".
  const partGeo = new THREE.BufferGeometry();
  const partPos = new Float32Array(MAX_PARTICLES * 3);
  partGeo.setAttribute('position', new THREE.BufferAttribute(partPos, 3));
  partGeo.setDrawRange(0, 0);
  const partMat = new THREE.PointsMaterial({
    color: C.coreHot, size: 0.048, transparent: true, opacity: 0.85,
    blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
  });
  root.add(new THREE.Points(partGeo, partMat));

  // ---- TRẠNG THÁI ----
  // nodes[]: vị trí + trọng số + hidden; phần tử được dựng lại mỗi lần setData.
  let nodes = [];
  let particles = []; // { nodeIdx, t, speed }
  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();
  const cNode = new THREE.Color(C.node);
  const cNodeHot = new THREE.Color(C.nodeHot);
  const cLocked = new THREE.Color(C.locked);

  /**
   * Cập nhật dữ liệu. Chỉ vẽ node có trong danh sách server trả về.
   * @param {Array<{key:string,label:string,value:number,hidden?:boolean}>} data
   */
  function setData(data) {
    if (disposed) return;
    const list = Array.isArray(data) ? data.slice(0, MAX_NODES) : [];
    nodes = [];

    if (list.length === 0) {
      nodeMesh.count = 0; haloMesh.count = 0;
      linkGeo.setDrawRange(0, 0); partGeo.setDrawRange(0, 0);
      return;
    }

    // Trọng số: chuẩn hoá về 0..1 để kích thước node dễ đọc.
    // Dùng log để giá trị lớn (doanh thu) không nuốt hết thang đo.
    const vals = list.map((d) => Math.max(0, Number(d.value) || 0));
    const maxV = Math.max(1, ...vals);

    // Bố trí: vòng tròn trên mặt phẳng nghiêng (không phải mặt cầu) -> đọc
    // thứ tự dễ hơn và không node nào bị che phía sau.
    const R = 2.05;
    list.forEach((d, i) => {
      const a = (i / list.length) * Math.PI * 2 - Math.PI / 2;
      const tilt = 0.34; // nghiêng mặt phẳng: có chiều sâu nhưng vẫn đọc được
      const pos = new THREE.Vector3(
        Math.cos(a) * R,
        Math.sin(a) * R * Math.sin(tilt) + (d.hidden ? 0 : 0),
        Math.sin(a) * R * Math.cos(tilt),
      );
      const w = vals[i] / maxV; // 0..1
      nodes.push({
        key: d.key,
        label: d.label || d.key,
        value: vals[i],
        hidden: !!d.hidden,
        pos,
        weight: w,
        // Node có dữ liệu nhiều thì lớn hơn; hidden thì nhỏ & xám.
        scale: d.hidden ? 0.55 : 0.75 + w * 1.6,
        phase: i * 0.7,
      });
    });

    // ---- NODES ----
    nodes.forEach((n, i) => {
      dummy.position.copy(n.pos);
      dummy.scale.setScalar(n.scale);
      dummy.quaternion.identity();
      dummy.updateMatrix();
      nodeMesh.setMatrixAt(i, dummy.matrix);
      if (n.hidden) tmpColor.copy(cLocked);
      else tmpColor.copy(cNode).lerp(cNodeHot, 0.25 + n.weight * 0.7);
      nodeMesh.setColorAt(i, tmpColor);

      // Halo: chỉ node trong phạm vi mới có vành (dấu hiệu "đang hoạt động").
      dummy.position.copy(n.pos);
      dummy.scale.setScalar(n.hidden ? 0.001 : 0.8 + n.weight * 1.5);
      dummy.quaternion.identity();
      dummy.updateMatrix();
      haloMesh.setMatrixAt(i, dummy.matrix);
      tmpColor.copy(cNodeHot).multiplyScalar(n.hidden ? 0 : 0.6 + n.weight * 0.4);
      haloMesh.setColorAt(i, tmpColor);
    });
    nodeMesh.count = nodes.length;
    haloMesh.count = nodes.length;
    nodeMesh.instanceMatrix.needsUpdate = true;
    nodeMesh.instanceColor.needsUpdate = true;
    haloMesh.instanceMatrix.needsUpdate = true;
    haloMesh.instanceColor.needsUpdate = true;

    // ---- LINKS ----
    nodes.forEach((n, i) => {
      linkPos[i * 6] = 0; linkPos[i * 6 + 1] = 0; linkPos[i * 6 + 2] = 0;
      linkPos[i * 6 + 3] = n.pos.x;
      linkPos[i * 6 + 4] = n.pos.y;
      linkPos[i * 6 + 5] = n.pos.z;
    });
    linkGeo.setDrawRange(0, nodes.length * 2);
    linkGeo.attributes.position.needsUpdate = true;

    // ---- PARTICLES: nhiều hạt hơn cho phòng ban có nhiều việc ----
    particles = [];
    const visible = nodes.filter((n) => !n.hidden);
    if (visible.length > 0) {
      visible.forEach((n, i) => {
        const count = 1 + Math.round(n.weight * 3); // 1..4 hạt
        for (let k = 0; k < count && particles.length < MAX_PARTICLES; k++) {
          particles.push({
            node: n,
            t: ((k / count) + i * 0.17) % 1,
            speed: 0.13 + n.weight * 0.16,
          });
        }
      });
    }
    partGeo.setDrawRange(0, particles.length);
  }

  // ---- TƯƠNG TÁC: chỉ xoay nhẹ theo chuột ----
  const ptr = { x: 0, y: 0, tx: 0, ty: 0 };
  function onPointerMove(e) {
    // Chuột trong container: dùng rect của container để cảm giác chính xác.
    const r = container.getBoundingClientRect();
    ptr.tx = ((e.clientX - r.left) / Math.max(1, r.width) - 0.5) * 2;
    ptr.ty = ((e.clientY - r.top) / Math.max(1, r.height) - 0.5) * 2;
  }
  if (!reduced) container.addEventListener('pointermove', onPointerMove, { passive: true });

  function resize() {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    const aspect = w / h;
    camera.aspect = aspect;
    camera.position.z = aspect < 1.1 ? 8.4 : 6.6;
    camera.updateProjectionMatrix();
  }
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
  if (ro) ro.observe(container);
  resize();

  // ---- VÒNG LẶP ----
  let time = 0;
  function update(dt) {
    time += dt;

    // Core thở + xoay.
    core.rotation.y += dt * 0.16;
    core.rotation.x = Math.sin(time * 0.3) * 0.16;
    core.scale.setScalar(1 + Math.sin(time * 0.85) * 0.04);
    coreInner.rotation.y -= dt * 0.3;

    // Node "nhấp nháy" rất nhẹ: cho biết là dữ liệu sống, không phải ảnh tĩnh.
    nodes.forEach((n, i) => {
      if (n.hidden) return; // node ngoài phạm vi đứng yên: không gợi ý "đang chạy"
      const pulse = 1 + Math.sin(time * 1.1 + n.phase) * 0.06;
      dummy.position.copy(n.pos);
      dummy.scale.setScalar(n.scale * pulse);
      dummy.quaternion.identity();
      dummy.updateMatrix();
      nodeMesh.setMatrixAt(i, dummy.matrix);
    });
    nodeMesh.instanceMatrix.needsUpdate = true;

    // Halo xoay quanh trục riêng, tạo cảm giác "vòng hoạt động".
    haloMesh.instanceMatrix.needsUpdate = true;

    // Hạt chạy node -> core.
    if (particles.length > 0) {
      const attr = partGeo.getAttribute('position');
      particles.forEach((p, i) => {
        p.t += dt * p.speed;
        if (p.t > 1) p.t -= 1;
        // ease: chậm ở node, nhanh dần về core.
        const k = p.t * p.t;
        attr.array[i * 3] = p.node.pos.x * (1 - k);
        attr.array[i * 3 + 1] = p.node.pos.y * (1 - k);
        attr.array[i * 3 + 2] = p.node.pos.z * (1 - k);
      });
      attr.needsUpdate = true;
    }

    // Parallax nhẹ.
    ptr.x += (ptr.tx - ptr.x) * Math.min(1, dt * 2.6);
    ptr.y += (ptr.ty - ptr.y) * Math.min(1, dt * 2.6);
    root.rotation.y = ptr.x * 0.14 + Math.sin(time * 0.1) * 0.03;
    root.rotation.x = ptr.y * 0.08;
  }

  function renderStatic() {
    renderer.render(scene, camera);
  }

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

  function onVis() { if (document.hidden) stop(); }

  if (reduced) {
    renderStatic();
  } else {
    const io = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) start(); else stop(); }, { threshold: 0.01 })
      : null;
    if (io) io.observe(container); else start();
    document.addEventListener('visibilitychange', onVis);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    stop();
    container.removeEventListener('pointermove', onPointerMove);
    document.removeEventListener('visibilitychange', onVis);
    if (ro) ro.disconnect();
    scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
    });
    renderer.dispose();
    const gl = renderer.getContext && renderer.getContext();
    if (gl && gl.getExtension && gl.getExtension('WEBGL_lose_context')) gl.getExtension('WEBGL_lose_context').loseContext();
    if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
  }

  return { dispose, setData, isWebGLAvailable: true };
}

export function isWebGLAvailable() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl') || c.getContext('experimental-webgl');
    if (!gl) return false;
    const lose = gl.getExtension && gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return true;
  } catch {
    return false;
  }
}
