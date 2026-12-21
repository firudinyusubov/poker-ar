import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const loader = new GLTFLoader();
const texLoader = new THREE.TextureLoader();
const V = () => new THREE.Vector3();
const Q = () => new THREE.Quaternion();

function tex(url, srgb) {
  const t = texLoader.load(url);
  t.flipY = false;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/* Sets one bone so that the segment bone -> child points along dir (dir in the char's root frame). */
function aimDir(root, bone, child, dir) {
  root.updateMatrixWorld(true);
  const bw = bone.getWorldPosition(V()), cw = child.getWorldPosition(V());
  const cur = cw.sub(bw).normalize();
  const des = dir.clone().normalize().applyQuaternion(root.getWorldQuaternion(Q()));
  const q = Q().setFromUnitVectors(cur, des);
  const nw = q.multiply(bone.getWorldQuaternion(Q()));
  bone.quaternion.copy(bone.parent.getWorldQuaternion(Q()).invert().multiply(nw));
  root.updateMatrixWorld(true);
}
function aimAt(root, bone, child, pointLocal) {
  root.updateMatrixWorld(true);
  const bl = root.worldToLocal(bone.getWorldPosition(V()));
  aimDir(root, bone, child, pointLocal.clone().sub(bl));
}
function rotWorld(root, bone, axisLocal, angle) {
  const ax = axisLocal.clone().applyQuaternion(root.getWorldQuaternion(Q())).normalize();
  const nw = Q().setFromAxisAngle(ax, angle).multiply(bone.getWorldQuaternion(Q()));
  bone.quaternion.copy(bone.parent.getWorldQuaternion(Q()).invert().multiply(nw));
}

export async function loadChar(base, opts = {}) {
  const j = await (await fetch(base + '.json')).json();
  const b64 = j.buffers[0].uri.split(',')[1]; delete j.buffers[0].uri;
  const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  let js = new TextEncoder().encode(JSON.stringify(j));
  const jl = Math.ceil(js.length / 4) * 4, bl = Math.ceil(bin.length / 4) * 4;
  const glb = new Uint8Array(12 + 8 + jl + 8 + bl); const dv = new DataView(glb.buffer);
  dv.setUint32(0, 0x46546C67, true); dv.setUint32(4, 2, true); dv.setUint32(8, glb.length, true);
  dv.setUint32(12, jl, true); dv.setUint32(16, 0x4E4F534A, true); glb.fill(0x20, 20, 20 + jl); glb.set(js, 20);
  dv.setUint32(20 + jl, bl, true); dv.setUint32(24 + jl, 0x004E4942, true); glb.set(bin, 28 + jl);
  const g = await loader.parseAsync(glb.buffer, '');
  const model = g.scene;
  const mats = {};
  const opacity = opts.opacity !== false;
  model.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false;
    const list = Array.isArray(o.material) ? o.material : [o.material];
    const out = list.map(m => {
      const n = m.name;
      let nm;
      if (n.endsWith('_opacity')) {
        nm = new THREE.MeshStandardMaterial({ map: tex(base + '_opacity_color.png', true), transparent: true, alphaTest: 0.35, side: THREE.DoubleSide, roughness: 0.8, depthWrite: true });
      } else {
        const part = n.endsWith('_head') ? 'head' : 'body';
        nm = new THREE.MeshStandardMaterial({
          map: tex(`${base}_${part}_color.jpg`, true),
          normalMap: tex(`${base}_${part}_normal.jpg`, false),
          roughness: part === 'head' ? 0.55 : 0.82, metalness: 0
        });
        nm.normalScale.set(1, -1);
      }
      nm.name = n; mats[n] = nm; return nm;
    });
    o.material = Array.isArray(o.material) ? out : out[0];
  });

  const bones = {};
  model.traverse(o => { if (o.name.startsWith('Bip01')) bones[o.name.replace(/_/g, ' ').replace('Bip01 ', '').replace('Bip01', 'Root')] = o; });

  const root = new THREE.Group();
  const holder = new THREE.Group();
  root.add(holder); holder.add(model);

  // normalise size and facing
  holder.updateMatrixWorld(true);
  const head = bones['Head'], foot = bones['L Foot'], nose = bones['MNose'];
  const hy = head.getWorldPosition(V()).y, fy = foot.getWorldPosition(V()).y;
  const s = (opts.height || 1.6) / Math.abs(hy - fy);
  holder.scale.setScalar(s);
  holder.updateMatrixWorld(true);
  const nd = nose.getWorldPosition(V()).sub(head.getWorldPosition(V())); nd.y = 0; nd.normalize();
  holder.rotation.y = Math.atan2(nd.x, nd.z) * -1;
  holder.updateMatrixWorld(true);

  const B = bones;
  const sideOf = n => n.startsWith('L ') ? 1 : -1;
  // left of a +z facing character is +x
  const lx = Math.sign(B['L UpperArm'].getWorldPosition(V()).x - B['R UpperArm'].getWorldPosition(V()).x) || 1;

  const POSE_BONES = ['Pelvis', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head',
    'L Clavicle', 'L UpperArm', 'L Forearm', 'L Hand', 'R Clavicle', 'R UpperArm', 'R Forearm', 'R Hand',
    'L Thigh', 'L Calf', 'L Foot', 'R Thigh', 'R Calf', 'R Foot'];
  const bind = {}; POSE_BONES.forEach(n => bind[n] = B[n].quaternion.clone());
  const bindPelvisPos = B['Pelvis'].position.clone();
  const reset = () => { POSE_BONES.forEach(n => B[n].quaternion.copy(bind[n])); B['Pelvis'].position.copy(bindPelvisPos); };
  const snap = () => { const o = {}; POSE_BONES.forEach(n => o[n] = B[n].quaternion.clone()); return o; };
  const lp = (n) => root.worldToLocal(B[n].getWorldPosition(V()));

  function sit() {
    reset();
    const v = (x, y, z) => new THREE.Vector3(x * lx, y, z);
    aimDir(root, B['Spine'], B['Spine1'], v(0, 1, 0.12));
    aimDir(root, B['Spine1'], B['Spine2'], v(0, 1, 0.16));
    aimDir(root, B['Spine2'], B['Neck'], v(0, 1, 0.12));
    aimDir(root, B['Neck'], B['Head'], v(0, 1, 0.08));
    for (const S of ['L', 'R']) {
      const sx = S === 'L' ? 1 : -1;
      aimDir(root, B[S + ' Thigh'], B[S + ' Calf'], v(sx * 0.12, -0.08, 1));
      aimDir(root, B[S + ' Calf'], B[S + ' Foot'], v(sx * 0.02, -1, 0.12));
      aimDir(root, B[S + ' Foot'], B[S + ' Toe0'], v(0, -0.2, 1));
      aimDir(root, B[S + ' UpperArm'], B[S + ' Forearm'], v(sx * 0.12, -0.72, 0.55));
      aimDir(root, B[S + ' Forearm'], B[S + ' Hand'], v(-sx * 0.42, 0.02, 1));
      aimDir(root, B[S + ' Hand'], B[S + ' Finger2'], v(-sx * 0.3, -0.1, 1));
    }
  }
  sit();
  // drop body onto the seat: pelvis at seat height
  root.updateMatrixWorld(true);
  const pelvisY = lp('Pelvis').y;
  holder.position.y += (opts.seatY || 0.53) - pelvisY;
  holder.position.z -= 0.02;
  root.updateMatrixWorld(true);
  const poses = { sit: snap() };
  const headP = () => lp('Head');

  function armTo(S, upperDir, point, handUp = true) {
    const sx = S === 'L' ? 1 : -1;
    aimDir(root, B[S + ' UpperArm'], B[S + ' Forearm'], new THREE.Vector3(upperDir.x * sx * lx, upperDir.y, upperDir.z));
    aimAt(root, B[S + ' Forearm'], B[S + ' Hand'], point);
    const fdir = lp(S + ' Hand').sub(lp(S + ' Forearm'));
    aimDir(root, B[S + ' Hand'], B[S + ' Finger2'], handUp ? fdir.add(new THREE.Vector3(0, 0.15, 0)) : fdir);
  }
  const make = (fn) => { sit(); fn(); const p = snap(); sit(); return p; };
  const h = headP();
  const mouth = h.clone().add(new THREE.Vector3(-0.03 * lx, 0.02, 0.17));
  poses.drink = make(() => armTo('R', new THREE.Vector3(0.35, -0.55, 0.45), mouth));
  poses.chin = make(() => { armTo('R', new THREE.Vector3(0.25, -0.75, 0.45), h.clone().add(new THREE.Vector3(-0.01 * lx, -0.07, 0.15))); });
  poses.think = make(() => { armTo('L', new THREE.Vector3(0.25, -0.75, 0.45), h.clone().add(new THREE.Vector3(0.02 * lx, -0.08, 0.15))); });
  poses.hat = make(() => armTo('R', new THREE.Vector3(0.5, -0.1, 0.55), h.clone().add(new THREE.Vector3(-0.02 * lx, 0.13, 0.2))));
  poses.collar = make(() => { const c = lp('Neck'); armTo('R', new THREE.Vector3(0.3, -0.8, 0.3), c.clone().add(new THREE.Vector3(-0.06 * lx, -0.04, 0.12)), false); armTo('L', new THREE.Vector3(0.3, -0.8, 0.3), c.clone().add(new THREE.Vector3(0.06 * lx, -0.04, 0.12)), false); });
  poses.lean = make(() => {
    aimDir(root, B['Spine1'], B['Spine2'], new THREE.Vector3(0, 1, -0.1));
    aimDir(root, B['Spine2'], B['Neck'], new THREE.Vector3(0, 1, -0.12));
    const c = lp('Spine'); for (const S of ['L', 'R']) { const sx = S === 'L' ? 1 : -1; armTo(S, new THREE.Vector3(0.15, -0.95, 0.15), c.clone().add(new THREE.Vector3(-sx * 0.05 * lx, 0.02, 0.26)), false); }
  });
  poses.win = make(() => { for (const S of ['L', 'R']) { const sx = S === 'L' ? 1 : -1; aimDir(root, B[S + ' UpperArm'], B[S + ' Forearm'], new THREE.Vector3(sx * 0.6 * lx, 0.65, 0.25)); aimDir(root, B[S + ' Forearm'], B[S + ' Hand'], new THREE.Vector3(sx * 0.1 * lx, 1, 0.1)); } });
  poses.fold = make(() => { for (const S of ['L', 'R']) { const sx = S === 'L' ? 1 : -1; aimDir(root, B[S + ' Forearm'], B[S + ' Hand'], new THREE.Vector3(-sx * 0.2 * lx, -0.15, 1)); } aimDir(root, B['Spine1'], B['Spine2'], new THREE.Vector3(0, 1, 0)); });

  // blink bones
  const blink = [];
  for (const S of ['L', 'R']) {
    const t = B[S + 'EyeBlinkTop'], b = B[S + 'EyeBlinkBottom'];
    if (t && b && t.parent === b.parent) blink.push({ t, open: t.position.clone(), shut: t.position.clone().lerp(b.position, 0.85) });
  }

  const ch = {
    root, holder, bones: B, poses, lx, cur: 'sit', anim: null, t: Math.random() * 10, blinkT: 2 + Math.random() * 3,
    hand: B['R Hand'], headBone: B['Head'],
    play(type, dur) { if (this.anim) return false; this.anim = { type, t: 0, dur: dur || 2 }; return true; },
    update(dt, lookWorld, extra = {}) {
      this.t += dt;
      let target = poses.sit, w = 0, base = extra.folded ? poses.fold : poses.sit;
      const a = this.anim;
      if (a) {
        a.t += dt; const k = Math.min(1, a.t / a.dur);
        w = Math.min(1, Math.sin(k * Math.PI) * 1.7);
        target = poses[a.type] || poses.sit;
        if (a.onT) a.onT(k);
        if (a.t >= a.dur) { this.anim = null; if (a.end) a.end(); }
      }
      for (const n of POSE_BONES) {
        if (!base[n]) continue;
        B[n].quaternion.copy(base[n]);
        if (w > 0) B[n].quaternion.slerp(target[n], w);
      }
      // breathing
      const br = Math.sin(this.t * 1.7) * 0.018;
      rotWorld(root, B['Spine2'], new THREE.Vector3(lx, 0, 0), br);
      // head look
      root.updateMatrixWorld(true);
      if (lookWorld) {
        const hp = B['Head'].getWorldPosition(V());
        const d = root.worldToLocal(lookWorld.clone()).sub(root.worldToLocal(hp.clone()));
        const yawT = THREE.MathUtils.clamp(Math.atan2(d.x, d.z), -1.0, 1.0);
        const pitT = THREE.MathUtils.clamp(-Math.atan2(d.y, Math.hypot(d.x, d.z)), -0.35, 0.55);
        this.yaw = (this.yaw || 0) + (yawT - (this.yaw || 0)) * Math.min(1, dt * 3);
        this.pitch = (this.pitch || 0) + (pitT - (this.pitch || 0)) * Math.min(1, dt * 3);
        const hw = w > 0 && (a.type === 'drink') ? 1 - w : 1;
        rotWorld(root, B['Neck'], new THREE.Vector3(0, 1, 0), this.yaw * 0.4 * hw);
        rotWorld(root, B['Head'], new THREE.Vector3(0, 1, 0), this.yaw * 0.6 * hw);
        const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
        rotWorld(root, B['Head'], right, -this.pitch * 0.8 * hw);
        if (a && a.type === 'drink') rotWorld(root, B['Head'], new THREE.Vector3(1, 0, 0), -0.25 * w);
      }
      // blink
      this.blinkT -= dt;
      const shut = this.blinkT < 0.13;
      blink.forEach(b => b.t.position.copy(shut ? b.shut : b.open));
      if (this.blinkT < 0) this.blinkT = 2 + Math.random() * 4;
    }
  };
  return ch;
}
